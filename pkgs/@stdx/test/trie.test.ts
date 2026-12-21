import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { isPanic, Result } from "@d4ario0/stdx";
import * as Trie from "@d4ario0/stdx/Trie";

test("persistent updates preserve shared prefixes and count distinct keys", () => {
  const original = Trie.make(["apple", 1], ["app", 2], ["apply", 3], ["app", 4]);
  const changed = Trie.modify(original, "app", n => n + 1);
  const removed = Trie.removeMany(changed, ["app", "apple", "missing"]);
  assert.equal(Trie.size(original), 3);
  assert.equal(Trie.get(original, "app"), 4);
  assert.equal(Trie.get(changed, "app"), 5);
  assert.deepEqual([...removed], [["apply", 3]]);
  assert.equal(Trie.get(removed, "app"), undefined);
  assert.equal(Trie.remove(removed, "app"), removed);
  assert.equal(Trie.modify(removed, "app", () => assert.fail()), removed);
  assert.ok(Trie.isEmpty(Trie.remove(removed, "apply")));
  const [pair] = original;
  pair![0] = "other";
  assert.ok(Trie.has(original, "app"));
});

test("prefix queries distinguish an exact key, its descendants and its ancestors", () => {
  const t = Trie.fromIterable(new Map([["bag", 3], ["bank", 1], ["ban", 0], ["banana", 2]]));
  assert.deepEqual([...Trie.keysWithPrefix(t, "ban")], ["ban", "banana", "bank"]);
  assert.deepEqual([...Trie.valuesWithPrefix(t, "ban")], [0, 2, 1]);
  assert.deepEqual(Trie.toEntriesWithPrefix(t, "banana"), [["banana", 2]]);
  assert.deepEqual([...Trie.entriesWithPrefix(t, "bang")], []);
  assert.deepEqual(Trie.longestPrefixOf(t, "banker"), ["bank", 1]);
  assert.deepEqual(Trie.longestPrefixOf(t, "bananas"), ["banana", 2]);
  assert.deepEqual(Trie.longestPrefixOf(t, "banal"), ["ban", 0]);
  assert.equal(Trie.longestPrefixOf(t, "ba"), undefined);
  assert.equal(Trie.has(t, "ba"), false);
});

test("empty keys and undefined values are distinguishable from absence", () => {
  const t = Trie.insertMany(Trie.empty<number | null | undefined>(), [["", 0], ["x", undefined], ["xy", null]]);
  assert.ok(Trie.has(t, "x"));
  assert.equal(Trie.get(t, "x"), undefined);
  assert.deepEqual(Trie.longestPrefixOf(t, "xyz"), ["xy", null]);
  assert.deepEqual(Trie.longestPrefixOf(t, "xz"), ["x", undefined]);
  assert.deepEqual(Trie.longestPrefixOf(t, "other"), ["", 0]);
  assert.deepEqual([...Trie.values(Trie.compact(t))], [0, null]);
  assert.deepEqual([...Trie.keys(Trie.remove(t, ""))], ["x", "xy"]);
});

test("ordered transformations, narrowing, Result filtering and callback defects", () => {
  const t = Trie.make(["c", 3], ["a", 1], ["b", "skip"]);
  const numbers: Trie.Trie<number> = Trie.filter(t, value => typeof value === "number");
  assert.equal(Trie.reduce(numbers, "", (acc, value, key) => acc + key + value), "a1c3");
  const seen: string[] = [];
  Trie.forEach(t, (_, key) => seen.push(key));
  assert.deepEqual(seen, ["a", "b", "c"]);
  assert.deepEqual(Trie.toEntries(Trie.map(t, (value, key) => key + value)),
    [["a", "a1"], ["b", "bskip"], ["c", "c3"]]);
  const doubled = Trie.filterMap(t, value => typeof value === "number" ? Result.ok(value * 2) : Result.error("skip"));
  assert.deepEqual([...Trie.entries(doubled)], [["a", 2], ["c", 6]]);
  assert.throws(() => Trie.map(t, () => { throw Error("defect"); }), isPanic);
});

test("mixed updates agree with a sorted Map", () => {
  let t = Trie.empty<number>();
  const reference = new Map<string, number>();
  const parts = ["", "a", "aa", "Ω", "😀", "😃", "z", "\u0000", "10", "2", "__proto__"];
  for (let i = 0; i < 400; i++) {
    const prefix = parts[i % parts.length];
    const key = prefix! + (parts[Math.floor(i / parts.length) % parts.length])!;
    if (i % 3 === 0) {
      reference.delete(key);
      t = Trie.remove(t, key);
    } else {
      reference.set(key, i);
      t = Trie.insert(t, key, i);
    }
    const sorted = [...reference.keys()].sort();
    assert.equal(Trie.size(t), reference.size);
    assert.deepEqual([...Trie.keysWithPrefix(t, prefix!)], sorted.filter(k => k.startsWith(prefix!)));
    assert.deepEqual(Trie.toEntries(t), sorted.map(k => [k, reference.get(k)]));
  }
});

test("deep keys are stack safe", () => {
  const key = "x".repeat(25000);
  const t = Trie.insert(Trie.empty(), key, 1);
  assert.deepEqual([...t], [[key, 1]]);
  assert.ok(Trie.isEmpty(Trie.remove(t, key)));
});
