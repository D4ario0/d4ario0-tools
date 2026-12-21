/**
 * Measure spread, find percentiles and modes, or compare two series with covariance and correlation.
 * Use `Num.average` and `Num.median` in core for the mean and median.
 *
 * Each operation consumes its iterable once. A non-finite value gives `InvalidInput`.
 * Too few observations give `EmptyInput`: sample statistics require two, all others at least one.
 *
 * @example
 * ```ts
 * import { Stats } from "@d4ario0/stdx";
 *
 * Stats.stdDev([2, 4, 4, 4, 5, 5, 7, 9]).getOrThrow(); // 2
 * Stats.percentile([1, 2, 3, 4, 5], 90).getOrThrow();   // 4.6
 * ```
 * @module
 */
import { Result } from "../Result.ts";
import { MathError } from "./MathError.ts";

const collect: (values: Iterable<number>, minimum?: number) => Result<number[], MathError> =
  /* @__PURE__ */ Result.fn(function* collect(values: Iterable<number>, minimum: number = 1) {
  const items: number[] = [];
  for (const value of values) {
    if (!Number.isFinite(value)) {
      return yield* new MathError({ kind: "InvalidInput", message: "Expected finite numbers, got " + value });
    }
    items.push(value);
  }
  if (items.length >= minimum) return items;
  return yield* new MathError({
    kind: "EmptyInput",
    message: "Expected at least " + minimum + " value" + (minimum === 1 ? "" : "s"),
  });
});

const finite = (n: number): Result<number, MathError> =>
  Number.isFinite(n)
    ? Result.ok(n)
    : Result.error(new MathError({ kind: "InvalidInput", message: "Result overflowed" }));

/**
 * Compute population variance using `n` as the divisor.
 * @category spread
 */
export function variance(values: Iterable<number>): Result<number, MathError> {
  return collect(values).flatMap(items => spread(items, items.length));
}

/**
 * Estimate variance using `n - 1` as the divisor.
 * @returns The sample variance, or `EmptyInput` for fewer than two observations.
 * @example
 * ```ts
 * const variance = Stats.sampleVariance([42]);
 * if (!variance.ok) console.log(variance.error.kind); // "EmptyInput"
 * ```
 * @category spread
 */
export function sampleVariance(values: Iterable<number>): Result<number, MathError> {
  return collect(values, 2).flatMap(items => spread(items, items.length - 1));
}

/**
 * Compute the square root of the population variance.
 * @category spread
 */
export function stdDev(values: Iterable<number>): Result<number, MathError> {
  return variance(values).map(Math.sqrt);
}

/**
 * Compute the square root of the sample variance. Requires at least two values.
 * @category spread
 */
export function sampleStdDev(values: Iterable<number>): Result<number, MathError> {
  return sampleVariance(values).map(Math.sqrt);
}

// Welford's method stays accurate when the mean is large relative to the spread.
function spread(items: number[], divisor: number): Result<number, MathError> {
  let mean = 0;
  let m2 = 0;
  items.forEach((value, index) => {
    const delta = value - mean;
    mean += delta / (index + 1);
    m2 += delta * (value - mean);
  });
  return finite(m2 / divisor);
}

/**
 * Find percentile `p` by linear interpolation between adjacent ranks.
 * `percentile(v, 50)` equals the median.
 *
 * @returns The percentile, `EmptyInput` for no values, or `InvalidInput` for non-finite data or `p` outside `[0, 100]`.
 * @category distribution
 */
export const percentile: (values: Iterable<number>, p: number) => Result<number, MathError> =
  /* @__PURE__ */ Result.fn(function* percentile(values: Iterable<number>, p: number) {
  if (!(p >= 0 && p <= 100)) {
    return yield* new MathError({ kind: "InvalidInput", message: "Percentile must be within [0, 100], got " + p });
  }
  const items = yield* collect(values);
  items.sort((a, b) => a - b);
  const rank = (p / 100) * (items.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  return low === high ? items[low]! : items[low]! + (items[high]! - items[low]!) * (rank - low);
});

/**
 * Return all values tied for the highest frequency, in ascending order.
 * @category distribution
 */
export function mode(values: Iterable<number>): Result<number[], MathError> {
  return collect(values).map(items => {
    const counts = new Map<number, number>();
    for (const item of items) counts.set(item === 0 ? 0 : item, (counts.get(item === 0 ? 0 : item) ?? 0) + 1);
    const best = Math.max(...counts.values());
    return [...counts].filter(([, count]) => count === best).map(([value]) => value).sort((a, b) => a - b);
  });
}

/**
 * Compute population covariance for paired observations.
 * @returns The covariance, `EmptyInput` for an empty series or `InvalidInput` for unequal lengths or non-finite values.
 * @category relationships
 */
export const covariance: (xs: Iterable<number>, ys: Iterable<number>) => Result<number, MathError> =
  /* @__PURE__ */ Result.fn(function* covariance(xs: Iterable<number>, ys: Iterable<number>) {
  const a = yield* collect(xs);
  const b = yield* collect(ys);
  if (a.length !== b.length) {
    return yield* new MathError({ kind: "InvalidInput", message: "Series lengths differ: " + a.length + " and " + b.length });
  }
  const meanA = a.reduce((s, v) => s + v, 0) / a.length;
  const meanB = b.reduce((s, v) => s + v, 0) / b.length;
  return yield* finite(a.reduce((s, v, i) => s + (v - meanA) * (b[i]! - meanB), 0) / a.length);
});

/**
 * Compute the Pearson correlation of two equal-length series.
 * @returns The coefficient, `EmptyInput` for an empty series or `InvalidInput` for a constant series, unequal lengths or non-finite values.
 * @category relationships
 */
export const correlation: (xs: Iterable<number>, ys: Iterable<number>) => Result<number, MathError> =
  /* @__PURE__ */ Result.fn(function* correlation(xs: Iterable<number>, ys: Iterable<number>) {
  const a = [...xs];
  const b = [...ys];
  const cov = yield* covariance(a, b);
  const va = yield* variance(a);
  const vb = yield* variance(b);
  if (va === 0 || vb === 0) {
    return yield* new MathError({ kind: "InvalidInput", message: "Correlation is undefined for a constant series" });
  }
  return yield* finite(cov / Math.sqrt(va * vb));
});
