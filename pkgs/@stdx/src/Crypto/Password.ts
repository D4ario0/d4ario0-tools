/**
 * Store and check passwords as salted PBKDF2-SHA-256 records. `hash` returns one string with the version,
 * the iteration count, a fresh 16-byte salt and the hash. Store the whole string and pass it back to
 * `verify`.
 *
 * The iteration count defaults to 600,000 and must stay between 600,000 and 2,000,000. `verify` rejects any
 * record outside that range, and any string that was not produced by `hash`, before doing expensive work,
 * so a malformed or hostile record cannot make you spend CPU. A wrong password is `Ok(false)`; a bad record
 * is an error. A password may be wrapped in `Redacted`. To derive a key from a password, use `Kdf.pbkdf2`.
 *
 * @example
 * ```ts
 * import { Password } from "@d4ario0/stdx/Crypto";
 *
 * const record = await Password.hash("example passphrase");
 * if (record.ok) {
 *   const match = await Password.verify("different", record.value);
 *   if (match.ok) console.log(match.value); // false
 * }
 * ```
 *
 * @module
 */
import * as Bytes from "../Bytes.ts";
import * as Str from "../Str.ts";
import * as Num from "../Num.ts";
import * as Base64 from "../Encoding/Base64.ts";
import { Result } from "../Result.ts";
import type { Redacted } from "../Logging/Redacted.ts";
import { fail, provide, unredact } from "../_internal/crypto.ts";
import { pbkdf2 } from "./Kdf.ts";

const minimum = 600_000;
const maximum = 2_000_000;

function derive(operation: string, password: string, salt: Uint8Array, iterations: number, provider: Crypto) {
  // TextEncoder replaces unpaired surrogates, which would collapse distinct passwords.
  return Str.isWellFormed(password)
    ? pbkdf2(password, { salt, iterations, provider })
    : fail(operation, "InvalidArgument", "Malformed Unicode password");
}

/**
 * Hash a UTF-8 password, plain or wrapped in `Redacted`, using a fresh 16-byte salt. The iteration count defaults to 600,000 and may range from 600,000 to 2,000,000.
 *
 * @returns A versioned record or a `CryptoError`. Malformed Unicode and out-of-range iteration counts give `InvalidArgument`.
 * @category authentication
 */
export const hash = (password: string | Redacted<string>, options: { iterations?: number; provider?: Crypto } = {}) =>
  Result.gen(async function* () {
    const web = yield* provide("Password.hash", options.provider);
    const iterations = options.iterations ?? minimum;
    if (!Num.isSafeInteger(iterations) || !Num.isBetween(iterations, { min: minimum, max: maximum })) {
      return fail("Password.hash", "InvalidArgument", "Invalid password work factor");
    }
    const salt = web.getRandomValues(new Uint8Array(16));
    const bytes = yield* derive("Password.hash", unredact(password), salt, iterations, web);
    return Result.ok(
      ["", "sh_", "v1", "pbkdf2-sha256", iterations, Base64.encodeUrl(salt), Base64.encodeUrl(bytes)].join("$"),
    );
  });

function decode(value: string) {
  const result = Base64.decodeUrlCanonical(value);
  return result.ok ? result : fail("Password.verify", "InvalidPasswordHash", "Invalid password record");
}

/**
 * Check a password, plain or wrapped in `Redacted`, against a stored record.
 *
 * @returns `Ok(true)` for a match, `Ok(false)` for a mismatch or a `CryptoError` for provider failure,
 *   an invalid record (`InvalidPasswordHash`) or malformed Unicode in the password (`InvalidArgument`).
 * @category authentication
 */
export const verify = (password: string | Redacted<string>, record: string, provider?: Crypto) =>
  Result.gen(async function* () {
    const web = yield* provide("Password.verify", provider);
    const match = /^\$sh_\$v1\$pbkdf2-sha256\$([1-9]\d{5,6})\$([\w-]{22})\$([\w-]{43})$/.exec(record);
    if (!match) return fail("Password.verify", "InvalidPasswordHash", "Invalid password record");
    const iterations = Number(match[1]);
    if (iterations < minimum || iterations > maximum) return fail("Password.verify", "InvalidPasswordHash", "Invalid password record");
    const expected = yield* decode(match[3]!);
    const salt = yield* decode(match[2]!);
    const actual = yield* derive("Password.verify", unredact(password), salt, iterations, web);
    return Result.ok(Bytes.equalsConstantTime(actual, expected));
  });
