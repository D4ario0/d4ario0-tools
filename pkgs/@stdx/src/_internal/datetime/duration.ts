import { pow10 } from "../../BigInt.ts";
import { Temporal } from "../../Temporal.ts";

const units = /* @__PURE__ */ (() => {
  const units = new Map<string, bigint>();
  for (const [short, name, nanos] of [
    ["w", "week", 604_800_000_000_000n],
    ["d", "day", 86_400_000_000_000n],
    ["h", "hour", 3_600_000_000_000n],
    ["m", "minute", 60_000_000_000n],
    ["s", "second", 1_000_000_000n],
    ["ms", "millisecond", 1_000_000n],
    ["us", "microsecond", 1_000n],
    ["ns", "nanosecond", 1n],
  ] as const) {
    units.set(short, nanos).set(name, nanos).set(name + "s", nanos);
  }
  units.set("µs", 1_000n);
  return units;
})();

export function parseDurationText(input: string): Temporal.Duration {
  const text = input.trim();
  if (/^[+-]?P/i.test(text)) return Temporal.Duration.from(text);

  const token = /(\d+)(?:\.(\d+))?\s*([a-zµ]+)\s*/iy;
  token.lastIndex = /^[+-]/.test(text) ? 1 : 0;
  let total = 0n;
  do {
    const match = token.exec(text);
    if (!match) throw new SyntaxError("Expected a quantity and duration unit");
    const unit = units.get(match[3]!.toLowerCase());
    if (!unit) throw new SyntaxError("Unknown duration unit");
    const fraction = match[2] ?? "";
    const scaled = BigInt(match[1]! + fraction) * unit;
    const divisor = pow10(fraction.length);
    if (scaled % divisor !== 0n) throw new RangeError("Fractional nanoseconds are unsupported");
    total += scaled / divisor;
  } while (token.lastIndex < text.length);

  if (text.startsWith("-")) total = -total;
  return Temporal.Duration.from({
    seconds: Number(total / 1_000_000_000n),
    nanoseconds: Number(total % 1_000_000_000n),
  }).round({ largestUnit: "hour" });
}
