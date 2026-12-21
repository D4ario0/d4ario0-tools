import type { Fields } from "../../Logging/LogRecord.ts";
import { resolve } from "../../Logging/Redactable.ts";

const placeholder = /\{\{|\}\}|\{([^{}\s]+)\}/g;

/** One value as it reads in a message. Strings are kept as they are, objects use their own `toString` or JSON. */
function show(input: unknown): string {
  try {
    const value = resolve(input);
    if (typeof value === "string") return value;
    if (value === null || typeof value !== "object") return String(value);
    const text = (value as { toString?: unknown }).toString;
    if (typeof text === "function" && text !== Object.prototype.toString && !Array.isArray(value)) return String(value);
    try {
      return JSON.stringify(value, (_key, item) => resolve(item)) ?? String(value);
    } catch {
      return String(value); // cyclic or a BigInt member
    }
  } catch {
    return "[unprintable]";
  }
}

/**
 * Fill `{name}` placeholders from `fields`. `{{` and `}}` write a literal brace. A placeholder
 * with no matching field stays as written, so existing messages that contain braces are unchanged.
 */
export function interpolate(message: string, fields: Fields): string {
  if (!message.includes("{") && !message.includes("}")) return message;
  return message.replace(placeholder, (match, name?: string) => {
    if (match === "{{") return "{";
    if (match === "}}") return "}";
    return name !== undefined && Object.hasOwn(fields, name) ? show(fields[name]) : match;
  });
}
