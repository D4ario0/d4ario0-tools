import type { Severity } from "./level.ts";
import type { OutputConsole } from "../../Logging/Sink.ts";

const methods = { trace: "trace", debug: "debug", info: "info", warn: "warn", error: "error", fatal: "error" } as const;

export function writeConsole(target: OutputConsole, level: Severity, ...args: unknown[]) {
  const write = target[methods[level]] ?? target.log;
  write.call(target, ...args);
}
