import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { ethers } from "ethers";
import { loadViewArtifacts } from "../../scripts/ui/read-model.mjs";
import { InstitutionalDemoRuntime } from "../../services/institutional-demo-runtime.mjs";
import { writeJsonAtomic } from "../../services/shared/json-file.mjs";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "thesis-degraded-runtime-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const accounts = [1, 2, 3].map((id) => new ethers.Wallet(ethers.toBeHex(id, 32)));
  const attestors = [4, 5, 6, 7].map((id) => new ethers.Wallet(ethers.toBeHex(id, 32)));
  const contractNames = ["canonicalToken", "escrowVault", "voucherToken", "debtToken", "lendingPool",
    "policyEngine", "oracle", "gateway", "checkpointClient", "identityRegistry", "governance", "collateralApp"];
  const contracts = Object.fromEntries(contractNames.map((name, index) => [name, { address: ethers.toBeHex(100 + index, 20) }]));
  const roles = { owner: accounts[0].address, user: accounts[1].address, relayer: accounts[2].address };
  const manifest = {
    version: "institutional-deployment-v2", status: "ready", accounts: { A: roles, B: roles },
    chains: {
      A: { chainId: 41001, rpc: "http://127.0.0.1:18545", contracts },
      B: { chainId: 41002, rpc: "http://127.0.0.1:19545", contracts },
    },
    securityProfile: {
      attestors: attestors.map((wallet) => wallet.address), attestorThreshold: 3,
      governanceMode: "timelock-enforced", governanceDelaySeconds: "60",
    },
  };
  const deploymentPath = join(directory, "deployment.json");
  const attestorSecretsPath = join(directory, "attestors.json");
  await writeJsonAtomic(deploymentPath, manifest);
  await writeJsonAtomic(attestorSecretsPath, {
    version: "institutional-attestor-secrets-v1", attestors: attestors.map((wallet) => ({ privateKey: wallet.privateKey })),
  });
  const interfaces = Object.values(await loadViewArtifacts()).map(({ abi }) => new ethers.Interface(abi));
  const state = { bankA: false, bankB: true, block: 100, relayAttempts: 0, attestorsClosed: 0, relayClosed: 0 };
  const provider = (key) => ({
    async getNetwork() {
      if (!state[key === "A" ? "bankA" : "bankB"]) throw new Error(`Bank ${key} RPC unavailable`);
      return { chainId: key === "B" && state.wrongChain ? 42n : BigInt(manifest.chains[key].chainId) };
    },
    async getCode() { await this.getNetwork(); return key === "B" && state.missingCode ? "0x" : "0x01"; },
    async getBlockNumber() { await this.getNetwork(); return state.block; },
    async call({ data }) {
      await this.getNetwork();
      for (const iface of interfaces) {
        const fragment = iface.getFunction(data.slice(0, 10));
        if (!fragment) continue;
        const values = { getMinDelay: 60n, effectiveStatus: 1n, availableLiquidity: ethers.parseEther("100000"), debtOf: ethers.parseEther("10") };
        const result = fragment.outputs.map(({ type }) => type === "bool" ? false : (values[fragment.name] ?? 1n));
        return iface.encodeFunctionResult(fragment, result);
      }
      throw new Error(`Unexpected status call ${data.slice(0, 10)}`);
    },
    destroy() {},
  });
  const makeRuntime = (overrides = {}) => new InstitutionalDemoRuntime({
    deploymentPath, attestorSecretsPath, activityPath: join(directory, "activity.json"), runtimeRoot: directory,
    logger: { error() {} },
    createProvider: (rpc) => provider(rpc === manifest.chains.A.rpc ? "A" : "B"),
    createSigner: (_rpc, key, index) => accounts[state.wrongSigner && key === "B" ? 0 : index].connect(provider(key)),
    startAttestors: async () => ({
      nodes: Array.from({ length: 4 }, () => ({ server: { listening: !state.attestorsDown } })),
      endpoints: [], async close() { state.attestorsClosed += 1; },
    }),
    startRelay: async () => {
      state.relayAttempts += 1;
      if (state.relayAttempts === 1) throw new Error("Temporary relay startup failure");
      return { engine: { async tick() { return {}; } }, journal: { async close() { state.relayClosed += 1; } } };
    },
    ...overrides,
  });
  return { state, makeRuntime };
}

async function until(check) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(25);
  }
  assert.fail("Runtime did not reach the expected state");
}

test("Bank B initializes and restarts during Bank A downtime, and one relay recovers", async (t) => {
  const { state, makeRuntime } = await fixture(t);
  let runtime = makeRuntime();
  t.after(() => runtime.close());
  await runtime.initialize();
  assert.equal((await runtime.status()).repaymentStatus, "unknown");
  state.block += 1;
  const degraded = await runtime.status();
  assert.equal(degraded.repaymentReady, true);
  assert.equal(degraded.laneReady, false);
  assert.equal(degraded.balances.outstandingDebt, "10.0");
  assert.equal(degraded.chains.A.readable, false);

  await runtime.close();
  runtime = makeRuntime();
  await runtime.initialize();
  assert.equal((await runtime.status()).repaymentStatus, "unknown");
  state.block += 1;
  assert.equal((await runtime.status()).repaymentReady, true);

  state.bankA = true;
  await until(() => state.relayAttempts === 1 && state.attestorsClosed === 1);
  assert.equal((await runtime.status()).repaymentReady, true);
  await until(() => state.relayAttempts === 2 && runtime.relayHealth.lastHealthyAt);
  await runtime.status();
  state.block += 1;
  assert.equal((await runtime.status()).laneReady, true);
  assert.equal(state.relayAttempts, 2);

  runtime.context.attestorCluster.nodes.forEach(({ server }) => { server.listening = false; });
  assert.equal((await runtime.status()).laneReady, false);
  assert.equal((await runtime.status()).repaymentReady, true);
  state.bankA = false;
  assert.equal((await runtime.status()).repaymentReady, true);
  state.bankB = false;
  await assert.rejects(runtime.execute({ action: "repayAll", requestId: "repay-offline-bank-b" }),
    (error) => error.statusCode === 503 && /Bank B is not ready/.test(error.message));
  await runtime.close();
  assert.equal(state.relayClosed, 1);
});

test("local initialization rejects a mismatched Bank B chain, signer or deployment", async (t) => {
  const { state, makeRuntime } = await fixture(t);
  const runtime = makeRuntime();
  t.after(() => runtime.close());
  state.wrongChain = true;
  await assert.rejects(runtime.initialize(), /Bank B RPC chain/);
  state.wrongChain = false;
  state.wrongSigner = true;
  await assert.rejects(runtime.initialize(), /Bank B user signer/);
  state.wrongSigner = false;
  state.missingCode = true;
  await assert.rejects(runtime.initialize(), /missing contract code/);
  assert.equal(runtime.context, null);
  assert.equal(state.relayAttempts, 0);
});
