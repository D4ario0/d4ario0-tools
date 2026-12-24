/**
 * In-process adapter for {@link BlobStorage.make}, for tests and single-instance defaults.
 * It provides `list` and `putIfAbsent`, but not signed URLs.
 *
 * @example
 * ```ts
 * import { BlobStorage, MemoryBlobAdapter } from "@d4ario0/stdx/unstable";
 *
 * const blobs = BlobStorage.make("Files", MemoryBlobAdapter());
 * await blobs.put("a.txt", new Uint8Array([1]), { contentType: "text/plain" });
 * ```
 * @module
 */
import type {
  BlobBody,
  BlobHead,
  BlobHttpMetadata,
  BlobListEntry,
  BlobObject,
  BlobPutOptions,
  BlobStorageArgs,
} from "./BlobStorage.ts";
import { listPage } from "../_internal/storage/list.ts";
import * as Bytes from "../../Bytes.ts";
import { Clock } from "../../Async/index.ts";
import { Hash } from "../../Crypto/index.ts";
import { Hex } from "../../Encoding/index.ts";

/** Every callback except signed URLs, which an in-process store cannot offer. */
export type MemoryBlobArgs = Required<Omit<BlobStorageArgs, "uploadUrl" | "downloadUrl">>;

/**
 * Options for {@link MemoryBlobAdapter}.
 * @category configuration
 */
export interface MemoryBlobAdapterOptions {
  /** Source of `uploadedAt`. Defaults to `Clock.system`; pass `Clock.manual()` in tests. */
  readonly clock?: Pick<Clock.Clock, "now">;
}

/**
 * Create an adapter backed by a `Map`. Bodies are copied on `put` (a `Blob` is read in full) and
 * on `get`, so callers cannot mutate stored bytes. `etag` is the SHA-256 of the body as hex. `list` cursors are the last key or prefix of the previous page. Each call returns
 * an independent store.
 *
 * @category construction
 */
export function MemoryBlobAdapter(options: MemoryBlobAdapterOptions = {}): MemoryBlobArgs {
  const clock = options.clock ?? Clock.system;
  const now = () => clock.now().epochMilliseconds;
  const objects = new Map<string, BlobObject>();

  const build = async (key: string, input: BlobBody, putOptions: BlobPutOptions = {}): Promise<BlobObject> => {
    const body = input instanceof Blob ? await Bytes.fromBlob(input).getOrThrow() : input.slice();
    return {
      key,
      body,
      size: body.byteLength,
      metadata: { ...putOptions.metadata },
      uploadedAt: now(),
      etag: (await Hash.digest(body)).map(Hex.encode).getOrThrow(),
      ...httpMetadata(putOptions),
    };
  };

  return {
    put: async (key, body, putOptions) => {
      const object = await build(key, body, putOptions);
      objects.set(key, object);
      return toHead(object);
    },
    get: async key => {
      const object = objects.get(key);
      return object ? { ...object, body: object.body.slice() } : null;
    },
    head: async key => {
      const object = objects.get(key);
      return object ? toHead(object) : null;
    },
    delete: async key => void objects.delete(key),
    list: async listOptions => listPage([...objects.values()].map(toEntry), listOptions),
    putIfAbsent: async (key, body, putOptions) => {
      // Build first: the check and the write must not be separated by an await.
      const object = await build(key, body, putOptions);
      if (objects.has(key)) return false;
      objects.set(key, object);
      return true;
    },
  };
}

const httpFields = [
  "contentType",
  "contentLanguage",
  "contentDisposition",
  "contentEncoding",
  "cacheControl",
  "expires",
] as const;

const httpMetadata = (options: BlobPutOptions): BlobHttpMetadata =>
  Object.fromEntries(httpFields.filter(field => options[field] !== undefined).map(field => [field, options[field]]));

const toEntry = ({ key, size, uploadedAt, etag }: BlobObject): BlobListEntry => ({
  key,
  size,
  uploadedAt,
  ...(etag === undefined ? {} : { etag }),
});

const toHead = ({ body: _, ...head }: BlobObject): BlobHead => head;
