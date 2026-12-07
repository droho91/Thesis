import assert from "node:assert/strict";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ethers } from "ethers";
import { InstitutionalDemoRuntime } from "../../../services/institutional-demo-runtime.mjs";
import { writeJsonAtomic } from "../../../services/shared/json-file.mjs";
import { loadArtifact } from "../../ops/besu/runtime.mjs";

const COLLATERAL = ethers.parseEther("30");
const PRINCIPAL = ethers.parseEther("10");
const PARTIAL_LIMIT = "2";

export async function verifyDegradedRepayment({ manifest, contracts, owner, attestorSecretsPath, runDirectory, waitForTx, txOptions }) {
  const borrower = manifest.accounts.B.user;
  const pool = contracts.lendingPoolBUser;
  const oracleArtifact = await loadArtifact("apps/ManualAssetOracle.sol", "ManualAssetOracle");
  const oracle = new ethers.Contract(manifest.chains.B.contracts.oracle.address, oracleArtifact.abi, owner);
  const oracleMaxStaleness = await oracle.maxStaleness();
  const proxy = await bankAProxy(manifest.chains.A.rpc);
  let runtime;
  let oracleChanged = false;
  try {
    const options = {
      deploymentPath: resolve(runDirectory, "degraded-deployment.json"),
      attestorSecretsPath,
      activityPath: resolve(runDirectory, "degraded-activity.json"),
      runtimeRoot: resolve(runDirectory, "degraded-runtime"),
    };
    const deployment = structuredClone(manifest);
    deployment.chains.A.rpc = proxy.rpc;
    await writeJsonAtomic(options.deploymentPath, deployment);
    runtime = new InstitutionalDemoRuntime(options);
    await runtime.initialize();
    await waitForStatus(runtime, (status) => status.laneReady, "initial cross-chain readiness");

    assert.equal(await pool.debtOf(borrower), 0n);
    assert.equal(await pool.collateralBalance(borrower), 0n);
    const poolAddress = await pool.getAddress();
    const currentAllowance = await contracts.voucherTokenB.allowance(borrower, poolAddress);
    if (currentAllowance < COLLATERAL) {
      await waitForTx(await contracts.voucherTokenB.approve(poolAddress, COLLATERAL, txOptions()), "degraded collateral allowance");
    }
    const deposit = await waitForTx(await pool.depositCollateral(COLLATERAL, txOptions()), "degraded collateral deposit");
    const borrow = await waitForTx(await pool.borrow(PRINCIPAL, txOptions()), "degraded loan origination");
    const stale = await waitForTx(await oracle.setMaxStaleness(1, txOptions()), "shorten valuation validity");
    oracleChanged = true;
    proxy.setAvailable(false);
    const originalRuntime = await waitForStatus(runtime, isDegraded, "Bank B with Bank A RPC and valuation unavailable");
    const partial = await runtime.execute({ action: "repay", amount: PARTIAL_LIMIT, requestId: "evidence-degraded-partial" });
    assert.equal(partial.operation.status, "completed");
    assert.equal(isDegraded(partial.status), true);
    assert.ok(await pool.debtOf(borrower) > 0n, "partial repayment must leave debt for the restart check");

    await runtime.close();
    runtime = new InstitutionalDemoRuntime(options);
    await runtime.initialize();
    const restarted = await waitForStatus(runtime, isDegraded, "Bank B readiness after restart during Bank A outage");
    const replay = await runtime.execute({ action: "repay", amount: PARTIAL_LIMIT, requestId: "evidence-degraded-partial" });
    assert.equal(replay.replayed, true);
    assert.equal(replay.operation.sourceTransaction, partial.operation.sourceTransaction);
    const final = await runtime.execute({ action: "repayAll", requestId: "evidence-degraded-final" });
    assert.equal(final.operation.status, "completed");
    assert.equal(isDegraded(final.status), true);
    const remainingShares = await pool.debtShares(borrower);
    const remainingDebt = await pool.debtOf(borrower);
    assert.equal(remainingShares, 0n);
    assert.equal(remainingDebt, 0n);
    await assert.rejects(pool.collateralValue(borrower), /PRICE_STALE/);
    const balanceBefore = await contracts.voucherTokenB.balanceOf(borrower);
    const withdrawal = await waitForTx(await pool.withdrawCollateral(COLLATERAL, txOptions()), "withdraw debt-free collateral under stale valuation");
    const withdrawn = await contracts.voucherTokenB.balanceOf(borrower) - balanceBefore;
    assert.equal(withdrawn, COLLATERAL);
    assert.equal(await pool.collateralBalance(borrower), 0n);

    proxy.setAvailable(true);
    const recovered = await waitForStatus(runtime, (status) => status.laneReady, "cross-chain readiness after Bank A RPC recovery");
    const bridge = await runtime.execute({ action: "bridge", amount: "1", requestId: "evidence-degraded-recovery-bridge" });
    assert.equal(bridge.operation.status, "completed");
    assert.ok(bridge.operation.receiveTransaction && bridge.operation.acknowledgementTransaction);
    return {
      status: "passed",
      model: "bank-a-rpc-isolation",
      collateralAmount: COLLATERAL.toString(),
      borrowedAmount: PRINCIPAL.toString(),
      depositTransaction: deposit.hash,
      borrowTransaction: borrow.hash,
      staleValuationTransaction: stale.hash,
      partialRepaymentTransaction: partial.operation.sourceTransaction,
      partialPayment: ethers.parseEther(partial.operation.amount).toString(),
      replayedTransaction: replay.operation.sourceTransaction,
      finalRepaymentTransaction: final.operation.sourceTransaction,
      finalPayment: ethers.parseEther(final.operation.amount).toString(),
      remainingDebt: remainingDebt.toString(),
      remainingDebtShares: remainingShares.toString(),
      withdrawalTransaction: withdrawal.hash,
      withdrawnAmount: withdrawn.toString(),
      bankABlockDuringOutage: restarted.chains.A.blockNumber,
      bankABlockAfterRecovery: recovered.chains.A.blockNumber,
      bankBBlockBeforeRestart: originalRuntime.chains.B.blockNumber,
      bankBBlockAfterRestart: restarted.chains.B.blockNumber,
      recoveryMessageId: bridge.operation.messageId,
      recoverySourceTransaction: bridge.operation.sourceTransaction,
      recoveryReceiveTransaction: bridge.operation.receiveTransaction,
      recoveryAcknowledgementTransaction: bridge.operation.acknowledgementTransaction,
    };
  } finally {
    try {
      if (oracleChanged) await waitForTx(await oracle.setMaxStaleness(oracleMaxStaleness, txOptions()), "restore valuation validity");
    } finally {
      try {
        await runtime?.close();
      } finally {
        await proxy.close();
      }
    }
  }
}

function isDegraded(status) {
  return status.repaymentReady && !status.laneReady && status.chains.A.readable === false
    && status.risk.valuationReady === false;
}

async function waitForStatus(runtime, predicate, label) {
  const deadline = Date.now() + 60_000;
  let status;
  while (Date.now() < deadline) {
    status = await runtime.status();
    if (predicate(status)) return status;
    await delay(400);
  }
  throw new Error(`${label} timed out: ${status?.error || status?.relay?.lastError || status?.message || "status condition not reached"}`);
}

async function bankAProxy(upstream) {
  let available = true;
  const server = createServer(async (request, response) => {
    if (!available) {
      response.writeHead(503).end();
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const forwarded = await fetch(upstream, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: Buffer.concat(chunks),
        signal: AbortSignal.timeout(5_000),
      });
      response.writeHead(forwarded.status, { "content-type": "application/json" });
      response.end(Buffer.from(await forwarded.arrayBuffer()));
    } catch {
      response.writeHead(502).end();
    }
  });
  await new Promise((accept, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", accept);
  });
  return {
    rpc: `http://127.0.0.1:${server.address().port}`,
    setAvailable(value) { available = value; },
    close() { return new Promise((accept, reject) => server.close((error) => error ? reject(error) : accept())); },
  };
}
