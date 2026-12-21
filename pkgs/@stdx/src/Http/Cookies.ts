/**
 * Read request cookies and write response cookies through a {@link CookieJar}. Use
 * {@link CookieJar.fromRequest} in plain `Request` and `Response` code, or
 * {@link CookieJar.make} to wrap a framework's own cookie API. A jar reads incoming cookies
 * and records changes. {@link RequestCookieJar.applyTo} validates every change and appends one
 * `Set-Cookie` header per cookie.
 *
 * @example
 * ```ts
 * import { Cookies } from "@d4ario0/stdx";
 *
 * const request = new Request("https://example.org", { headers: { cookie: "theme=dark" } });
 * const jar = Cookies.CookieJar.fromRequest(request);
 * jar.get("theme"); // "dark"
 * jar.set("theme", "light", { path: "/", maxAge: 3600 });
 * const headers = new Headers();
 * jar.applyTo(headers); // Ok(undefined)
 * headers.getSetCookie(); // ["theme=light; Max-Age=3600; Path=/"]
 * ```
 * @module
 */
import * as Str from "../Str.ts";
import { Result } from "../Result.ts";
import { CookiesErrorReason, CookiesError } from "./HttpError.ts";
export { CookiesErrorReason, CookiesError };

/**
 * Attributes accepted by {@link RequestCookieJar.set} and {@link RequestCookieJar.delete}. Only
 * supplied attributes appear in the header. `applyTo` validates individual fields and leaves
 * browser acceptance rules to the caller.
 *
 * @category types
 */
export interface Options {
  /** Lifetime in seconds. Must be a safe integer. Zero expires the cookie immediately. */
  maxAge?: number;
  /** Host scope, such as `"example.org"`. Omit for a host-only cookie. */
  domain?: string;
  /** Request path prefix. Use `"/"` for the whole site. Semicolons are invalid. */
  path?: string;
  /** Absolute expiration time, written in UTC. Use a valid `Date`. */
  expires?: Date;
  /** Include `HttpOnly` to keep the cookie out of client-side JavaScript. */
  httpOnly?: boolean;
  /** Include `Secure` for HTTPS requests. */
  secure?: boolean;
  /** Cross-site policy. Pair `"none"` with `secure: true`. */
  sameSite?: "strict" | "lax" | "none";
  /** Request partitioned storage. Pair with `secure: true`. */
  partitioned?: boolean;
}

/**
 * Cookie attributes passed to the framework when writing a cookie.
 * @category configuration
 */
export interface CookieSetOptions {
  readonly path: string;
  /** Seconds until expiry. */
  readonly maxAge: number;
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite: "lax" | "strict" | "none";
}

/**
 * The cookies of one framework request. Reads access incoming cookies and
 * writes update the outgoing response. Pass a compatible framework object
 * directly or bind these operations to the current request.
 *
 * @category types
 */
export interface CookieJar {
  get(name: string): string | undefined;
  set(name: string, value: string, options: CookieSetOptions): void;
  delete(name: string, options: { readonly path: string }): void;
}

/**
 * A jar over a plain request. Reads see this jar's own changes, so `get` after `set` returns the new
 * value and `get` after `delete` returns `undefined`. Nothing is validated until {@link applyTo}.
 *
 * @category types
 */
export interface RequestCookieJar extends CookieJar {
  /** Record a cookie to write. The last call for a name wins. `value` is percent-encoded once. */
  set(name: string, value: string, options?: Options): void;
  /** Record an expiring cookie. Match the original path and domain, and omit the domain for a host-only cookie. */
  delete(name: string, options?: Omit<Options, "maxAge" | "expires">): void;
  /** Every readable cookie as a prototype-free record. */
  getAll(): Record<string, string>;
  /**
   * Validate the changes made since the last call and append one `Set-Cookie` header per cookie.
   * Nothing is appended when any change is invalid.
   *
   * @returns `Ok` after appending, or a {@link CookiesError} naming the first invalid name, value or attribute.
   */
  applyTo(headers: Headers): Result<void, CookiesError>;
}

type Change =
  | { readonly kind: "set"; readonly value: string; readonly options: Options }
  | { readonly kind: "delete"; readonly options: Omit<Options, "maxAge" | "expires"> };

/**
 * Build a jar. Use {@link CookieJar.fromRequest} or {@link CookieJar.fromHeader} for plain
 * `Request` and `Response` code, and {@link CookieJar.make} to adapt a framework's cookies.
 *
 * @category construction
 */
export const CookieJar = {
  /**
   * Adapt a framework's cookie operations for one request. Keeps the original receiver when
   * delegating to framework methods.
   * @category construction
   */
  make(adapter: CookieJar): CookieJar {
    return {
      get: (name) => adapter.get(name),
      set: (name, value, options) => adapter.set(name, value, options),
      delete: (name, options) => adapter.delete(name, options),
    };
  },

  /**
   * Read the `Cookie` header of a request. The first valid pair for each name wins. Pairs without
   * `=` or with invalid names are skipped. Values are percent-decoded once, a literal `+` stays
   * intact, and malformed escapes leave the value unchanged.
   *
   * @example
   * ```ts
   * const jar = Cookies.CookieJar.fromRequest(new Request("https://example.org", { headers: { cookie: "city=New%20York" } }));
   * jar.get("city"); // "New York"
   * ```
   * @category construction
   */
  fromRequest(request: { readonly headers: Headers }): RequestCookieJar {
    return CookieJar.fromHeader(request.headers.get("cookie"));
  },

  /**
   * Read a `Cookie` header value directly, for runtimes that expose it as a string. A missing
   * header is an empty jar. An empty cookie has the value `""`.
   *
   * @example
   * ```ts
   * Cookies.CookieJar.fromHeader("theme=dark; lang=en").getAll(); // { theme: "dark", lang: "en" }
   * ```
   * @category construction
   */
  fromHeader(header: string | null | undefined): RequestCookieJar {
    const incoming = parse(header);
    const changes = new Map<string, Change>();
    const dirty = new Set<string>();
    const record = (name: string, change: Change) => {
      changes.set(name, change);
      dirty.add(name);
    };

    return {
      get(name) {
        const change = changes.get(name);
        if (change) return change.kind === "set" ? change.value : undefined;
        return incoming[name];
      },
      getAll() {
        const all: Record<string, string> = Object.assign(Object.create(null), incoming);
        for (const [name, change] of changes) {
          if (change.kind === "set") all[name] = change.value;
          else delete all[name];
        }
        return all;
      },
      set: (name, value, options = {}) => record(name, { kind: "set", value, options }),
      delete: (name, options = {}) => record(name, { kind: "delete", options }),
      applyTo(headers) {
        const values: string[] = [];
        for (const name of dirty) {
          const change = changes.get(name)!;
          const cookie =
            change.kind === "set" ? serialize(name, change.value, change.options) : remove(name, change.options);
          if (!cookie.ok) return Result.error(cookie.error);
          values.push(cookie.value);
        }
        for (const value of values) headers.append("Set-Cookie", value);
        dirty.clear();
        return Result.ok(undefined);
      },
    };
  },
} as const;

/**
 * Check whether an unknown value is an instance of {@link CookiesError}.
 *
 * @example
 * ```ts
 * const error = Cookies.CookiesError.fromReason("InvalidCookieName");
 * Cookies.isCookiesError(error); // true
 * ```
 * @category inspection
 */
export const isCookiesError = (value: unknown): value is CookiesError =>
  value instanceof CookiesError;

const validName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

// Read all cookies from a `Cookie` header. The first valid pair for each name wins.
function parse(header: string | null | undefined): Record<string, string> {
  const cookies: Record<string, string> = Object.create(null);
  if (!header) return cookies;
  for (const pair of Str.split(header, ";")) {
    const index = Str.indexOf(pair, "=");
    if (index === undefined || index === 0) continue;
    const name = Str.trim(Str.slice(pair, 0, index));
    if (!validName.test(name) || Object.hasOwn(cookies, name)) continue;
    let value = Str.trim(Str.slice(pair, index + 1));
    if (Str.startsWith(value, '"') && Str.endsWith(value, '"')) value = Str.slice(value, 1, -1);
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

function pair(name: string, value: string): string {
  if (!validName.test(name)) throw CookiesError.fromReason("InvalidCookieName");
  return name + "=" + encodeURIComponent(value);
}

function encode(write: () => string): Result<string, CookiesError> {
  return Result.try(write, (cause) =>
    isCookiesError(cause) ? cause : CookiesError.fromReason("InvalidCookieValue", cause));
}

// Build one `Set-Cookie` value, validating the name, value and each attribute.
const serialize = (
  name: string,
  value: string,
  options: Options = {},
): Result<string, CookiesError> =>
  encode(() => {
    const parts = [pair(name, value)];
    const { maxAge, domain, path, expires, httpOnly, secure, sameSite, partitioned } = options;
    if (maxAge !== undefined) {
      if (maxAge === Infinity || maxAge === -Infinity) {
        throw CookiesError.fromReason("CookieInfinityMaxAge");
      }
      if (!Number.isSafeInteger(maxAge)) throw CookiesError.fromReason("InvalidCookieMaxAge");
      parts.push("Max-Age=" + maxAge);
    }
    if (domain !== undefined) {
      const labels = Str.split(Str.replace(domain, /^\./, ""), ".");
      if (labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) {
        throw CookiesError.fromReason("InvalidCookieDomain");
      }
      parts.push("Domain=" + domain);
    }
    if (path !== undefined) {
      if (!/^\/[\x20-\x3a\x3c-\x7e]*$/.test(path))
        throw CookiesError.fromReason("InvalidCookiePath");
      parts.push("Path=" + path);
    }
    if (expires !== undefined) {
      if (!Number.isFinite(expires.getTime()))
        throw CookiesError.fromReason("InvalidCookieExpires");
      parts.push("Expires=" + expires.toUTCString());
    }
    if (httpOnly) parts.push("HttpOnly");
    if (secure) parts.push("Secure");
    if (sameSite !== undefined) {
      if (!["strict", "lax", "none"].includes(sameSite))
        throw CookiesError.fromReason("InvalidCookieSameSite");
      parts.push("SameSite=" + Str.capitalize(sameSite));
    }
    if (partitioned) parts.push("Partitioned");
    return parts.join("; ");
  });

// Build a `Set-Cookie` value with an empty value, zero lifetime and an epoch expiration date.
const remove = (name: string, options: Omit<Options, "maxAge" | "expires"> = {}) =>
  serialize(name, "", { ...options, maxAge: 0, expires: new Date(0) });
