/**
 * Group related operations behind explicit dependencies. Extend `Service<Dependencies>`, build an instance
 * with `Service.make(deps)` (or `new`), and read the dependencies as `this.deps`. Inside a method, `this.gen`
 * and `this.genCatching` run a `Result` generator with the service as `this`, so `yield*` steps can use
 * `this.deps` and the error type is inferred from them. Use `genCatching` when a dependency may throw or reject.
 *
 * There is no container: the caller creates and closes the clients, and the service only uses them. See
 * "Creating a service" in the guides.
 *
 * @example
 * ```ts
 * import { Service } from "@d4ario0/stdx";
 *
 * class Greeter extends Service<{ name: string }> {
 *   greet() { return `Hi ${this.deps.name}`; }
 * }
 * Greeter.make({ name: "Ada" }).greet(); // "Hi Ada"
 * ```
 *
 * @module
 */
import { Result } from "./Result.ts";

/**
 * Extend with the dependencies your service needs. The inherited constructor
 * accepts them as one object and keeps the original references.
 *
 * @category construction
 */
export abstract class Service<Dependencies extends object> {
  /** Construct the calling subclass with its own constructor arguments. */
  static make<Args extends unknown[], S>(
    this: new (...args: Args) => S,
    ...args: NoInfer<Args>
  ): S {
    return new this(...args);
  }

  protected readonly deps: Readonly<Dependencies>;

  constructor(deps: Dependencies) {
    this.deps = deps;
  }

  /** Run a Result generator with the service instance as its receiver. */
  protected gen<T extends Generator | AsyncGenerator>(fn: (this: this) => T) {
    return Result.gen(this, fn);
  }

  /** Capture thrown exceptions and rejected promises, optionally mapping the cause. */
  protected genCatching<T extends Generator | AsyncGenerator, E = Error>(
    fn: (this: this) => T,
    transformError?: (cause: unknown) => E,
  ) {
    return Result.genCatching(this, fn, transformError);
  }
}
