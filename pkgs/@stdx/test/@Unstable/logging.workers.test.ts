import { afterAll, describe, it } from "vite-plus/test";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { bundleWorker } from "./support/bundle-worker.ts";
import { compatibilityDate, legacyCompatibilityDate } from "./support/compat.ts";

const started: Miniflare[] = [];
afterAll(async () => { await Promise.all(started.map(mf => mf.dispose())); });

interface Report {
  hasWindow: boolean;
  message: unknown;
  fields: Record<string, unknown>;
  silentBeforeConfigure: boolean;
  lines: string[];
  fileClosed: boolean;
  written: string;
}

async function report(date: string): Promise<Report> {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: await bundleWorker(),
    compatibilityDate: date,
    durableObjects: { RATE_LIMITS: { className: "RateLimitDurableObject", useSQLite: true } },
  }));
  started.push(mf);
  await mf.ready;
  return await (await mf.dispatchFetch("http://worker/logging")).json() as Report;
}

describe("std logging inside Workers", () => {
  for (const date of [compatibilityDate, legacyCompatibilityDate]) {
    it(`logs, configures, redacts and writes files on compatibility date ${date}`, async () => {
      const r = await report(date);
      assert.equal(r.hasWindow, false, "Workers have no window, so the console gets formatted strings");

      assert.equal(r.message, "Saved 4 rows");
      assert.deepEqual(r.fields, { rows: 4, password: "[Redacted]", nested: { accessToken: "[Redacted]" }, account: { id: "u1" } });

      assert.equal(r.silentBeforeConfigure, true);
      assert.equal(r.lines.length, 2, r.lines.join("\n"));
      assert.match(r.lines[0]!, /\[INFO\] Default 1 \{"n":1\}$/);
      const json = JSON.parse(r.lines[1]!);
      assert.equal(json.level, "WARN");
      assert.deepEqual(json.category, ["billing", "invoices"]);
      assert.equal(json.message, "Slow 3");
      assert.equal(json.error.message, "disk full");
      assert.match(json.error.stack, /disk full/);

      assert.equal(r.fileClosed, true);
      const line = JSON.parse(r.written);
      assert.equal(line.message, "ready");
      assert.equal(line.key, "REDACTED:api");
    });
  }
});

// A tail consumer receives the console arguments a Worker produced, the same data Workers Logs ingests.
// Workers Logs indexes the keys of a logged object; a string stays message text.
describe("std logging as seen by a tail consumer", () => {
  it("passes structured records to the console as objects", async () => {
    const events: { logs: { level: string; message: unknown[] }[] }[] = [];
    const mf = new Miniflare(convertV4MiniflareOptions({
      workers: [
        {
          name: "producer", modules: true, script: await bundleWorker(), compatibilityDate, tails: ["collector"],
          durableObjects: { RATE_LIMITS: { className: "RateLimitDurableObject", useSQLite: true } },
        },
        {
          name: "collector", modules: true, compatibilityDate,
          script: `export default { async tail(events) { await fetch("http://collector/", { method: "POST", body: JSON.stringify(events) }); } };`,
          outboundService: async (request: Request) => { events.push(...await request.json() as typeof events); return new Response(); },
        },
      ],
    }));
    started.push(mf);
    await (await mf.dispatchFetch("http://producer/console")).text();
    for (let i = 0; i < 50 && !events.length; i++) await new Promise(resolve => setTimeout(resolve, 100));

    const logs = events.flatMap(event => event.logs);
    assert.equal(logs.length, 3, JSON.stringify(logs));
    const [json, object, failed] = logs as [typeof logs[0], typeof logs[0], typeof logs[0]];
    assert.equal(json.level, "warn");
    assert.equal(typeof json.message[0], "string", "format: json logs a string, which Workers Logs keeps as message text");
    const record = object.message[0] as Record<string, any>;
    assert.equal(object.level, "warn");
    assert.equal(record.message, "as object");
    assert.equal(record.ms, 3);
    assert.equal(record.error.message, "disk full");
    assert.equal(failed.level, "error", "error and fatal reach console.error, which Workers Issues detects");
  });
});

describe("NodeLogContext inside Workers", () => {
  it("keeps each request's fields apart across awaits", async () => {
    const mf = new Miniflare(convertV4MiniflareOptions({
      modules: true, script: await bundleWorker("./node-worker.ts"), compatibilityDate,
    }));
    started.push(mf);
    const get = async (id: string, wait: number) => await (await mf.dispatchFetch(`http://worker/?id=${id}&wait=${wait}`)).json();
    const [slow, fast] = await Promise.all([get("r1", 50), get("r2", 0)]);
    assert.deepEqual(slow, [["start", "r1"], ["end", "r1"]]);
    assert.deepEqual(fast, [["start", "r2"], ["end", "r2"]]);
  });
});
