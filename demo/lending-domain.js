import {
  TOKEN_SCALE,
  formatTokenRatio,
  minTokenAmount,
  normalizeTokenAmount,
  parseTokenUnits,
  tokenRatioMeterPercent,
  tryTokenUnits,
} from "./token-amount.js";

const SMALL_BALANCE_THRESHOLD = parseTokenUnits("0.01");
const LENDING_ACTIONS = Object.freeze(["deposit", "borrow", "repay", "repayAll", "withdraw"]);

export const LENDING_MODES = Object.freeze({
  deposit: Object.freeze({
    label: "Voucher amount",
    unit: "vA",
    limitLabel: "Available voucher",
    limit: (status) => status?.balances?.voucherAvailable ?? null,
    button: "Activate collateral",
    icon: "lock-keyhole",
  }),
  borrow: Object.freeze({
    label: "Borrow amount",
    unit: "bCASH",
    limitLabel: "Borrowing capacity",
    limit: (status) => status?.risk?.availableBorrow ?? null,
    button: "Borrow from Bank B",
    icon: "banknote",
  }),
  repay: Object.freeze({
    label: "Repayment amount",
    unit: "bCASH",
    limitLabel: "Repayable from wallet",
    limit: (status) => {
      const { outstandingDebt, creditAvailable } = status?.balances || {};
      return outstandingDebt == null || creditAvailable == null ? null : minTokenAmount(outstandingDebt, creditAvailable);
    },
    button: "Repay debt",
    icon: "hand-coins",
  }),
  withdraw: Object.freeze({
    label: "Collateral amount",
    unit: "vA",
    limitLabel: "Withdrawable collateral",
    limit: (status) => tokenUnits(status?.balances?.outstandingDebt) > 0n
      ? "0"
      : status?.balances?.outstandingDebt == null ? null : status.balances.activeCollateral ?? null,
    button: "Withdraw collateral",
    icon: "arrow-up-right",
  }),
});

export function tokenUnits(value) {
  return tryTokenUnits(value ?? "0") ?? 0n;
}

export function isSmallBalance(status) {
  const debt = tokenUnits(status?.balances?.outstandingDebt);
  return debt > 0n && debt < SMALL_BALANCE_THRESHOLD;
}

export function canRepayDebt(status) {
  const debt = tokenUnits(status?.balances?.outstandingDebt);
  return debt > 0n && tokenUnits(status?.balances?.creditAvailable) >= debt;
}

export function lendingSubmissionAction(mode, { repayFullDebt = false } = {}) {
  return mode === "repay" && repayFullDebt ? "repayAll" : mode;
}

export function actionReadinessMessage(action, status) {
  const laneReady = status?.laneReady ?? status?.ready;
  const repaying = action === "repay" || action === "repayAll";
  if (repaying ? !(status?.repaymentReady ?? laneReady) : !laneReady) {
    if (repaying && status?.repaymentStatus === "unknown") return "Waiting for Bank B to produce a new block.";
    if (repaying && status?.repaymentStatus === "stalled") return "Bank B block production has stalled.";
    return repaying ? "Bank B is not ready for repayment." : "Institutional lane is not ready.";
  }
  if (action === "borrow" && status.risk?.valuationReady === false) {
    return "Current asset prices are unavailable. Refresh the oracle before borrowing.";
  }
  return null;
}

export function validateAction(action, rawValue, status) {
  const readinessMessage = actionReadinessMessage(action, status);
  if (readinessMessage) return invalid(readinessMessage);
  if (LENDING_ACTIONS.includes(action) && status.risk.accrualCatchUpRequired) {
    return invalid("Interest accrual must be caught up by the keeper before lending actions continue.");
  }
  if (action === "borrow" && status.risk.accountDefaulted) {
    return invalid("Borrowing is frozen after default until governed credit resolution.");
  }
  if (action === "borrow" && status.risk.borrowPaused) {
    return invalid("New borrowing is paused by risk governance.");
  }
  if (action === "withdraw" && status.risk.collateralWithdrawalPaused) {
    return invalid("Collateral withdrawal is paused by risk governance.");
  }
  const balances = status.balances;
  const required = {
    bridge: [balances.canonicalAvailable],
    deposit: [balances.voucherAvailable],
    borrow: [status.risk.availableBorrow],
    repay: [balances.outstandingDebt, balances.creditAvailable],
    repayAll: [balances.outstandingDebt, balances.creditAvailable],
    withdraw: [balances.outstandingDebt, balances.activeCollateral],
    return: [balances.outstandingDebt, balances.activeCollateral, balances.voucherAvailable],
  }[action];
  if (required?.some((amount) => tryTokenUnits(amount) == null)) {
    return invalid("The on-chain amounts required for this action are unavailable.");
  }
  if (action === "repayAll") {
    if (tokenUnits(status?.balances?.outstandingDebt) === 0n) return invalid("No outstanding debt remains.");
    if (!canRepayDebt(status)) return invalid("Wallet bCASH balance is insufficient to repay the complete debt.");
    return { ok: true, value: status.balances.outstandingDebt, message: "" };
  }

  const value = tryTokenUnits(rawValue);
  if (value == null) return invalid("Enter a decimal amount with at most 18 decimal places.");
  if (value <= 0n) return invalid("Enter an amount greater than zero.");

  const debt = tokenUnits(status.balances.outstandingDebt);
  const collateral = tokenUnits(status.balances.activeCollateral);
  const limits = {
    bridge: tokenUnits(status.balances.canonicalAvailable),
    deposit: tokenUnits(status.balances.voucherAvailable),
    borrow: tokenUnits(status.risk.availableBorrow),
    repay: minimumUnits(debt, tokenUnits(status.balances.creditAvailable)),
    withdraw: debt > 0n ? 0n : collateral,
    return: debt > 0n || collateral > 0n ? 0n : tokenUnits(status.balances.voucherAvailable),
  };

  if (action === "withdraw" && debt > 0n) {
    return invalid(isSmallBalance(status) ? "Repay the small remaining balance before withdrawing collateral." : "Repay outstanding debt before withdrawing collateral.");
  }
  if (action === "return" && debt > 0n) {
    return invalid(isSmallBalance(status) ? "Repay the small remaining balance before settlement." : "Repay outstanding debt before settlement.");
  }
  if (action === "return" && collateral > 0n) return invalid("Withdraw lending collateral before settlement.");
  if (value > (limits[action] || 0n)) return invalid("Amount exceeds the available on-chain limit.");
  return { ok: true, value: normalizeTokenAmount(rawValue), message: "" };
}

export function healthPresentation(status) {
  if (status?.balances?.outstandingDebt == null) {
    return { value: "—", label: "Unavailable", longLabel: "Debt balance unavailable", meter: 0, tone: "unavailable" };
  }
  const debt = tokenUnits(status?.balances?.outstandingDebt);
  if (debt === 0n) {
    return { value: "∞", label: "No debt", longLabel: "No active debt", meter: 100, tone: "safe" };
  }
  if (status?.risk?.valuationReady === false) {
    return { value: "—", label: "Unavailable", longLabel: "Current asset prices unavailable", meter: 0, tone: "unavailable" };
  }

  const factor = tokenUnits(status?.risk?.healthFactor);
  if (factor < TOKEN_SCALE) {
    return { value: formatTokenRatio(status?.risk?.healthFactor), label: "Liquidatable", longLabel: "Below threshold", meter: 18, tone: "danger" };
  }
  if (factor < TOKEN_SCALE * 5n / 4n) {
    return { value: formatTokenRatio(status?.risk?.healthFactor), label: "Watch", longLabel: "Close to threshold", meter: 38, tone: "caution" };
  }
  return {
    value: formatTokenRatio(status?.risk?.healthFactor),
    label: "Healthy",
    longLabel: "Healthy position",
    meter: tokenRatioMeterPercent(status?.risk?.healthFactor),
    tone: "safe",
  };
}

function minimumUnits(left, right) {
  return left < right ? left : right;
}

function invalid(message) {
  return { ok: false, value: null, message };
}
