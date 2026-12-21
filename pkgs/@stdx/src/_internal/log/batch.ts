import { Result } from "../../Result.ts";
import { TaggedError } from "../../Data/TaggedErrors.ts";
import type { BatchOptions } from "../../Logging/Sink.ts";
import { guard, guardAsync } from "./guard.ts";

/**
 * A batch window was not an integer from 0 to 2,147,483,647 milliseconds.
 * @category errors
 */
export class InvalidWindow extends /* @__PURE__ */ TaggedError("Log.InvalidWindow")<{ window: number }> {}

export function batch<Input, O, E>(
  format: (entry: Input) => O, options: BatchOptions<O, E>,
): Result<BatchedSink<Input, E>, InvalidWindow> {
  const window = options.window ?? 1000;
  if (!Number.isInteger(window) || window < 0 || window > 2147483647)
    return Result.error(new InvalidWindow({ window })) as Result<never, InvalidWindow>;
  let pending: O[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let chain: Promise<Result<void, E>> = Promise.resolve(Result.ok(undefined));

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!pending.length) return chain;
    const batch = pending;
    pending = [];
    chain = chain.then(async previous => {
      if (!previous.ok) return previous;
      const result = await guardAsync("Sink.batched flush", () => options.flush(batch));
      return result ?? Result.ok(undefined);
    });
    return chain;
  }

  const destination = (entry: Input) => guard("Sink.batched", () => {
    if (closed) throw new Error("Cannot write to a closed logger");
    pending.push(format(entry));
    if (timer === undefined) {
      // Keep the original rejected promise available to flush/close without an unhandled rejection.
      timer = setTimeout(() => { void flush().catch(() => {}); }, window);
    }
  });
  return Result.ok(Object.assign(destination, {
    flush,
    close() { closed = true; return flush(); },
  }));
}

/** The sink returned by `batch`. */
export interface BatchedSink<Input, E> {
  (entry: Input): void;
  /** Deliver pending entries now. Resolves to the first delivery failure, if any. */
  flush(): Promise<Result<void, E>>;
  /** Stop accepting entries, drain pending ones and resolve to the first delivery failure, if any. */
  close(): Promise<Result<void, E>>;
}
