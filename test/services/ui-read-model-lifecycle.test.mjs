import assert from "node:assert/strict";
import test from "node:test";
import { ethers } from "ethers";
import {
  deriveInstitutionalWorkflow,
  observeChainProgress,
  parseActionAmount,
  readInstitutionalStatus,
  summarizeRelayJournal,
} from "../../scripts/ui/read-model.mjs";

const ADDRESS = "0x00000000000000000000000000000000000000A1";

test("API action amounts reject zero and amounts above the on-chain limit", () => {
  assert.equal(parseActionAmount("12.5"), ethers.parseEther("12.5"));
  assert.throws(() => parseActionAmount("0"), /greater than zero/);
  assert.throws(() => parseActionAmount("2", { maximum: ethers.parseEther("1") }), /exceeds/);
});

test("workflow advances from transfer to lending and debt management", () => {
  const status = {
    ready: true,
    laneReady: true,
    controller: { activeOperation: null },
    balances: {
      canonicalAvailable: "100",
      voucherAvailable: "0",
      activeCollateral: "0",
      outstandingDebt: "0",
    },
    risk: { availableBorrowRaw: "0" },
    activity: { latest: null },
  };
  assert.deepEqual(deriveInstitutionalWorkflow(status), { stage: "transfer", nextAction: "bridge" });
  assert.deepEqual(deriveInstitutionalWorkflow({
    ...status,
    balances: { ...status.balances, voucherAvailable: "25" },
  }), { stage: "lend", nextAction: "deposit" });
  assert.deepEqual(deriveInstitutionalWorkflow({
    ...status,
    balances: { ...status.balances, activeCollateral: "25", outstandingDebt: "10" },
  }), { stage: "manage", nextAction: "repay" });
});

test("relay summary counts jobs and selects the most recently updated message", () => {
  const relay = summarizeRelayJournal({
    jobs: {
      one: { messageId: "one", state: "completed", updatedAt: "2026-01-01T00:00:00.000Z" },
      two: { messageId: "two", state: "received", updatedAt: "2026-01-02T00:00:00.000Z" },
    },
  });
  assert.equal(relay.completedMessages, 1);
  assert.equal(relay.pendingMessages, 1);
  assert.equal(relay.latestJob.messageId, "two");
});

function manifest() {
  const contracts = Object.fromEntries([
    "gateway",
    "collateralApp",
    "canonicalToken",
    "debtToken",
    "voucherToken",
    "lendingPool",
  ].map((name) => [name, { address: ADDRESS }]));
  return {
    version: "institutional-deployment-v2",
    status: "ready",
    chains: {
      A: { rpc: "http://127.0.0.1:18545", contracts },
      B: { rpc: "http://127.0.0.1:19545", contracts },
    },
  };
}

test("fallback status providers are destroyed when the runtime is unreadable", async () => {
  const providers = [];
  const status = await readInstitutionalStatus({
    manifest: manifest(),
    activity: { version: "institutional-demo-state-v1", latest: null, history: [] },
    artifacts: {},
    contracts: {},
    providerFactory() {
      const provider = {
        destroyCalls: 0,
        async getCode() { return "0x"; },
        destroy() { this.destroyCalls += 1; },
      };
      providers.push(provider);
      return provider;
    },
  });

  assert.equal(status.ready, false);
  assert.equal(providers.length, 2);
  assert.deepEqual(providers.map((provider) => provider.destroyCalls), [1, 1]);
});

test("status preserves the Bank B repayment balance when Bank A and valuation reads fail", async () => {
  const deployment = manifest();
  deployment.chains.A.chainId = 41001;
  deployment.chains.B.chainId = 41002;
  deployment.chains.B.contracts.oracle = { address: ADDRESS };
  deployment.accounts = { A: { user: ADDRESS }, B: { user: ADDRESS } };
  deployment.securityProfile = { attestors: [], governanceDelaySeconds: "60" };
  const positive = async () => 1n;
  const pool = Object.fromEntries([
    "collateralBalance", "availableLiquidity", "accruedTotalBorrows", "availableToBorrow", "collateralValue",
    "liquidationThresholdValue", "healthFactorE18", "collateralFactorBps", "liquidationThresholdBps",
    "originationPrincipalDebt", "pausedActionMask", "accrualBacklogSeconds", "accrualBatchesRequired",
    "MAX_ACCRUAL_ELAPSED",
  ].map((method) => [method, positive]));
  const status = await readInstitutionalStatus({
    manifest: deployment,
    activity: { latest: null },
    providers: {
      A: { getCode: async () => "0x01", getBlockNumber: async () => { throw new Error("Bank A offline"); } },
      B: { getCode: async () => "0x01", getBlockNumber: async () => 10 },
    },
    artifacts: {},
    contracts: {
      canonicalTokenA: { balanceOf: positive },
      escrowVaultA: { totalEscrowed: positive },
      voucherTokenB: { balanceOf: positive },
      debtTokenB: { balanceOf: async () => ethers.parseEther("20") },
      lendingPoolB: {
        ...pool,
        debtOf: async () => ethers.parseEther("10"),
        maxBorrow: async () => { throw new Error("PRICE_STALE"); },
      },
      oracleB: { assetPriceE18: positive, assetPriceUpdatedAt: positive },
      gatewayA: { nextNonce: positive },
      gatewayB: { nextNonce: positive },
      checkpointClientA: { latestTrustedHeight: positive },
      checkpointClientB: { latestTrustedHeight: positive },
      identityRegistryA: { effectiveStatus: positive },
      identityRegistryB: { effectiveStatus: positive },
      governanceA: { getMinDelay: positive },
      governanceB: { getMinDelay: positive },
      policyEngineB: { accountDefaulted: async () => false },
    },
  });
  assert.equal(status.repaymentReady, true);
  assert.equal(status.laneReady, false);
  assert.equal(status.chains.A.readable, false);
  assert.equal(status.risk.valuationReady, false);
  assert.equal(status.balances.outstandingDebt, "10.0");
  assert.deepEqual(status.workflow, { stage: "manage", nextAction: "repay" });
});

test("status reads do not destroy providers owned by a long-lived runtime", async () => {
  const providers = {
    A: { destroyCalls: 0, async getCode() { return "0x"; }, destroy() { this.destroyCalls += 1; } },
    B: { destroyCalls: 0, async getCode() { return "0x"; }, destroy() { this.destroyCalls += 1; } },
  };
  const status = await readInstitutionalStatus({
    manifest: manifest(),
    activity: { version: "institutional-demo-state-v1", latest: null, history: [] },
    providers,
    artifacts: {},
    contracts: {},
  });

  assert.equal(status.ready, false);
  assert.equal(providers.A.destroyCalls, 0);
  assert.equal(providers.B.destroyCalls, 0);
});

test("a partially constructed fallback provider set is released", async () => {
  let factoryCalls = 0;
  const first = {
    destroyCalls: 0,
    destroy() { this.destroyCalls += 1; },
  };
  const status = await readInstitutionalStatus({
    manifest: manifest(),
    activity: { version: "institutional-demo-state-v1", latest: null, history: [] },
    providerFactory() {
      factoryCalls += 1;
      if (factoryCalls === 1) return first;
      throw new Error("injected Bank B provider failure");
    },
  });

  assert.equal(status.ready, false);
  assert.match(status.error, /injected Bank B provider failure/);
  assert.equal(first.destroyCalls, 1);
});

test("chain liveness requires observed progress and expires when heads stop advancing", () => {
  const first = observeChainProgress({}, { A: 10, B: 20 }, { now: 1_000, staleAfterMs: 5_000 });
  assert.equal(first.chainsProgressing, false);
  const progressing = observeChainProgress(first.chains, { A: 11, B: 21 }, { now: 2_000, staleAfterMs: 5_000 });
  assert.equal(progressing.chainsProgressing, true);
  const recent = observeChainProgress(progressing.chains, { A: 11, B: 21 }, { now: 6_000, staleAfterMs: 5_000 });
  assert.equal(recent.chainsProgressing, true);
  const stale = observeChainProgress(recent.chains, { A: 11, B: 21 }, { now: 7_001, staleAfterMs: 5_000 });
  assert.equal(stale.chainsProgressing, false);
});

test("relay and quorum readiness are independent semantic signals", () => {
  const relay = summarizeRelayJournal({ jobs: {} }, {
    activeAttestors: 3,
    attestorThreshold: 3,
    relayHealth: {
      lastAttemptAt: "1970-01-01T00:00:02.000Z",
      lastHealthyAt: "1970-01-01T00:00:02.000Z",
      lastError: null,
    },
    now: 3_000,
    staleAfterMs: 5_000,
  });
  assert.equal(relay.attestorQuorumReady, true);
  assert.equal(relay.relayerHealthy, true);

  const noQuorum = summarizeRelayJournal({ jobs: {} }, {
    activeAttestors: 1,
    attestorThreshold: 3,
    relayHealth: { lastHealthyAt: "1970-01-01T00:00:02.000Z", lastError: null },
    now: 3_000,
    staleAfterMs: 5_000,
  });
  assert.equal(noQuorum.attestorQuorumReady, false);
  assert.equal(noQuorum.relayerHealthy, true);

  const staleRelay = summarizeRelayJournal({ jobs: {} }, {
    activeAttestors: 4,
    attestorThreshold: 3,
    relayHealth: { lastHealthyAt: "1970-01-01T00:00:02.000Z", lastError: null },
    now: 7_001,
    staleAfterMs: 5_000,
  });
  assert.equal(staleRelay.attestorQuorumReady, true);
  assert.equal(staleRelay.relayerHealthy, false);
});
