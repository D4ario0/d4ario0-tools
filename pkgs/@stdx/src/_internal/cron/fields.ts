import { Result } from "../../Result.ts";

const months = /* @__PURE__ */ "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const weekdays = /* @__PURE__ */ "sun mon tue wed thu fri sat".split(" ");
const bounds = [
  [0, 59],
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
] as const;

export const field = /* @__PURE__ */ Result.fn(function* field(text: string, index: number) {
  const range = bounds[index];
  if (!range) return yield* Result.error("Invalid cron field index");
  const [min, max] = range;
  const aliases = index === 4 ? months : index === 5 ? weekdays : [];
  function read(token: string) {
    const alias = aliases.indexOf(token.toLowerCase());
    const n = alias >= 0 ? alias + min : /^\d+$/.test(token) ? Number(token) : NaN;
    return n >= min && n <= max ? n : undefined;
  }
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const match = /^(\*|[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)?)(?:\/(\d+))?$/.exec(part);
    if (!match) return yield* Result.error("Invalid cron field: " + text);
    const [a, b] = match[1]!.split("-");
    const start = a === "*" ? min : read(a!);
    const end = b ? read(b) : a === "*" || match[2] ? max : start;
    if (start === undefined || end === undefined)
      return yield* Result.error("Invalid cron value: " + part);
    const step = Number(match[2] ?? 1);
    if (end < start || step < 1 || step > max - min + 1)
      return yield* Result.error("Invalid cron range or step: " + part);
    for (let i = start; i <= end; i += step) values.add(index === 5 && i === 7 ? 0 : i);
  }
  return Object.freeze([...values].sort((a, b) => a - b));
});

export function formatField(values: readonly number[], index: number) {
  const [min, max] = bounds[index]!;
  return values.length === (index === 5 ? 7 : max - min + 1) ? "*" : values.join(",");
}
