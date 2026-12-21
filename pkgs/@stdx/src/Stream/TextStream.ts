/**
 * Turn byte streams into lines. `decode` converts UTF-8 chunks into text and `lines` splits text into
 * lines, both correctly across chunk boundaries, even in the middle of a multi-byte character or a line. The
 * source can be an array, an async iterable or a `ReadableStream` such as `response.body`. Invalid UTF-8 is a
 * `TextStream.DecodeError`, not a replacement character.
 *
 * Both functions yield `Result`s, and a stream ends after its first `Err`. Combine them with `AsyncIter` to map,
 * batch or collect lines.
 *
 * @example
 * ```ts
 * import { AsyncIter, TextStream, Utf8 } from "@d4ario0/stdx";
 *
 * const chunks = [Utf8.encode("one\nt"), Utf8.encode("wo")];
 * const lines = TextStream.lines(TextStream.decode(chunks));
 * await AsyncIter.collectResult(lines); // Ok(["one", "two"])
 * ```
 *
 * @module
 */

import { Result } from "../Result.ts";
import { TaggedError } from "../Data/TaggedErrors.ts";
import type { Source } from "./AsyncIter.ts";

/**
 * A chunk was not valid UTF-8, or the input ended in the middle of a character.
 *
 * @category errors
 */
export class DecodeError extends /* @__PURE__ */ TaggedError("TextStream.DecodeError")<{
  cause: unknown;
  message: string;
}> {}

/**
 * Decode UTF-8 chunks to strings. Multi-byte characters split across chunks are handled, and
 * invalid or truncated UTF-8 is a {@link DecodeError} (never silently replaced). A leading BOM is
 * dropped. The stream ends after the first `Err`.
 *
 * @param chunks - Byte chunks of any size (a `ReadableStream<Uint8Array>`, a file stream, an array).
 * @example
 * ```ts
 * const bytes = Utf8.encode("héllo");
 * const parts = [bytes.slice(0, 2), bytes.slice(2)]; // cuts "é" in half
 * (await AsyncIter.collectResult(TextStream.decode(parts))).getOrThrow().join("");
 * ```
 * @category decoding
 */
export async function* decode(
  chunks: Source<Uint8Array>,
): AsyncGenerator<Result<string, DecodeError>, void, undefined> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const fail = (cause: unknown) =>
    Result.error(new DecodeError({ cause, message: "Invalid UTF-8" }));
  for await (const chunk of chunks) {
    let text: string;
    try {
      text = decoder.decode(chunk, { stream: true });
    } catch (cause) {
      return yield fail(cause);
    }
    if (text) yield Result.ok(text);
  }
  try {
    const rest = decoder.decode();
    if (rest) yield Result.ok(rest);
  } catch (cause) {
    yield fail(cause);
  }
}

/**
 * Split text into lines on `\n`, `\r\n` or `\r`, across chunk boundaries (a `\r` at the end of a
 * chunk waits for the next one to see whether a `\n` follows). The last line is emitted without a
 * terminator; input ending in a terminator does not produce an extra empty line. On `Err`, the
 * partial line is dropped and the `Err` is yielded.
 *
 * @param v - A fallible stream of text chunks, typically from {@link decode}. For plain strings,
 *   lift them first with `AsyncIter.ok`.
 * @example
 * ```ts
 * const out = await AsyncIter.collectResult(TextStream.lines(AsyncIter.ok(["a\nb", "c\n"])));
 * out.getOrThrow(); // ["a", "bc"]
 * ```
 * @category splitting
 */
export async function* lines<E>(
  v: Source<Result<string, E>>,
): AsyncGenerator<Result<string, E>, void, undefined> {
  let buf = "";
  for await (const r of v) {
    if (!r.ok) return yield r;
    buf += r.getOrThrow();
    const re = /\r\n|\n|\r/g;
    let start = 0;
    for (let m = re.exec(buf); m; m = re.exec(buf)) {
      if (m[0] === "\r" && m.index + 1 === buf.length) break;
      yield Result.ok(buf.slice(start, m.index));
      start = m.index + m[0].length;
    }
    buf = buf.slice(start);
  }
  if (buf.endsWith("\r")) yield Result.ok(buf.slice(0, -1));
  else if (buf) yield Result.ok(buf);
}
