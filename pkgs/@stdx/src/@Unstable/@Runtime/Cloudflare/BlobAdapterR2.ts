/**
 * `BlobStorage` adapter over a Cloudflare R2 Workers binding (`env.BUCKET`). Pass the binding
 * itself. Types come from `@cloudflare/workers-types` (an optional peer dependency, types only).
 *
 * @example
 * ```ts
 * import { BlobStorage } from "@d4ario0/stdx/Unstable";
 * import { BlobAdapterR2 } from "@d4ario0/stdx/Unstable/Runtime/Cloudflare";
 *
 * export default {
 *   async fetch(request: Request, env: { AVATARS: R2Bucket }) {
 *     const avatars = BlobStorage.make("Avatars", BlobAdapterR2(env.AVATARS));
 *     const file = (await request.formData()).get("avatar");
 *     if (file instanceof File) await avatars.put(`users/${crypto.randomUUID()}`, file); // streamed, typed from the File
 *     return new Response(null, { status: 204 });
 *   },
 * };
 * ```
 * @module
 */
import type { R2Bucket, R2HTTPMetadata, R2Object, R2PutOptions } from "@cloudflare/workers-types";
import * as Bytes from "../../../Bytes.ts";
import type { BlobBody, BlobHead, BlobPutOptions, BlobStorageArgs } from "../../Storage/BlobStorage.ts";

/**
 * Every callback except signed URLs: a binding cannot sign. Use an S3 adapter for those.
 * @category types
 */
export type BlobAdapterR2Args = Required<Omit<BlobStorageArgs, "uploadUrl" | "downloadUrl">>;

// workers-types redeclares web globals with Workers' own signatures (`Blob`, `ReadableStream`,
// `Headers` with `getAll`), so DOM-typed values are not assignable to them. In a Worker they are
// the same objects; these casts only bridge the two declarations.
const r2Value = (body: BlobBody) => body as Parameters<R2Bucket["put"]>[1];
const ifAbsent = () => new Headers({ "If-None-Match": "*" }) as unknown as NonNullable<R2PutOptions["onlyIf"]>;

const defined = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

const toHead = (o: R2Object): BlobHead => {
  const http: R2HTTPMetadata = o.httpMetadata ?? {};
  return {
    key: o.key,
    size: o.size,
    uploadedAt: o.uploaded.getTime(),
    metadata: o.customMetadata ?? {},
    etag: o.etag,
    ...defined({
      contentType: http.contentType,
      contentLanguage: http.contentLanguage,
      contentDisposition: http.contentDisposition,
      contentEncoding: http.contentEncoding,
      cacheControl: http.cacheControl,
      expires: http.cacheExpiry?.getTime(),
    }),
  };
};

const toPutOptions = (options: BlobPutOptions = {}): R2PutOptions => ({
  httpMetadata: defined<R2HTTPMetadata>({
    contentType: options.contentType,
    contentLanguage: options.contentLanguage,
    contentDisposition: options.contentDisposition,
    contentEncoding: options.contentEncoding,
    cacheControl: options.cacheControl,
    cacheExpiry: options.expires === undefined ? undefined : new Date(options.expires),
  }),
  ...(options.metadata ? { customMetadata: { ...options.metadata } } : {}),
});

/**
 * Create the adapter. `Blob` bodies go to R2 as-is, without buffering. `putIfAbsent` sends
 * `If-None-Match: *`; R2 resolves a lost race to `null`, which becomes `false`.
 *
 * @category construction
 */
export function BlobAdapterR2(bucket: R2Bucket): BlobAdapterR2Args {
  return {
    put: async (key, body, options) => {
      const written = await bucket.put(key, r2Value(body), toPutOptions(options));
      if (!written) throw new Error(`R2 put returned no object for ${key}`);
      return toHead(written);
    },
    get: async key => {
      const object = await bucket.get(key);
      return object && { ...toHead(object), body: await Bytes.fromBlob(object).getOrThrow() };
    },
    head: async key => {
      const object = await bucket.head(key);
      return object && toHead(object);
    },
    delete: key => bucket.delete(key),
    putIfAbsent: async (key, body, options) =>
      (await bucket.put(key, r2Value(body), { ...toPutOptions(options), onlyIf: ifAbsent() })) !== null,
    list: async options => {
      const page = await bucket.list(defined({ ...options }));
      return {
        objects: page.objects.map(({ key, size, uploaded, etag }) => ({ key, size, uploadedAt: uploaded.getTime(), etag })),
        ...(options?.delimiter ? { prefixes: page.delimitedPrefixes } : {}),
        ...(page.truncated && page.cursor !== undefined ? { cursor: page.cursor } : {}),
      };
    },
  };
}
