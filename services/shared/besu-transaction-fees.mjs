// Besu enables London at genesis with zeroBaseFee and min-gas-price=0.
// Fully specified EIP-1559 fees let ethers skip unnecessary fee RPCs.
export function withBesuTransactionFees(transaction) {
  const request = { ...transaction };
  if (request.gasPrice == null && request.maxFeePerGas == null && request.maxPriorityFeePerGas == null) {
    request.type ??= 2;
    if (request.type === 0 || request.type === 1) {
      request.gasPrice = 0n;
    } else {
      request.maxFeePerGas = 0n;
      request.maxPriorityFeePerGas = 0n;
    }
  }
  return request;
}
