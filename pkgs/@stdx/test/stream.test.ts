import { assertError, unwrapError } from "@d4ario0/stdx/Testing";
import { test, describe } from "vite-plus/test";
import assert from "node:assert/strict";
import { Result, Iter, AsyncIter, TextStream, Panic, isPanic } from "@d4ario0/stdx";
import * as direct from "@d4ario0/stdx/Stream";
import * as sync from "@d4ario0/stdx/Stream/Iter";
import * as asyncIter from "@d4ario0/stdx/Stream/AsyncIter";
import * as text from "@d4ario0/stdx/Stream/TextStream";

test("stream helpers share implementations across public exports", () => {
  assert.equal(Iter.collectResult, sync.collectResult);
  assert.equal(direct.Iter.collectResult, sync.collectResult);
  assert.equal(direct.AsyncIter.merge, asyncIter.merge);
  assert.equal(TextStream.decode, text.decode);
});

// An async source that records pulls and whether it was closed.
const tracked = (n: number) => {
  const state = { pulled: 0, closed: false };
  async function* gen() {
    try {
      for (let i = 0; i < n; i++) {
        state.pulled++;
        yield i;
      }
    } finally {
      state.closed = true;
    }
  }
  return { state, gen: gen() };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bytes = (s: string) => new TextEncoder().encode(s);

describe("Iter", () => {
  test("collectResult: ok, and first Err stops pulling", () => {
    assert.deepEqual(Iter.collectResult(Iter.ok([1, 2, 3])).getOrThrow(), [1, 2, 3]);
    let pulled = 0;
    function* src() {
      for (const r of [Result.ok(1), Result.error("boom"), Result.ok(3)]) {
        pulled++;
        yield r;
      }
    }
    const r = Iter.collectResult(src());
    assertError(r, "boom");
    assert.equal(pulled, 2);
  });

  test("mapOk / andThen / mapError end the stream after the first Err", () => {
    const out = [...Iter.andThen(Iter.ok([1, 2, 3, 4]), (n) => (n === 3 ? Result.error("three") : Result.ok(n * 2)))];
    assert.deepEqual(out.map((r) => (r.ok ? r.value : r.error)), [2, 4, "three"]);
    const mapped = Iter.collectResult(Iter.mapOk(Iter.ok([1, 2]), (n) => n + 1)).getOrThrow();
    assert.deepEqual(mapped, [2, 3]);
    const e = Iter.collectResult(Iter.mapError([Result.error("x") as Result<number, string>], (s) => s.length));
    assertError(e, 1);
  });

  test("throwing callbacks in tap and mapError are Panics", () => {
    const boom = () => { throw new Error("x"); };
    assert.throws(() => [...Iter.tap(Iter.ok([1]), boom)], (e) => isPanic(e));
    assert.throws(() => [...Iter.mapError([Result.error("e")] as Result<number, string>[], boom)], (e) => isPanic(e));
    assert.throws(() => [...Iter.mapOk(Iter.ok([1]), boom)], (e) => isPanic(e));
  });

  test("partitionResult drains past errors, in order", () => {
    const rs = [Result.ok(1), Result.error("a"), Result.ok(2), Result.error("b")] as Result<number, string>[];
    assert.deepEqual(Iter.partitionResult(rs), [[1, 2], ["a", "b"]]);
  });

  test("tap sees only Ok; chunk groups and drops partials on Err", () => {
    const seen: number[] = [];
    Iter.collectResult(Iter.tap(Iter.ok([1, 2]), (n) => seen.push(n)));
    assert.deepEqual(seen, [1, 2]);
    assert.deepEqual(Iter.collectResult(Iter.chunk(Iter.ok([1, 2, 3, 4, 5]), 2).getOrThrow()).getOrThrow(), [[1, 2], [3, 4], [5]]);
    const failing = [Result.ok(1), Result.ok(2), Result.ok(3), Result.error("x")] as Result<number, string>[];
    const r = [...Iter.chunk(failing, 2).getOrThrow()];
    assert.equal(r.length, 2);
    assert.deepEqual(r[0]!.getOrThrow(), [1, 2]);
    assertError(r[1]!);
    assertError(Iter.chunk([], 0));
  });
});

describe("AsyncIter", () => {
  test("map, filter, flatMap, scan, chunk, drop, concat, reduce", async () => {
    const A = AsyncIter;
    assert.deepEqual(await A.collect(A.map([1, 2, 3], async (n, i) => n * 10 + i)), [10, 21, 32]);
    assert.deepEqual(await A.collect(A.filter([1, 2, 3, 4], (n) => n % 2 === 0)), [2, 4]);
    assert.deepEqual(await A.collect(A.flatMap([1, 2], (n) => [n, n])), [1, 1, 2, 2]);
    assert.deepEqual(await A.collect(A.scan([1, 2, 3], 0, (a, n) => a + n)), [1, 3, 6]);
    assert.deepEqual(await A.collect(A.chunk([1, 2, 3, 4, 5], 2).getOrThrow()), [[1, 2], [3, 4], [5]]);
    assert.deepEqual(await A.collect(A.drop([1, 2, 3], 2)), [3]);
    assert.deepEqual(await A.collect(A.concat([1], A.map([2], (n) => n))), [1, 2]);
    assert.equal(await A.reduce([1, 2, 3], 10, (a, n) => a + n), 16);
    assertError(A.chunk([1], 0));
  });

  test("take never over-pulls and closes the source", async () => {
    const { state, gen } = tracked(100);
    assert.deepEqual(await AsyncIter.collect(AsyncIter.take(gen, 3)), [0, 1, 2]);
    assert.equal(state.pulled, 3);
    assert.equal(state.closed, true);
  });

  test("take(0) does not touch the source", async () => {
    const { state, gen } = tracked(10);
    assert.deepEqual(await AsyncIter.collect(AsyncIter.take(gen, 0)), []);
    assert.equal(state.pulled, 0);
    await gen.return(undefined);
  });

  test("breaking out of a pipeline closes every upstream source", async () => {
    const { state, gen } = tracked(100);
    const pipeline = AsyncIter.chunk(AsyncIter.map(AsyncIter.filter(gen, () => true), (n) => n), 2).getOrThrow();
    for await (const c of pipeline) {
      assert.deepEqual(c, [0, 1]);
      break;
    }
    assert.equal(state.closed, true);
    assert.ok(state.pulled <= 3);
  });

  test("a throwing callback is a Panic (cause kept) and closes the source", async () => {
    const { state, gen } = tracked(100);
    const boom = new Error("x");
    await assert.rejects(AsyncIter.collect(AsyncIter.map(gen, () => { throw boom; })), (e: unknown) => {
      assert.ok(isPanic(e));
      assert.equal((e as Error).cause, boom);
      return true;
    });
    assert.equal(state.closed, true);
  });

  test("every async callback is guarded; rejections too", async () => {
    const A = AsyncIter;
    const boom = () => { throw new Error("x"); };
    const rej = async () => { throw new Error("x"); };
    const isP = (e: unknown) => isPanic(e);
    await assert.rejects(A.collect(A.filter([1], boom)), isP);
    await assert.rejects(A.collect(A.tap([1], rej)), isP);
    await assert.rejects(A.collect(A.flatMap([1], boom)), isP);
    await assert.rejects(A.collect(A.scan([1], 0, boom)), isP);
    await assert.rejects(A.reduce([1], 0, rej), isP);
    await assert.rejects(A.collect(A.map([1], rej)), isP);
    await assert.rejects(A.collectResult(A.mapOk(A.ok([1]), rej)), isP);
    await assert.rejects(A.collectResult(A.andThen(A.ok([1]), rej)), isP);
    await assert.rejects(A.collectResult(A.mapError([Result.error("e")] as Result<number, string>[], boom)), isP);
  });

  test("a Panic already in flight is not wrapped again", async () => {
    const inner = new Panic("inner", undefined);
    await assert.rejects(AsyncIter.collect(AsyncIter.map([1], () => { throw inner; })), (e: unknown) => e === inner);
  });

  test("a throwing source is not a callback: it propagates as is", async () => {
    async function* src() { yield 1; throw new Error("source"); }
    await assert.rejects(AsyncIter.collect(AsyncIter.map(src(), (n) => n)), /source/);
  });

  test("merge interleaves by arrival, bounded, and closes the rest on early exit", async () => {
    async function* slow(label: string, ms: number, n: number) {
      for (let i = 0; i < n; i++) {
        await sleep(ms);
        yield `${label}${i}`;
      }
    }
    const out = await AsyncIter.collect(AsyncIter.merge(slow("a", 5, 3), slow("b", 12, 2)));
    assert.deepEqual(out.slice().sort(), ["a0", "a1", "a2", "b0", "b1"]);
    assert.equal(out[0], "a0");

    const t1 = tracked(1000);
    const t2 = tracked(1000);
    const first = await AsyncIter.collect(AsyncIter.take(AsyncIter.merge(t1.gen, t2.gen), 4));
    assert.equal(first.length, 4);
    assert.ok(t1.state.closed && t2.state.closed);
    assert.ok(t1.state.pulled + t2.state.pulled <= 4 + 2); // at most one read in flight per source
  });

  test("merge: a failing source rejects and closes the others", async () => {
    async function* bad() {
      await sleep(5);
      throw new Error("bad");
      yield 0;
    }
    const t = tracked(1000);
    await assert.rejects(AsyncIter.collect(AsyncIter.merge(bad(), t.gen)), /bad/);
    assert.equal(t.state.closed, true);
  });

  test("partitionResult drains an async stream past errors", async () => {
    const rs = [Result.ok(1), Result.error("a"), Result.ok(2)] as Result<number, string>[];
    assert.deepEqual(await AsyncIter.partitionResult(AsyncIter.map(rs, (r) => r)), [[1, 2], ["a"]]);
  });

  test("Result-aware: collectResult, mapOk, andThen end at first Err", async () => {
    const A = AsyncIter;
    assert.deepEqual((await A.collectResult(A.ok([1, 2]))).getOrThrow(), [1, 2]);
    const r = await A.collectResult(A.andThen(A.ok([1, 2, 3]), async (n) => (n === 2 ? Result.error("two") : Result.ok(n))));
    assertError(r, "two");
    assert.deepEqual((await A.collectResult(A.mapOk(A.ok([1, 2]), async (n) => n * 2))).getOrThrow(), [2, 4]);
  });
});

describe("TextStream", () => {
  test("decode handles multi-byte characters split across chunks", async () => {
    const all = bytes("añ😀b");
    const parts: Uint8Array[] = [];
    for (let i = 0; i < all.length; i++) parts.push(all.slice(i, i + 1)); // one byte at a time
    const r = await AsyncIter.collectResult(TextStream.decode(parts));
    assert.equal(r.getOrThrow().join(""), "añ😀b");
  });

  test("decode: invalid and truncated UTF-8 are errors, not replacement characters", async () => {
    const bad = await AsyncIter.collectResult(TextStream.decode([new Uint8Array([0x61, 0xff])]));
    assert.equal(unwrapError(bad)._tag, "TextStream.DecodeError");
    const cut = await AsyncIter.collectResult(TextStream.decode([bytes("😀").slice(0, 2)]));
    assertError(cut);
  });

  test("lines: all terminators, across chunk boundaries, no phantom last line", async () => {
    const run = async (chunks: string[]) =>
      (await AsyncIter.collectResult(TextStream.lines(AsyncIter.ok(chunks)))).getOrThrow();
    assert.deepEqual(await run(["a\nb\r\nc\rd"]), ["a", "b", "c", "d"]);
    assert.deepEqual(await run(["a\r", "\nb"]), ["a", "b"]); // \r\n split across chunks
    assert.deepEqual(await run(["a\r", "b"]), ["a", "b"]); // lone \r at a boundary
    assert.deepEqual(await run(["a\n\nb\n"]), ["a", "", "b"]);
    assert.deepEqual(await run(["a\r"]), ["a"]);
    assert.deepEqual(await run(["\r"]), [""]);
    assert.deepEqual(await run([]), []);
    assert.deepEqual(await run(["ab", "c\nd", "ef\n"]), ["abc", "def"]);
  });

  test("pipeline: bytes → decode → lines, error ends the stream", async () => {
    const chunks = [bytes("one\ntw"), bytes("o\nthree"), new Uint8Array([0xff])];
    const out = await AsyncIter.collect(TextStream.lines(TextStream.decode(chunks)));
    assert.deepEqual(out.slice(0, -1).map((r) => r.getOrThrow()), ["one", "two"]);
    assertError(out[out.length - 1]!);
  });

  test("works with a real ReadableStream (and cancels it on early exit)", async () => {
    let cancelled = false;
    const rs = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(bytes("line\n"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const first = await AsyncIter.collect(AsyncIter.take(TextStream.lines(TextStream.decode(rs)), 2));
    assert.deepEqual(first.map((r) => r.getOrThrow()), ["line", "line"]);
    assert.equal(cancelled, true);
  });
});

test("Iter.filterMap reads only through the next success and closes on early return", () => {
  const seen: number[] = [];
  let closed = false;
  function* source() {
    try { yield* ["a", "b", "c"]; }
    finally { closed = true; }
  }
  const items = Iter.filterMap(source(), (value, index) => {
    seen.push(index);
    return index === 0 ? Result.error(value) : Result.ok(value);
  });
  assert.deepEqual(seen, []);
  assert.equal(items.next().value, "b");
  items.return();
  assert.deepEqual(seen, [0, 1]);
  assert.ok(closed);
  assert.throws(() => [...Iter.filterMap([1], () => { throw Error(); })], isPanic);
});

test("AsyncIter.filterMap accepts sync and async callbacks and preserves backpressure", async () => {
  const { state, gen } = tracked(5);
  const items = AsyncIter.filterMap(gen, async (n, index) =>
    n % 2 ? Result.error(n) : Result.ok(index));
  assert.equal(state.pulled, 0);
  assert.deepEqual(await AsyncIter.collect(AsyncIter.take(items, 2)), [0, 2]);
  assert.deepEqual(state, { pulled: 3, closed: true });
  assert.deepEqual(await AsyncIter.collect(AsyncIter.filterMap([1], () => Result.ok(undefined))), [undefined]);
  const failed = tracked(2);
  await assert.rejects(AsyncIter.filterMap(failed.gen, async () => { throw Error(); }).next(), isPanic);
  assert.ok(failed.state.closed);
});

test("plain stream helpers pull lazily and close both inputs", async () => {
  let closed = 0;
  function* source() {
    try { yield 1; yield 1; yield 2; } finally { closed++; }
  }
  const pairs = Iter.zipWith(source(), source(), (a, b) => a + b);
  assert.equal(pairs.next().value, 2);
  pairs.return(undefined);
  assert.equal(closed, 2);
  assert.deepEqual([...Iter.chunkValues(Iter.uniqueBy(source(), x => x), 2).getOrThrow()], [[1, 2]]);
  const unique = AsyncIter.uniqueBy(source(), async x => x);
  assert.deepEqual(await AsyncIter.collect(AsyncIter.zipWith(unique, "ab", async (x, y) => x + y)), ["1a", "2b"]);
  await assert.rejects(AsyncIter.zipWith(source(), source(), async () => { throw Error("callback"); }).next(), isPanic);
  assert.equal(closed, 6);
});


test("invalid chunk sizes do not pull from any source", () => {
  function* source(): Generator<Result<number, never>> { assert.fail(); }
  for (const size of [-1, 0, 1.5, Infinity, 2 ** 53]) {
    assert.ok(Iter.chunk(source(), size).errorOrNull() instanceof Iter.InvalidChunkSize);
    assertError(Iter.chunkValues(source(), size));
    assertError(AsyncIter.chunkValues(source(), size));
  }
});
