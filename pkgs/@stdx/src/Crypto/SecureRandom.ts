/**
 * Secure randomness from Web Crypto. UUIDv7 and ULID are ordered within this
 * module instance. Their timestamp and incrementing suffix make them unsuitable
 * as secret tokens. For tokens, encode fresh random bytes.
 *
 * @example
 * ```ts
 * import { Base64 } from "@d4ario0/stdx";
 * import { SecureRandom } from "@d4ario0/stdx/crypto";
 * const token = SecureRandom.randomBytes(32).map(Base64.encodeUrl).getOrThrow();
 * ```
 * @module
 */
import { random } from "../Bytes.ts";
import { Result } from "../Result.ts";
import { TaggedError } from "../Data/TaggedErrors.ts";
import { uniformInt } from "../_internal/uniformInt.ts";
import { CryptoError } from "./CryptoError.ts";
import { encodeHex } from "../_internal/codec.ts";

const cryptoError = (operation: string, cause?: unknown) =>
  new CryptoError({ operation, cause, message: `Web Crypto failed during ${operation}` });
export { CryptoError };

/**
 * A byte count or integer interval is invalid.
 * @category errors
 */
export class InvalidRangeError extends /* @__PURE__ */ TaggedError("SecureRandom.InvalidRangeError")<{
  message: string;
}> {}

/**
 * Draw fresh random bytes. Large requests use multiple Web Crypto calls.
 *
 * @param size - Non-negative safe integer byte count.
 * @returns A new byte array, InvalidRangeError for invalid sizes, or CryptoError on provider failure.
 * @example
 * ```ts
 * SecureRandom.randomBytes(32).getOrThrow().length; // 32
 * ```
 * @category randomness
 */
export const randomBytes = /* @__PURE__ */ Result.fn(function* randomBytes(size: number) {
  if (!Number.isSafeInteger(size) || size < 0)
    return yield* Result.error(new InvalidRangeError({ message: "Expected a non-negative safe integer size" }));
  const bytes = random(size);
  if (bytes.ok) return bytes.value;
  const { cause } = bytes.error;
  if (cause === undefined || cause instanceof RangeError) {
    return yield* Result.error(new InvalidRangeError({ message: "Unsupported byte count" }));
  }
  return yield* Result.error(cryptoError("randomBytes", cause));
});

/** Keep small batches local to a single call, including any rejection retries. */
function words(size: number) {
  const buffer = new Uint32Array(size);
  let index = size;
  return () => {
    if (index === size) {
      globalThis.crypto.getRandomValues(buffer);
      index = 0;
    }
    return buffer[index++]!;
  };
}

/**
 * Sample uniformly from a safe integer interval using rejection sampling.
 *
 * @param min - Inclusive safe integer lower bound.
 * @param max - Safe integer upper bound, included by default.
 * @param options - Set halfOpen to exclude max.
 * @returns A random integer, InvalidRangeError for invalid or empty ranges, or CryptoError.
 * @example
 * ```ts
 * const die = SecureRandom.intBetween(1, 6).getOrThrow();
 * ```
 * @category randomness
 */
export const intBetween = /* @__PURE__ */ Result.fn(function* intBetween(min: number, max: number, options?: { readonly halfOpen?: boolean }) {
  const high = options?.halfOpen ? max - 1 : max;
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > high)
    return yield* Result.error(new InvalidRangeError({ message: "Expected a non-empty safe integer interval" }));
  return yield* Result.try(() => uniformInt(words(2), min, high), cause => cryptoError("intBetween", cause));
});

/**
 * Shuffle a copy using Fisher–Yates and secure uniform integers.
 *
 * @param elements - Finite iterable to copy once.
 * @returns The shuffled array or a CryptoError if randomness is unavailable.
 * @example
 * ```ts
 * const cards = SecureRandom.shuffle(["A", "K", "Q"]).getOrThrow();
 * ```
 * @category randomness
 */
export function shuffle<T>(elements: Iterable<T>): Result<T[], CryptoError> {
  const copy = Array.from(elements);
  const word = words(Math.min(copy.length, 256));
  return Result.try(() => {
    for (let i = copy.length - 1; i > 0; i--) {
      const j = uniformInt(word, 0, i);
      [copy[i], copy[j]] = [copy[j]!, copy[i]!];
    }
    return copy;
  }, cause => cryptoError("shuffle", cause));
}

/**
 * Generate a random version 4 UUID.
 *
 * @returns A lowercase, hyphenated UUID or a CryptoError.
 * @example
 * ```ts
 * SecureRandom.uuidV4().getOrThrow().length; // 36
 * ```
 * @category identifiers
 */
export const uuidV4 = (): Result<string, CryptoError> => {
  return Result.try(() => globalThis.crypto.randomUUID(), cause => cryptoError("uuidV4", cause));
};

// Hold the last timestamp during clock rollback. Never wrap a suffix within a millisecond.
function ordered(bits: bigint, encode: (time: bigint, suffix: bigint) => string) {
  const mask = (1n << bits) - 1n;
  let last = -1;
  let suffix = 0n;
  return (): Result<string, CryptoError> => {
    const now = Date.now();
    if (!Number.isSafeInteger(now) || now < 0 || now >= 2 ** 48) {
      return Result.error(cryptoError("ordered identifier", new RangeError("Timestamp outside the 48-bit range")));
    }
    if (now > last) {
      const seed = Result.try(() => globalThis.crypto.getRandomValues(new Uint8Array(10)),
        cause => cryptoError("ordered identifier", cause));
      if (!seed.ok) return seed;
      suffix = BigInt("0x" + encodeHex(seed.value)) & mask;
      last = now;
    } else {
      if (suffix === mask) return Result.error(cryptoError("ordered identifier", new RangeError("Identifier sequence exhausted")));
      suffix++;
    }
    return Result.ok(encode(BigInt(last), suffix));
  };
}

/**
 * Generate an RFC 9562 UUIDv7 with a millisecond timestamp and 74 suffix bits.
 * Values increase lexicographically even when the clock moves backward.
 *
 * @returns A lowercase UUID or a CryptoError for clock, sequence or randomness failures.
 * @example
 * ```ts
 * SecureRandom.uuidV7().getOrThrow()[14]; // "7"
 * ```
 * @category identifiers
 */
export const uuidV7 = /* @__PURE__ */ ordered(74n, (time, suffix) => {
  const high = suffix >> 62n;
  const low = suffix & ((1n << 62n) - 1n);
  const id = (time << 80n) | (7n << 76n) | (high << 64n) | (2n << 62n) | low;
  const hex = id.toString(16).padStart(32, "0");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
});

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * Generate a monotonic ULID with a 48-bit millisecond timestamp and 80 suffix bits.
 *
 * @returns 26 uppercase Crockford Base32 characters or a CryptoError.
 * @example
 * ```ts
 * SecureRandom.ulid().getOrThrow().length; // 26
 * ```
 * @category identifiers
 */
export const ulid = /* @__PURE__ */ ordered(80n, (time, suffix) => {
  let id = (time << 80n) | suffix;
  let text = "";
  for (let i = 0; i < 26; i++, id >>= 5n) text = alphabet[Number(id & 31n)] + text;
  return text;
});
