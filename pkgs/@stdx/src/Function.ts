/**
 * Compose synchronous steps. `pipe(value, f, g, h)` passes a value through the functions in order and
 * returns the result; `flow(f, g, h)` builds a reusable function from the same steps. Both are typed up to
 * eleven steps. Each step receives the previous result as it is: a promise stays a promise and a `Result`
 * stays a `Result`, so `pipe` does not unwrap or await.
 *
 * A `Result` has its own methods (`map`, `flatMap`, `fold`), so a chain on a `Result` rarely needs `pipe`.
 * It is useful for plain values and for functions you want to name once and reuse.
 *
 * @example
 * ```ts
 * import { pipe } from "@d4ario0/stdx";
 *
 * pipe(" Ada ", text => text.trim(), text => text.length); // 3
 * ```
 *
 * @module
 */
import { guard } from "./_internal/guard.ts";

type Step<A, B> = (value: A) => B;

function applySteps(value: unknown, steps: Step<unknown, unknown>[]) {
  for (const step of steps) value = step(value);
  return value;
}

/**
 * Pass a value through up to ten functions in order. With no steps, return the input.
 * @example
 * ```ts
 * import { pipe } from "@d4ario0/stdx";
 *
 * pipe("  Ada ", s => s.trim(), s => s.length); // 3
 * ```
 *
 * @throws `Panic` if a step throws synchronously.
 *
 * @category composition
 */
export function pipe<A>(value: A): A;
export function pipe<A, B>(value: A, ab: Step<A, B>): B;
export function pipe<A, B, C>(value: A, ab: Step<A, B>, bc: Step<B, C>): C;
export function pipe<A, B, C, D>(value: A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>): D;
export function pipe<A, B, C, D, E>(value: A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>, de: Step<D, E>): E;
export function pipe<A, B, C, D, E, F>(value: A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>, de: Step<D, E>, ef: Step<E, F>): F;
export function pipe<A, B, C, D, E, F, G>(value: A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>, de: Step<D, E>, ef: Step<E, F>, fg: Step<F, G>): G;
export function pipe<A, B, C, D, E, F, G, H>(value: A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>, de: Step<D, E>, ef: Step<E, F>, fg: Step<F, G>, gh: Step<G, H>): H;
export function pipe<A, B, C, D, E, F, G, H, I>(value: A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>, de: Step<D, E>, ef: Step<E, F>, fg: Step<F, G>, gh: Step<G, H>, hi: Step<H, I>): I;
export function pipe<A, B, C, D, E, F, G, H, I, J>(value: A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>, de: Step<D, E>, ef: Step<E, F>, fg: Step<F, G>, gh: Step<G, H>, hi: Step<H, I>, ij: Step<I, J>): J;
export function pipe<A, B, C, D, E, F, G, H, I, J, K>(value: A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>, de: Step<D, E>, ef: Step<E, F>, fg: Step<F, G>, gh: Step<G, H>, hi: Step<H, I>, ij: Step<I, J>, jk: Step<J, K>): K;
export function pipe(value: unknown, ...steps: Step<unknown, unknown>[]): unknown {
  return guard("pipe", () => applySteps(value, steps));
}

/**
 * Compose up to ten functions into a reusable function. Only the first can take
 * multiple arguments. Each later step receives one value.
 * @example
 * ```ts
 * import { flow } from "@d4ario0/stdx";
 *
 * const label = flow((name: string) => name.trim(), name => name.toUpperCase());
 * label(" Ada "); // "ADA"
 * ```
 *
 * @throws The returned function throws `Panic` if a step throws synchronously.
 *
 * @category composition
 */
export function flow<Args extends unknown[], A>(first: (...args: Args) => A): (...args: Args) => A;
export function flow<Args extends unknown[], A, B>(first: (...args: Args) => A, ab: Step<A, B>): (...args: Args) => B;
export function flow<Args extends unknown[], A, B, C>(first: (...args: Args) => A, ab: Step<A, B>, bc: Step<B, C>): (...args: Args) => C;
export function flow<Args extends unknown[], A, B, C, D>(first: (...args: Args) => A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>): (...args: Args) => D;
export function flow<Args extends unknown[], A, B, C, D, E>(first: (...args: Args) => A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>, de: Step<D, E>): (...args: Args) => E;
export function flow<Args extends unknown[], A, B, C, D, E, F>(first: (...args: Args) => A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>, de: Step<D, E>, ef: Step<E, F>): (...args: Args) => F;
export function flow<Args extends unknown[], A, B, C, D, E, F, G>(first: (...args: Args) => A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>, de: Step<D, E>, ef: Step<E, F>, fg: Step<F, G>): (...args: Args) => G;
export function flow<Args extends unknown[], A, B, C, D, E, F, G, H>(first: (...args: Args) => A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>, de: Step<D, E>, ef: Step<E, F>, fg: Step<F, G>, gh: Step<G, H>): (...args: Args) => H;
export function flow<Args extends unknown[], A, B, C, D, E, F, G, H, I>(first: (...args: Args) => A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>, de: Step<D, E>, ef: Step<E, F>, fg: Step<F, G>, gh: Step<G, H>, hi: Step<H, I>): (...args: Args) => I;
export function flow<Args extends unknown[], A, B, C, D, E, F, G, H, I, J>(first: (...args: Args) => A, ab: Step<A, B>, bc: Step<B, C>, cd: Step<C, D>, de: Step<D, E>, ef: Step<E, F>, fg: Step<F, G>, gh: Step<G, H>, hi: Step<H, I>, ij: Step<I, J>): (...args: Args) => J;
export function flow<Args extends unknown[]>(first: (...args: Args) => unknown, ...steps: Step<unknown, unknown>[]) {
  return (...args: Args) => guard("flow", () => applySteps(first(...args), steps));
}
