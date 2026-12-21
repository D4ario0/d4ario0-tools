import { afterAll, describe, it } from "vite-plus/test";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import type { DurableObjectNamespace } from "@cloudflare/workers-types";
import { RateLimiter } from "@d4ario0/stdx/Unstable";
import { RateLimitAdapterDurableObject } from "@d4ario0/stdx/Unstable/Runtime/Cloudflare";
import { bundleWorker } from "./support/bundle-worker.ts";
import { compatibilityDate, legacyCompatibilityDate } from "./support/compat.ts";

const started: Miniflare[] = [];
afterAll(async () => { await Promise.all(started.map(mf => mf.dispose())); });

async function worker(date: string) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: await bundleWorker(),
    compatibilityDate: date,
    durableObjects: { RATE_LIMITS: { className: "RateLimitDurableObject", useSQLite: true } },
  }));
  started.push(mf);
  await mf.ready;
  return mf;
}

describe("std Temporal inside Workers", () => {
  it(`uses native Temporal from compatibility date ${compatibilityDate}`, async () => {
    const mf = await worker(compatibilityDate);
    const report = await (await mf.dispatchFetch("http://worker/")).json() as { native: boolean; stdUsesNative: boolean };
    assert.deepEqual({ native: report.native, stdUsesNative: report.stdUsesNative }, { native: true, stdUsesNative: true });
  });

  it(`falls back to the polyfill on ${legacyCompatibilityDate}, and Durable Objects still keep time`, async () => {
    const mf = await worker(legacyCompatibilityDate);
    const report = await (await mf.dispatchFetch("http://worker/")).json() as { native: boolean; stdUsesNative: boolean; now: string };
    assert.equal(report.native, false);
    assert.equal(report.stdUsesNative, false);
    assert.match(report.now, /^\d{4}-\d{2}-\d{2}T/);

    const namespace = (await mf.getDurableObjectNamespace("RATE_LIMITS")) as unknown as DurableObjectNamespace;
    const limiter = RateLimiter.make("Legacy", RateLimitAdapterDurableObject(namespace, { limit: 1, windowSeconds: 10 }));
    assert.equal((await limiter.allow("k")).getOrThrow(), true);
    assert.equal((await limiter.allow("k")).getOrThrow(), false);
  });
});
