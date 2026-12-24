/**
 * Named routes on a base URL, built on {@link Fetch}. A route has a method and path ({@link path}),
 * an optional `input` and `output`, and any `Fetch` options. The verb helpers ({@link get},
 * {@link post}, ...) build a whole route in one call. Every call returns an `AsyncResult`.
 *
 * The request body follows the web platform: `body` is a `BodyInit` (string, `FormData`,
 * `URLSearchParams`, `Blob`, ...) sent as is, so build it with the std module for the format
 * (`FormData.fromRecord`, `Xml.Element.canonical`, ...). The one rule on top: a plain object or
 * array is JSON encoded and sent with `content-type: application/json` unless one is set.
 *
 * - `input`: a Standard Schema that validates and types `body`. It only describes the shape:
 *   `z.instanceof(FormData.Native)` for a form, an object schema for JSON. Without it,
 *   `body` is any `BodyInit` or JSON value.
 * - `output` schema: a non-2xx status is an `HttpStatus.ResponseError`, otherwise the JSON body is
 *   read and validated.
 * - `output` callback `(response) => Result<T, E> | AsyncResult<T, E>`: gets the `Response`
 *   whatever its status, and decides. Use `HttpStatus.check` when the status matters. The call
 *   returns its `T` and `E`.
 * - No `output`: the unread `Response`, after the same status check as a schema.
 *
 * A status error keeps its `response` unread, so an error body can still be decoded.
 *
 * @example
 * ```ts
 * import { HttpClient } from "@d4ario0/stdx/http";
 * import { z } from "zod";
 *
 * const Todo = z.object({
 *   id: z.number(),
 *   title: z.string(),
 *   completed: z.boolean(),
 * });
 *
 * const api = HttpClient.make("https://jsonplaceholder.typicode.com", {
 *   headers: { accept: "application/json" },
 *   retry: { attempts: 3 },
 *   routes: {
 *     getTodo: HttpClient.get("/todos/{id}", { output: Todo }),
 *     createTodo: HttpClient.post("/todos", { input: Todo.omit({ id: true }), output: Todo, retry: undefined }),
 *     health: { route: HttpClient.path("HEAD", "/health") },
 *   },
 * });
 *
 * const todo = await api.getTodo({ params: { id: 1 } });
 * if (todo.ok) console.log(todo.value.title);
 * else console.error(todo.error._tag);
 * ```
 *
 * Other formats are built where the call is made and read by an `output` callback:
 *
 * ```ts
 * import { FormData, HttpBody, HttpStatus, MediaType } from "@d4ario0/stdx/http";
 * import { Xml } from "@d4ario0/stdx/encoding";
 * import { Result } from "@d4ario0/stdx";
 *
 * const Receipt = z.object({
 *   id: z.string(),
 *   total: z.number(),
 * });
 *
 * const files = HttpClient.make("https://files.example.com", {
 *   routes: {
 *     upload: HttpClient.post("/files", { input: z.instanceof(FormData.Native) }),
 *     submit: HttpClient.post("/submit", {
 *       headers: { "content-type": MediaType.xml },
 *       output: response => Result.gen(async function* () {
 *         const ok = yield* HttpStatus.check(response);
 *         const xml = yield* HttpBody.text(ok);
 *         return Xml.decode(Receipt, xml);
 *       }),
 *     }),
 *   },
 * });
 *
 * const send = Result.fn("send")(async function* (file: File, order: Xml.Element) {
 *   // fetch writes the multipart body and its boundary
 *   yield* files.upload({ body: FormData.fromRecord({ file }) });
 *   return yield* files.submit({ body: yield* order.canonical() });
 * });
 * ```
 *
 * @module
 */
import { Result, type AsyncResult } from "../Result.ts";
import { Panic } from "../Data/TaggedErrors.ts";
import { stringify, type JsonError } from "../Encoding/Json.ts";
import { parseAsync, type StandardSchemaV1, type SchemaError, type ValidatorError } from "../Schema.ts";
import { join } from "../Url.ts";
import { Fetch } from "./Fetch.ts";
import * as HttpBody from "./HttpBody.ts";
import * as HttpStatus from "./HttpStatus.ts";
import * as MediaType from "./MediaType.ts";
import type { ReadError, ResponseError } from "./HttpError.ts";

/**
 * Standard HTTP method names.
 * @category types
 */
export type Method = "GET" | "POST" | "PUT" | "DELETE" | "PATCH" | "HEAD" | "OPTIONS" | "TRACE" | "QUERY";

/**
 * A method and a path relative to the client's base URL. `{name}` path segments become required
 * `params` on the call. Build one with {@link path}.
 * @category types
 */
export interface Path<M extends Method = Method, P extends `/${string}` = `/${string}`> {
  readonly method: M;
  readonly path: P;
}

/** `Fetch` options a client or route may set. The method comes from the route and the body from the call. */
type Defaults = Omit<Fetch.Options, "method" | "body">;

type Body = BodyInit | null;

/** A plain object or array: JSON encoded before sending. */
type JsonBody = Readonly<Record<string, unknown>> | readonly unknown[];

/**
 * Reads the response, whatever its status. Compose `HttpStatus.check` and `HttpBody` readers.
 * @category types
 */
export type Decoder<Out = any, E = any> = (response: Response) => Result<Out, E> | Promise<Result<Out, E>>;

/**
 * A named endpoint. Any `Fetch` option set here overrides the client's.
 * @category types
 */
export interface Route extends Defaults {
  route: Path;
  /** Validates and types the call's `body`. Describes the shape only; it does not encode. */
  input?: StandardSchemaV1;
  /** A schema for a JSON response, or a {@link Decoder} callback. */
  output?: StandardSchemaV1 | Decoder;
}

type JsonOutputError = ResponseError | ReadError | JsonError | SchemaError | ValidatorError;

/**
 * Options for one call: `Fetch` options plus `params` for `{name}` segments and `body`, typed
 * by the route's `input`.
 * @category types
 */
export type CallOptions<R extends Route> = Defaults &
  (R extends { input: infer S extends StandardSchemaV1 }
    ? { body: StandardSchemaV1.InferInput<S> }
    : { body?: Body | JsonBody }) &
  ([Fetch.Params<R["route"]["path"]>] extends [never]
    ? {}
    : { params: Record<Fetch.Params<R["route"]["path"]>, string | number> });

/**
 * Failures from calling route `R`. An `output` callback's own errors replace the status and
 * response-decoding errors.
 * @category errors
 */
export type CallError<R extends Route> =
  | Fetch.Error
  /** A JSON body that does not serialize (a `BigInt`, a cycle). */
  | JsonError
  | (R extends { input: StandardSchemaV1 } ? SchemaError | ValidatorError : never)
  | (R extends { output: StandardSchemaV1 }
    ? JsonOutputError
    : R extends { output: (response: Response) => infer O }
      ? Result.InferError<Awaited<O>>
      : ResponseError);

type CallValue<R extends Route> = R extends { output: infer S extends StandardSchemaV1 }
  ? StandardSchemaV1.InferOutput<S>
  : R extends { output: (response: Response) => infer O }
    ? Result.InferValue<Awaited<O>>
    : Response;

/**
 * One async function per route.
 * @category types
 */
export type Client<Routes extends Record<string, Route>> = {
  readonly [K in keyof Routes]: (
    ...args: {} extends CallOptions<Routes[K]>
      ? [options?: CallOptions<Routes[K]>]
      : [options: CallOptions<Routes[K]>]
  ) => AsyncResult<CallValue<Routes[K]>, CallError<Routes[K]>>;
};

const methods = new Set<string>(["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS", "TRACE", "QUERY"]);

/**
 * Pair a method with a path. The path must start with `/`.
 *
 * @throws {@link Panic} for an unknown method or a path without a leading slash, which the
 *   types already reject.
 * @example
 * ```ts
 * const route = { route: HttpClient.path("GET", "/todos/{id}") };
 * ```
 * @category routes
 */
export function path<const M extends Method, const P extends `/${string}`>(method: M, path: P): Path<M, P> {
  if (!methods.has(method) || !path.startsWith("/")) {
    throw new Panic(`HttpClient.path: invalid route ${String(method)} ${String(path)}`, undefined);
  }
  return Object.freeze({ method, path });
}

/** Everything a route sets besides its method and path. */
type RouteOptions = Omit<Route, "route">;

/**
 * A verb helper. Overloaded instead of defaulting `O`: a default type argument stops lambdas in
 * `options` from being typed by the constraint. `NoInfer` keeps `O` inferred from `options` only,
 * not from where the route is used.
 * @category types
 */
export interface Verb<M extends Method> {
  <const P extends `/${string}`>(route: P): { route: Path<M, P> };
  <const P extends `/${string}`, const O extends RouteOptions>(route: P, options: O): NoInfer<O> & { route: Path<M, P> };
}

const verb = <M extends Method>(method: M): Verb<M> =>
  ((route: `/${string}`, options?: RouteOptions) => ({ ...options, route: path(method, route) })) as Verb<M>;

/**
 * A GET route: `HttpClient.get("/todos/{id}", { output: Todo })`.
 * @category routes
 */
export const get = /* @__PURE__ */ verb("GET");
/** A POST route. @category routes */
export const post = /* @__PURE__ */ verb("POST");
/** A PUT route. @category routes */
export const put = /* @__PURE__ */ verb("PUT");
/** A PATCH route. @category routes */
export const patch = /* @__PURE__ */ verb("PATCH");
/** A DELETE route, exported as `HttpClient.delete`. @category routes */
const del = /* @__PURE__ */ verb("DELETE");
export { del as delete };
/** A HEAD route. @category routes */
export const head = /* @__PURE__ */ verb("HEAD");
/** An OPTIONS route. @category routes */
export const options = /* @__PURE__ */ verb("OPTIONS");
/** A QUERY route (a safe method with a body). @category routes */
export const query = /* @__PURE__ */ verb("QUERY");

/** Plain objects and arrays only: class instances (`FormData`, `Blob`, ...) are native bodies. */
function isJsonBody(value: unknown): value is JsonBody {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return Array.isArray(value) || proto === Object.prototype || proto === null;
}

/** Checked before `typeof`: some schema libraries (ArkType) make schemas callable. */
const isSchema = (value: unknown): value is StandardSchemaV1 =>
  (typeof value === "object" || typeof value === "function") && value !== null && "~standard" in value;

/**
 * Later layers win. Headers and query merge per key; signals combine so any of them aborts.
 * Other options (`auth`, `retry`, `timeout`, ...) are replaced whole.
 */
function merge(layers: Defaults[]): Fetch.Options {
  const merged: Fetch.Options = Object.assign({}, ...layers);
  const headers = new Headers();
  for (const layer of layers) new Headers(layer.headers).forEach((value, key) => headers.set(key, value));
  merged.headers = headers;
  const queries = layers.map(layer => layer.query).filter(query => query !== undefined);
  if (queries.length) merged.query = Object.assign({}, ...queries);
  const signals = layers.map(layer => layer.signal).filter((signal): signal is AbortSignal => signal != null);
  merged.signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  return merged;
}

/**
 * Create a client with one call per route. Route paths are appended to `baseURL` with `Url.join`,
 * keeping the base's query.
 *
 * Options apply in order client, route, call; later ones win. `headers` and `query` merge per
 * key and every `signal` set aborts the call. Other options replace the earlier value whole:
 * `retry: undefined` on a route turns the client's retry off.
 *
 * @category construction
 */
export function make<const Routes extends Record<string, Route>>(
  baseURL: string | URL,
  config: Defaults & { routes: Routes },
): Client<Routes> {
  const { routes, ...defaults } = config;
  const base = String(baseURL);
  const client = Object.create(null);
  for (const [name, definition] of Object.entries<Route>(routes)) {
    const { route, input, output, ...routeDefaults } = definition;
    const url = join(base, route.path);
    const method = route.method;
    client[name] = (call: Defaults & { body?: unknown; params?: Record<string, string | number> } = {}) =>
      Result.fromAsync(async () => {
        const { body, params, ...callOptions } = call;
        const options = merge([defaults, routeDefaults, callOptions]);
        options.method = method;
        let value: unknown = body;
        if (input) {
          const parsed = await parseAsync(input, body);
          if (!parsed.ok) return parsed;
          value = parsed.value;
        }
        if (isJsonBody(value)) {
          const encoded = stringify(value);
          if (!encoded.ok) return encoded;
          options.body = encoded.value;
          const headers = options.headers as Headers;
          if (!headers.has("content-type")) headers.set("content-type", MediaType.json);
        } else {
          options.body = value as Body | undefined;
        }
        const sent = await Fetch(url, { ...options, params });
        if (!sent.ok) return sent;
        if (output !== undefined && !isSchema(output)) return output(sent.value);
        const checked = HttpStatus.check(sent.value);
        if (!checked.ok || !output) return checked;
        return HttpBody.decode(output, checked.value);
      });
  }
  return client;
}
