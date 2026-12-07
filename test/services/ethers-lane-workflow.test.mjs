import assert from "node:assert/strict";
import test from "node:test";
import { ethers } from "ethers";
import { EthersInstitutionalLaneWorkflow, rlpEncodeStorageWord } from "../../services/institutional-relay/ethers-lane-workflow.mjs";
import { CHECKPOINT_TYPES, checkpointDigest, checkpointDomain } from "../../services/institutional-relay/checkpoint-typed-data.mjs";
import { RelayDeferredError } from "../../services/institutional-relay/retry.mjs";

const GATEWAY_A = "0x00000000000000000000000000000000000000A1";
const GATEWAY_B = "0x00000000000000000000000000000000000000B1";
const ROOT = `0x${"22".repeat(32)}`;
const SLOT = `0x${"33".repeat(32)}`;
const MESSAGE_ID = `0x${"44".repeat(32)}`;
const TRANSACTION = `0x${"55".repeat(32)}`;

test("storage words use canonical Ethereum trie RLP encoding", () => {
  assert.equal(rlpEncodeStorageWord("0x00"), "0x80");
  assert.equal(rlpEncodeStorageWord("0x01"), "0x01");
  assert.equal(rlpEncodeStorageWord("0x7f"), "0x7f");
  assert.equal(rlpEncodeStorageWord("0x80"), "0x8180");
  assert.equal(rlpEncodeStorageWord(`0x${"12".repeat(32)}`), `0xa0${"12".repeat(32)}`);
});

function checkpointWorkflow() {
  const state = { status: 1n, floor: 0n, trustedHeight: 0n, sourceHeight: 69n, submitted: [], proofs: [] };
  const receipt = { status: 1, hash: TRANSACTION, blockNumber: 70, logs: [{}] };
  const transaction = { hash: TRANSACTION, wait: async () => receipt };
  const attestors = [ethers.Wallet.createRandom(), ethers.Wallet.createRandom()];
  const provider = (getHeight) => ({
    getBlockNumber: async () => Number(getHeight()),
    async send(method, params) {
      if (method === "eth_getProof") {
        state.proofs.push(BigInt(params[2]));
        return { accountProof: ["0xc0"], storageProof: [{ proof: ["0xc0"] }] };
      }
      assert.equal(method, "eth_getBlockByNumber");
      return { number: params[0], timestamp: "0x64", hash: TRANSACTION, stateRoot: ROOT };
    },
  });
  const source = {
    chainId: 41001n,
    gatewayAddress: GATEWAY_A,
    finalityDepth: 0n,
    provider: provider(() => state.sourceHeight),
    gateway: {
      messageCompleted: async () => false,
      messageTimedOut: async () => false,
      messageCommitment: async () => ROOT,
      commitmentStorageSlot: async () => SLOT,
    },
  };
  const destination = {
    chainId: 41002n,
    gatewayAddress: GATEWAY_B,
    checkpointClientAddress: GATEWAY_B,
    finalityDepth: 0n,
    provider: provider(() => 70n),
    gateway: {
      messageReceived: async () => false,
      receiveMessage: async () => transaction,
      interface: { parseLog: () => ({
        name: "MessageReceived", args: { messageId: MESSAGE_ID, acknowledgement: "0x01" },
      }) },
    },
    checkpointClient: {
      status: async () => state.status,
      checkpointAuthorizationFloor: async () => state.floor,
      latestTrustedHeight: async () => state.trustedHeight,
      trustedTimestamp: async () => 100n,
      trustedStateRoot: async (_, height) => BigInt(height) === state.trustedHeight ? ROOT : ethers.ZeroHash,
      currentAttestorEpoch: async () => 2n,
      attestorSet: async (_, epoch) => ({
        threshold: 1, activationHeight: epoch === 2n ? 70n : 1n, attestors: [attestors[Number(epoch) - 1].address],
      }),
      submitCheckpoint: async (checkpoint) => {
        state.submitted.push(checkpoint.attestorEpoch);
        state.trustedHeight = checkpoint.blockNumber;
        return transaction;
      },
    },
  };
  const workflow = new EthersInstitutionalLaneWorkflow({
    config: { pollIntervalMs: 100, attestors: [{ url: "http://127.0.0.1:8701" }] },
    source,
    destination,
  });
  const job = {
    state: "observed", messageId: MESSAGE_ID, sourceBlockNumber: 60, transactions: {},
    message: {
      version: "1", nonce: "1", sourceChainId: "41001", sourceGateway: GATEWAY_A, sourceApplication: GATEWAY_A,
      destinationChainId: "41002", destinationGateway: GATEWAY_B, destinationApplication: GATEWAY_B,
      timeoutTimestamp: "1000", payload: "0x01",
    },
  };
  return { workflow, state, job, attestors };
}

test("checkpoint relay uses the previous epoch until the candidate reaches activation height", async (t) => {
  const { workflow, state, job, attestors } = checkpointWorkflow();
  t.mock.method(globalThis, "fetch", async (_url, request) => {
    const { checkpoint, domain } = JSON.parse(request.body);
    const wallet = attestors[Number(checkpoint.attestorEpoch) - 1];
    const typedDomain = checkpointDomain(domain);
    const signature = await wallet.signTypedData(typedDomain, CHECKPOINT_TYPES, checkpoint);
    return { ok: true, json: async () => ({ signer: wallet.address, signature, digest: checkpointDigest(checkpoint, typedDomain) }) };
  });
  assert.equal((await workflow.step(job)).state, "source_checkpointed");
  state.sourceHeight = 70n;
  assert.equal((await workflow.step({ ...job, sourceBlockNumber: 70 })).state, "source_checkpointed");
  assert.deepEqual(state.submitted, [1n, 2n]);
});

test("a frozen client defers the same job and a recovered client replaces the outdated proof anchor", async () => {
  const { workflow, state, job } = checkpointWorkflow();
  const pending = {
    ...job,
    state: "source_checkpointed",
    sourceCheckpoint: { blockNumber: "60", timestamp: "100", stateRoot: ROOT },
  };
  state.status = 2n;
  await assert.rejects(workflow.step(job), RelayDeferredError);
  await assert.rejects(workflow.step(pending), RelayDeferredError);
  assert.deepEqual(state.proofs, []);

  state.status = 1n;
  state.floor = 65n;
  state.trustedHeight = 65n;
  const result = await workflow.step(pending);
  assert.equal(result.state, "received");
  assert.equal(result.patch.transactions.receive, TRANSACTION);
  assert.deepEqual(state.proofs, [65n]);
});

test("a completed job recovers missing receive and acknowledgement hashes from accepted logs", async () => {
  const receiveHash = `0x${"66".repeat(32)}`;
  let acknowledgementIndexed = false;
  let ambiguous = false;
  let wrongTransaction = false;
  const observations = [];
  const gatewayAddress = (chainId) => ethers.toBeHex(chainId, 20);
  const endpoint = (chainId, hash, eventName, otherChainId) => ({
    chainId,
    gatewayAddress: gatewayAddress(chainId),
    provider: {
      getBlockNumber: async () => 100,
      getTransaction: async (transactionHash) => {
        assert.equal(transactionHash, hash);
        return { data: "0x1234", hash, blockNumber: 80, chainId, to: gatewayAddress(wrongTransaction ? otherChainId : chainId) };
      },
    },
    gateway: {
      messageCompleted: async () => true,
      filters: { [eventName]: (messageId) => ({ messageId }) },
      async queryFilter(filter) {
        assert.equal(filter.messageId, MESSAGE_ID);
        if (eventName === "MessageAcknowledged" && !acknowledgementIndexed) return [];
        const event = {
          eventName, address: gatewayAddress(chainId), transactionHash: hash, blockNumber: 80,
          args: { messageId: MESSAGE_ID, sourceChainId: otherChainId, destinationChainId: otherChainId,
            checkpointHeight: 79n, acknowledgement: "0x01" },
        };
        return ambiguous ? [event, event] : [event];
      },
      interface: {
        decodeFunctionData(method, data) {
          assert.equal(data, "0x1234");
          assert.equal(method, eventName === "MessageReceived" ? "receiveMessage" : "acknowledgeMessage");
          return [{}, { toObject: () => ({ sourceChainId: otherChainId, checkpointHeight: 79n, account: gatewayAddress(otherChainId) }) }];
        },
      },
    },
  });
  const workflow = new EthersInstitutionalLaneWorkflow({
    config: { proofObserver: (event) => observations.push(event) },
    source: endpoint(41001n, TRANSACTION, "MessageAcknowledged", 41002n),
    destination: endpoint(41002n, receiveHash, "MessageReceived", 41001n),
  });
  const job = { messageId: MESSAGE_ID, sourceBlockNumber: 50, transactions: { source: ROOT } };
  await assert.rejects(workflow.step(job), RelayDeferredError);
  acknowledgementIndexed = true;
  ambiguous = true;
  await assert.rejects(workflow.step(job), /invalid or ambiguous/);
  ambiguous = false;
  wrongTransaction = true;
  await assert.rejects(workflow.step(job), /Recovered transaction does not match/);
  wrongTransaction = false;
  observations.length = 0;

  const result = await workflow.step(job);
  assert.equal(result.state, "completed");
  assert.deepEqual(result.patch.transactions, { source: ROOT, receive: receiveHash, acknowledge: TRANSACTION });
  assert.deepEqual(observations.map(({ kind, acceptedTransactionHash }) => [kind, acceptedTransactionHash]), [
    ["message-commitment-membership", receiveHash],
    ["acknowledgement-membership", TRANSACTION],
  ]);
});

test("lane scanner reconstructs the canonical message envelope from gateway events", async () => {
  const event = {
    transactionHash: `0x${"33".repeat(32)}`,
    blockNumber: 50,
    args: {
      messageId: `0x${"44".repeat(32)}`,
      nonce: 7n,
      sourceApplication: "0x00000000000000000000000000000000000000A2",
      destinationChainId: 41002n,
      destinationGateway: GATEWAY_B,
      destinationApplication: "0x00000000000000000000000000000000000000B2",
      timeoutTimestamp: 1_800_003_600n,
      payload: "0x1234",
    },
  };
  const source = {
    chainId: 41001n,
    gatewayAddress: GATEWAY_A,
    provider: { async getBlockNumber() { return 80; } },
    gateway: {
      filters: { MessageCommitted() { return {}; } },
      async queryFilter() { return [event]; },
    },
  };
  const destination = { chainId: 41002n, gatewayAddress: GATEWAY_B };
  const workflow = new EthersInstitutionalLaneWorkflow({
    config: { scanRange: 100 },
    source,
    destination,
  });

  const result = await workflow.scan(40);
  assert.equal(result.scannedTo, 80);
  assert.equal(result.events.length, 1);
  assert.deepEqual(result.events[0].message, {
    version: "1",
    nonce: "7",
    sourceChainId: "41001",
    sourceGateway: GATEWAY_A,
    sourceApplication: "0x00000000000000000000000000000000000000A2",
    destinationChainId: "41002",
    destinationGateway: GATEWAY_B,
    destinationApplication: "0x00000000000000000000000000000000000000B2",
    timeoutTimestamp: "1800003600",
    payload: "0x1234",
  });
});
