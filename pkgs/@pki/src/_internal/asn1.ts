import { Result } from "@d4ario0/stdx/Result";
import * as Der from "../Der.ts";

export const malformed = (element: Der.Element, message: string) =>
  Result.error(new Der.MalformedDer({ offset: element.offset, message }));

export function sequence(element: Der.Element, min: number, max = min) {
  if (element.tag !== 0x30) return malformed(element, "Expected SEQUENCE");
  return Der.children(element).flatMap(fields => fields.length >= min && fields.length <= max
    ? Result.ok(fields) : malformed(element, "Unexpected number of fields in SEQUENCE"));
}

export const algorithm = (element: Der.Element) => sequence(element, 1, 2).flatMap(([oid]) => Der.oid(oid));

export const positive = (element: Der.Element) => Der.unsigned(element).flatMap(bytes =>
  bytes[0] ? Result.ok(bytes) : malformed(element, "Expected positive INTEGER"));

export const time = /* @__PURE__ */ Result.fn(function* time(element: Der.Element) {
  const length = element.tag === 23 ? 13 : element.tag === 24 ? 15 : 0;
  const bytes = element.content;
  if (!length || bytes.length !== length || bytes[length - 1] !== 90 ||
    bytes.subarray(0, -1).some(byte => byte < 48 || byte > 57))
    return yield* malformed(element, "Expected UTC certificate time with seconds");
  const text = String.fromCharCode(...bytes);
  const year = length === 13 ? (Number(text.slice(0, 2)) < 50 ? "20" : "19") + text.slice(0, 2) : text.slice(0, 4);
  const rest = text.slice(-11);
  const iso = year + "-" + rest.slice(0, 2) + "-" + rest.slice(2, 4) + "T" +
    rest.slice(4, 6) + ":" + rest.slice(6, 8) + ":" + rest.slice(8, 10) + ".000Z";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== iso)
    return yield* malformed(element, "Invalid certificate date");
  return date.getTime() / 1000;
});
