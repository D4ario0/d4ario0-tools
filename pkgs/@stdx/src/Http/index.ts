/**
 * Send HTTP requests and handle headers, forms, cookies and bodies with web platform types.
 * URL helpers live in the root `Url` module.
 *
 * - {@link Fetch} is native `fetch` returning a `Result`, with URL parameters, auth, retries and a timeout.
 * - {@link HttpClient} creates named routes on a base URL with `input` and `output` schemas, built on `Fetch`.
 * - {@link MediaType} parses `Content-Type` headers and recognizes JSON and XML.
 * - {@link HttpBody} reads or streams a request or response body once.
 * - {@link FormData} edits and validates repeated form fields and uploads without mutation.
 * - {@link Cookies} reads request cookies and writes validated `Set-Cookie` headers through a `CookieJar`.
 * - {@link HttpStatus} provides status constants and maps responses to tagged errors.
 * - {@link isHttpError} identifies HTTP-specific failures.
 *
 * @example
 * ```ts
 * import { Fetch, HttpStatus } from "@d4ario0/stdx/Http";
 *
 * const res = await Fetch("https://api.example.com/search", { query: { q: "tea" }, timeout: 5000 })
 *   .flatMap(HttpStatus.check);
 * if (res.ok) console.log(res.value.status);
 * else console.error(res.error._tag);
 * ```
 * @module
 */
export { Fetch } from "./Fetch.ts";
export * as HttpClient from "./HttpClient.ts";
export * as HttpBody from "./HttpBody.ts";
export * as FormData from "./FormData.ts";
export * as HttpStatus from "./HttpStatus.ts";
export * as Cookies from "./Cookies.ts";
export * from "./HttpError.ts";
export * as MediaType from "./MediaType.ts";
