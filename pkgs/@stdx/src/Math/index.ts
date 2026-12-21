/**
 * Exact arithmetic: arbitrary-precision decimals, fractions, integer number theory and descriptive
 * statistics. Every failure is a {@link MathError}. For plain `number` and `bigint` helpers, see
 * `Num` and `BigInt`.
 * @module
 */
/** Arbitrary-precision decimals with explicit scale and rounding. */
export * as BigDecimal from "./BigDecimal.ts";
/** Exact fractions of bigints, normalized to lowest terms. */
export * as Rational from "./Rational.ts";
/** Descriptive statistics over finite numbers with typed failures. */
export * as Stats from "./Stats.ts";
/** Count combinations, factor integers, compute modular powers and divide whole units fairly. */
export * as IntegerMath from "./IntegerMath.ts";
export { MathError } from "./MathError.ts";
