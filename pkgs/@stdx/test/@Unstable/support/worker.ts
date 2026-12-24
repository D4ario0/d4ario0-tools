// Worker entry for miniflare tests. Bundled with esbuild, since workerd runs JavaScript only.
import { FileSystem, Logging, Logger, Redactable, Redacted, Temporal, Utf8 } from "@d4ario0/stdx";
export { RateLimitDurableObject, SemaphoreDurableObject } from "@d4ario0/stdx/unstable/cloudflare";

class Account implements Redactable.Redactable {
  id = "u1";
  password = "hunter2";
  [Redactable.symbol]() { return { id: this.id }; }
}

/** Runs the public logging API inside workerd and reports what each step produced. */
async function logging() {
  const lines: string[] = [];
  const originals = { info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  for (const method of ["info", "warn", "error", "debug"] as const) console[method] = (line: unknown) => { lines.push(String(line)); };
  try {
    const sink = Logging.Sink.memory();
    const log = Logger.make({ level: "debug", sink, redact: ["password", /token$/i] });
    log.debug("Saved {rows} rows", { rows: 4, password: "p1", nested: { accessToken: "t1" }, account: new Account() });

    const named = Logger.get("billing");
    named.error("before configure");
    const silentBeforeConfigure = lines.length === 0;
    Logger.info("Default {n}", { n: 1 });
    Logger.configure({ format: "json", level: "warn" });
    named.child("invoices").warn("Slow {ms}", { ms: 3, error: new Error("disk full") });
    Logger.info("below Warn");
    Logger.reset();

    const fs = FileSystem.memory();
    const file = Logging.Sink.file(fs, "/app.jsonl", { window: 0 }).getOrThrow();
    Logger.make({ sink: file }).info("ready", { key: Redacted.make("sk-1", { label: "api" }) });
    const closed = await file.close();
    const written = Utf8.decode((await fs.readFile("/app.jsonl")).getOrThrow()).getOrThrow();

    const record = sink.records[0]!;
    return {
      hasWindow: typeof (globalThis as { window?: unknown }).window !== "undefined",
      message: record.message,
      fields: record.fields,
      silentBeforeConfigure,
      lines,
      fileClosed: closed.ok,
      written: written.trim(),
    };
  } finally {
    Object.assign(console, originals);
    Logger.reset();
  }
}

/** Logs through the real console, so a tail consumer sees what Workers Logs would receive. */
function consoleOutput() {
  const error = new Error("disk full");
  Logger.configure({ format: "json" });
  Logger.warn("as json", { ms: 3 });
  Logger.configure({ sink: Logging.Sink.console({ formatter: Logging.Formatter.structured }) });
  Logger.warn("as object", { ms: 3, error });
  Logger.error("failed", { error });
  Logger.reset();
  return new Response("ok");
}

/** Reports which Temporal std picked, so tests can tell native from the polyfill fallback. */
export default {
  fetch: async (request: Request) => new URL(request.url).pathname === "/console" ? consoleOutput()
    : new URL(request.url).pathname === "/logging" ? Response.json(await logging()) : Response.json({
    native: typeof (globalThis as { Temporal?: unknown }).Temporal === "object",
    stdUsesNative: Temporal === (globalThis as { Temporal?: unknown }).Temporal,
    now: Temporal.Now.instant().toString(),
  }),
};
