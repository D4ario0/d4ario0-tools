/** @internal Sample inclusive safe integer bounds using independent unsigned 32-bit words. */
// Reject the incomplete final bucket so every remainder has equal weight.
export function uniformInt(word: () => number, low: number, high: number): number {
  const wordSize = 2 ** 32;
  const width = high - low + 1;
  if (width <= wordSize) {
    const limit = wordSize - wordSize % width;
    let n = word();
    while (n >= limit) n = word();
    return low + n % width;
  }
  // The full safe-integer interval requires 54 bits, including the sign.
  const span = BigInt(high) - BigInt(low) + 1n;
  const size = 1n << 54n;
  const limit = size - size % span;
  let n: bigint;
  do {
    n = (BigInt(word() >>> 10) << 32n) | BigInt(word());
  } while (n >= limit);
  return Number(BigInt(low) + n % span);
}
