import { assertOk, assertError, unwrapError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import * as Queue from "@d4ario0/stdx/queue";
import { Result } from "@d4ario0/stdx/result";
import * as direct from "@d4ario0/stdx/queue";

test("bounded queues resume producers in order and drain on end", async () => {
  const q = direct.bounded<number>(2).getOrThrow();
  const input = Queue.asEnqueue(q);
  const output = Queue.asDequeue(q);
  assert.ok(Queue.isQueue(q) && Queue.isEnqueue(input) && Queue.isDequeue(output));
  assert.equal(Queue.isQueue({}), false);
  const pending = Queue.offerAll(input, [1, 2, 3, 4]);
  const last = Queue.offer(input, 5);
  assert.ok(Queue.isFull(output));
  assert.equal(Queue.offerUnsafe(input, 6), false);
  assert.equal((await Queue.peek(output)).getOrThrow(), 1);
  assert.equal(Queue.size(output), 2);
  assert.ok(Queue.end(input));
  assert.equal(Queue.end(input), false);
  assert.equal(await Queue.offer(input, 7), false);
  assert.deepEqual((await Queue.takeN(output, 4)).getOrThrow(), [1, 2]);
  assert.deepEqual(await pending, []);
  assert.deepEqual(Queue.clear(output).getOrThrow(), [3, 4]);
  assert.ok(await last);
  assert.deepEqual((await Queue.collect(output)).getOrThrow(), [5]);
  assertOk(await Queue.await(output));
  assertError(await Queue.take(output));
  assert.deepEqual(Queue.clear(output).getOrThrow(), []);
});

test("overflow strategies and immediate reads", async () => {
  const q = Queue.dropping<number>(2).getOrThrow();
  assert.deepEqual(await Queue.offerAll(q, [1, 2, 3]), [3]);
  assert.equal(await Queue.offer(q, 4), false);
  assert.equal(Queue.poll(q), 1);
  assert.equal(Queue.takeUnsafe(q)?.getOrThrow(), 2);
  assert.equal(Queue.takeUnsafe(q), undefined);
  const sliding = Queue.sliding<number>(2).getOrThrow();
  assert.deepEqual(Queue.offerAllUnsafe(sliding, [1, 2, 3]), []);
  assert.deepEqual((await Queue.takeAll(sliding)).getOrThrow(), [2, 3]);
  assert.equal(unwrapError(Queue.bounded(-1))._tag, "Queue.InvalidCapacity");
  assert.equal(unwrapError(Queue.dropping(1.5))._tag, "Queue.InvalidCapacity");
  assert.equal(unwrapError(Queue.sliding(Number.NaN))._tag, "Queue.InvalidCapacity");
  assert.equal(unwrapError(Queue.make({ capacity: -1, strategy: "sliding" }))._tag, "Queue.InvalidCapacity");
  assert.ok(Queue.bounded(Infinity).ok);
  assert.equal(unwrapError(await Queue.takeBetween(q, 2, 1))._tag, "Queue.InvalidBatch");
  assert.equal(unwrapError(await Queue.takeN(q, 1.5))._tag, "Queue.InvalidBatch");
  assert.equal(unwrapError(await Queue.takeBetween(q, -1, 1))._tag, "Queue.InvalidBatch");
});

test("rendezvous works in either order and preserves undefined", async () => {
  const q = Queue.bounded<number | undefined>(0).getOrThrow();
  const first = Queue.take(q);
  assert.ok(Queue.offerUnsafe(q, undefined));
  assert.equal((await first).getOrThrow(), undefined);
  const send = Queue.offer(q, 42);
  assert.equal((await Queue.peek(q)).getOrThrow(), 42);
  assert.equal(Queue.poll(q), 42);
  assert.ok(await send);
});

test("a failure releases short batches before delivering the original error", async () => {
  const q = Queue.unbounded<number, string>();
  const batch = Queue.takeBetween(q, 2, 3);
  await Queue.offer(q, 1);
  await Queue.into(Result.error("offline"), q);
  assert.deepEqual((await batch).getOrThrow(), [1]);
  for (const result of [await Queue.await(q), await Queue.collect(q), Queue.clear(q)]) {
    assertError(result);
    assert.equal(result.error, "offline");
  }
});

test("shutdown discards buffers, returns unsent items and releases readers", async () => {
  const q = Queue.bounded<number>(1).getOrThrow();
  const pending = Queue.offerAll(q, [1, 2, 3]);
  assert.ok(Queue.shutdown(q));
  assert.deepEqual(await pending, [2, 3]);
  assert.equal(Queue.shutdown(q), false);
  assert.equal(Queue.size(q), 0);
  const empty = Queue.unbounded<number>();
  const read = Queue.take(empty);
  Queue.shutdown(empty);
  const result = await read;
  assert.ok(unwrapError(result) instanceof Queue.Interrupted);
});

test("queue completion settles once for early and late waiters", async () => {
  const q = Queue.unbounded<number, string>();
  const early = Queue.await(q);
  const reader = Queue.take(q);
  Queue.fail(q, "offline");
  const read = await reader;
  assertError(read);
  assert.equal(read.error, "offline");
  const completion = await early;
  assertError(completion);
  assert.equal(completion.error, "offline");
  assert.equal(Queue.shutdown(q), false);
  assert.equal(await Queue.await(q), completion);
});
