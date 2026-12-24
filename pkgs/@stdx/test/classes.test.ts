import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import * as Root from "@d4ario0/stdx";
import { Queue, Result, Semaphore, Temporal } from "@d4ario0/stdx";
import { LocalAlarm } from "@d4ario0/stdx/alarm";
import { BigDecimal } from "@d4ario0/stdx/big-decimal";
import * as CacheModule from "@d4ario0/stdx/cache";
import { Cache } from "@d4ario0/stdx/cache";
import { ManualClock } from "@d4ario0/stdx/clock";
import { Cron } from "@d4ario0/stdx/cron";
import * as DeferredModule from "@d4ario0/stdx/deferred";
import { Deferred } from "@d4ario0/stdx/deferred";
import { Graph } from "@d4ario0/stdx/graph";
import { PriorityQueue } from "@d4ario0/stdx/priority-queue";
import * as QueueModule from "@d4ario0/stdx/queue";
import { Rational } from "@d4ario0/stdx/rational";
import * as SemaphoreModule from "@d4ario0/stdx/semaphore";
import { Trie } from "@d4ario0/stdx/trie";

test("Cache methods and functions share state", async () => {
  const clock = new ManualClock();
  const cache = Cache.make<string, number>({ capacity: 2, ttl: 100, clock }).getOrThrow();
  cache.set("a", 1);
  assert.equal(CacheModule.get(cache, "a"), 1);
  CacheModule.set(cache, "b", 2);
  assert.equal(cache.get("b"), 2);
  assert.equal(cache.size, 2);
  assert.ok(cache.invalidate("a"));
  clock.advance(100);
  assert.equal(cache.get("b"), undefined);
  assert.equal((await cache.getOrLoad("c", () => Result.ok(3))).getOrThrow(), 3);
  assert.equal(cache.get("c"), 3);
  cache.clear();
  assert.equal(cache.size, 0);
});

test("Cache.make returns invalid options as an error", () => {
  const result = Cache.make({ capacity: -1 });
  assert.ok(result.error instanceof CacheModule.InvalidConfig);
  // @ts-expect-error The constructor is private: it cannot report invalid options.
  type _ = ConstructorParameters<typeof Cache>;
});

test("ManualClock members work detached", async () => {
  const { advance, monotonic, sleep } = new ManualClock();
  const waiting = sleep(10);
  assert.ok(advance(10).ok);
  assert.ok((await waiting).ok);
  assert.equal(monotonic(), 10);
  assert.equal(advance(-1).ok, false);
});

test("Deferred methods and functions share state", async () => {
  const deferred = new Deferred<number, "bad">();
  assert.ok(DeferredModule.isDeferred(deferred));
  assert.equal(deferred.isDone(), false);
  assert.ok(deferred.succeed(1));
  assert.equal(deferred.fail("bad"), false);
  assert.equal(DeferredModule.poll(deferred), deferred.poll());
  assert.equal((await deferred.await()).getOrThrow(), 1);
});

test("a class has one meaning at the root and at its subpath", () => {
  const classes = {
    BigDecimal, Cache, Cron, Deferred, Graph, PriorityQueue, Rational, Trie,
    Queue: QueueModule.Queue, Semaphore: SemaphoreModule.Semaphore,
  };
  for (const [name, value] of Object.entries(classes)) {
    assert.equal((Root as Record<string, unknown>)[name], value, name);
  }
});

test("Queue methods and functions share state", async () => {
  const queue = Queue.bounded<number, "bad">(2).getOrThrow();
  assert.ok(await queue.offer(1));
  assert.deepEqual(await queue.offerAll([2]), []);
  assert.equal(queue.offerUnsafe(3), false);
  assert.ok(queue.isFull());
  assert.equal(QueueModule.size(queue), 2);
  assert.equal((await queue.peek()).getOrThrow(), 1);
  assert.equal((await queue.take()).getOrThrow(), 1);
  const rest = queue.asDequeue().collect();
  queue.asEnqueue().end();
  assert.deepEqual((await rest).getOrThrow(), [2]);
  assert.ok((await queue.await()).ok);

  const failed = Queue.unbounded<number, "bad">();
  assert.ok(await Queue.into(Result.error("bad"), failed));
  assert.equal((await failed.take()).error, "bad");
  assert.ok(Queue.sliding(-1).error instanceof QueueModule.InvalidCapacity);
});

test("Semaphore and Cron report invalid input without throwing", async () => {
  const pool = Semaphore.make(1).getOrThrow();
  assert.equal((await pool.withPermits(1, () => 42)).getOrThrow(), 42);
  assert.ok(Semaphore.make(0).error instanceof SemaphoreModule.InvalidCapacity);

  const daily = Cron.parse("0 9 * * *").getOrThrow();
  const at = Temporal.Instant.from("2026-01-01T09:00:00Z");
  assert.ok(daily.match(at));
  assert.equal(daily.next(at).getOrThrow().toString(), "2026-01-02T09:00:00Z");
  assert.equal(daily.prev(at).getOrThrow().toString(), "2025-12-31T09:00:00Z");
  assert.equal(daily.sequence(at).next().value.getOrThrow().toString(), "2026-01-02T09:00:00Z");
  assert.equal(daily.format(), "0 9 * * *");
  assert.ok(daily.equals(Cron.make({ hours: [9], minutes: [0] }).getOrThrow()));
  assert.equal(Cron.parse("nope").ok, false);
});

test("LocalAlarm members work detached", async () => {
  const clock = new ManualClock();
  const fired: string[] = [];
  const { set, get } = new LocalAlarm(at => { fired.push(at.toString()); }, { clock });
  await set(Temporal.Instant.fromEpochMilliseconds(5));
  assert.equal((await get()).getOrThrow()?.epochMilliseconds, 5);
  clock.advance(5);
  await new Promise(resolve => setTimeout(resolve));
  assert.deepEqual(fired, ["1970-01-01T00:00:00.005Z"]);
});

test("static constructors build the same values as the module functions", () => {
  assert.deepEqual(Trie.from([["a", 1]]).toArray(), Trie.of(["a", 1]).toArray());
  assert.deepEqual(Trie.make(["a", 1]).toArray(), Trie.of(["a", 1]).toArray());
  assert.ok(Trie.empty().isEmpty());
  assert.deepEqual(Graph.from(["a"]).toArray(), Graph.of("a").toArray());
  assert.equal(Graph.empty(false).directed, false);
  assert.deepEqual(PriorityQueue.from([2, 1], (a, b) => a - b).toArray(), [1, 2]);
  assert.equal(BigDecimal.sum([BigDecimal.one, BigDecimal.fromInt(2n)]).toString(), "3");
  assert.ok(BigDecimal.zero.isZero());
  assert.equal(Rational.fromBigDecimal(BigDecimal.parse("0.5").getOrThrow()).toString(), "1/2");
});
