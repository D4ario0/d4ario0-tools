/** @internal Exact arithmetic on the shortest decimal spelling of finite numbers. */
import { divide, pow10, type Rounding } from "../../BigInt.ts";

/** The modes `Num` rounds to multiples with. */
export type RoundingMode = Extract<Rounding, "floor" | "ceil" | "halfCeil">;

function decimal(v: number) {
  const [mantissa = "", exponent = "0"] = String(v).split("e");
  const dot = mantissa.indexOf(".");
  const places = dot < 0 ? 0 : mantissa.length - dot - 1;
  return { coefficient: BigInt(mantissa.replace(".", "")), power: Number(exponent) - places };
}

/** Align two decimals to an integer grid, including exponential notation. */
function align(v: number, step: number) {
  const a = decimal(v);
  const b = decimal(step);
  const power = Math.min(a.power, b.power);
  return {
    x: a.coefficient * pow10(a.power - power),
    y: b.coefficient * pow10(b.power - power),
    power,
  };
}

export function residue(v: number, divisor: number, positive: boolean): number {
  const { x, y, power } = align(v, divisor);
  const r = x % y;
  if (r === 0n && !positive) return v < 0 || Object.is(v, -0) ? -0 : 0;
  return Number(`${positive && r < 0n ? r + y : r}e${power}`);
}

function snap(x: bigint, y: bigint, power: number, mode: RoundingMode): number {
  const q = divide(x, y, mode);
  return Number(`${q * y}e${power}`);
}

export function multiple(v: number, step: number, mode: RoundingMode): number {
  const { x, y, power } = align(v, step);
  return snap(x, y, power, mode);
}

export function rounded(v: number, decimals: number): number {
  const { coefficient, power } = decimal(v);
  if (power >= -decimals) return v;
  return snap(coefficient, pow10(-decimals - power), power, "halfCeil");
}
