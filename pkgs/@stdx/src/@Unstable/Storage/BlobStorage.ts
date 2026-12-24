/**
 * Store binary objects by key with content type and metadata, over callbacks an adapter injects
 * (S3, Cloudflare R2, a filesystem). Bodies go in as bytes or a `Blob` and come out as bytes. Build a store with {@link BlobStorage.make}; every
 * operation returns a `Result` and adapter rejections become failures. `list`, `putIfAbsent`,
 * `uploadUrl` and `downloadUrl` exist on the store only when the adapter provides them. {@link MemoryBlobAdapter} is the
 * in-process reference adapter.
 *
 * @example
 * ```ts
 * import { BlobStorage, MemoryBlobAdapter } from "@d4ario0/stdx/unstable";
 *
 * const blobs = BlobStorage.make("Avatars", MemoryBlobAdapter());
 * await blobs.put("avatars/ada.png", new Uint8Array([1, 2]), { contentType: "image/png" });
 * const head = await blobs.head("avatars/ada.png"); // Result<BlobHead, NotPresentError | Error>
 * ```
 * @module
 */
import { Result, type AsyncResult } from "../../Result.ts";
import { isInteger } from "../../Num.ts";
import { InvalidTtlError, NotPresentError } from "./PersistenceError.ts";

type NativeError = Error;

/**
 * Standard HTTP headers stored with an object. Names follow the headers, so adapters map them
 * directly to S3 (`ContentType`, `Expires`, ...) and R2 (`httpMetadata`).
 * @category types
 */
export interface BlobHttpMetadata {
  readonly contentType?: string;
  readonly contentLanguage?: string;
  readonly contentDisposition?: string;
  readonly contentEncoding?: string;
  readonly cacheControl?: string;
  /** When the object stops being cacheable, in milliseconds since the epoch. */
  readonly expires?: number;
}

/**
 * A body to store: bytes, or a `Blob`/`File` that adapters able to stream pass through without
 * buffering it (R2). Other adapters read it into memory.
 * @category types
 */
export type BlobBody = Uint8Array | Blob;

/**
 * Options accepted by {@link BlobStorage.put}. When `contentType` is absent and the body is a
 * `Blob` with a non-empty `type` (as a picked `File` has), the store uses that type.
 * @category types
 */
export interface BlobPutOptions extends BlobHttpMetadata {
  /** User-defined key-value pairs stored with the object. Use lowercase keys: S3 returns them as HTTP headers, so case does not survive. */
  readonly metadata?: Readonly<Record<string, string>>;
}

/**
 * Object attributes without the body.
 * @category types
 */
export interface BlobHead extends BlobHttpMetadata {
  readonly key: string;
  /** Body length in bytes. */
  readonly size: number;
  readonly metadata: Readonly<Record<string, string>>;
  /** Milliseconds since the epoch. */
  readonly uploadedAt: number;
  /** Opaque version tag that changes when the content changes. Absent when the adapter cannot supply one. */
  readonly etag?: string;
}

/**
 * A stored object with its body.
 * @category types
 */
export interface BlobObject extends BlobHead {
  readonly body: Uint8Array;
}

/**
 * Options accepted by {@link BlobStorage.list}.
 * @category types
 */
export interface BlobListOptions {
  readonly prefix?: string;
  /** Maximum entries per page. Adapters may cap it lower. */
  readonly limit?: number;
  /** Opaque value from a previous page's `cursor`. */
  readonly cursor?: string;
  /**
   * Group keys by the text between `prefix` and the next occurrence of this delimiter, such as `"/"`.
   * Grouped keys come back in {@link BlobListPage.prefixes} instead of `objects`.
   */
  readonly delimiter?: string;
}

/**
 * One object in a {@link BlobStorage.list} page. Listings carry no content type or metadata,
 * since S3 does not return them and R2 returns them only on request. Call `head` for the rest.
 * @category types
 */
export interface BlobListEntry {
  readonly key: string;
  /** Body length in bytes. */
  readonly size: number;
  /** Milliseconds since the epoch. */
  readonly uploadedAt: number;
  readonly etag?: string;
}

/**
 * One page of {@link BlobStorage.list}. `cursor` is absent on the last page. A page may hold fewer
 * entries than `limit`, so test for `cursor`, not the entry count.
 * @category types
 */
export interface BlobListPage {
  readonly objects: readonly BlobListEntry[];
  /** Present when `delimiter` was set. Each prefix ends with the delimiter, as in S3. Prefixes count toward `limit`. */
  readonly prefixes?: readonly string[];
  readonly cursor?: string;
}

/**
 * A time-limited request a client can send without credentials. Treat `url` as a bearer token:
 * anyone holding it can perform the operation until `expiresAt`.
 * @category types
 */
export interface BlobSignedRequest {
  readonly url: string;
  readonly method: "GET" | "PUT";
  /** Headers the client must send unchanged, such as a signed `content-type`. */
  readonly headers: Readonly<Record<string, string>>;
  /** Milliseconds since the epoch. */
  readonly expiresAt: number;
}

/**
 * Options for {@link BlobStorage.uploadUrl}.
 * @category types
 */
export interface BlobUploadUrlOptions {
  /** Lifetime in whole seconds. The adapter's backend may cap it (R2 and S3 allow up to 7 days). */
  readonly expiresIn: number;
  /** Restrict the upload to this content type. The client must send the same `content-type`. */
  readonly contentType?: string;
}

/**
 * Options for {@link BlobStorage.downloadUrl}.
 * @category types
 */
export interface BlobDownloadUrlOptions {
  /** Lifetime in whole seconds. The adapter's backend may cap it (R2 and S3 allow up to 7 days). */
  readonly expiresIn: number;
}

/** Store an object, replacing any previous one, and resolve its attributes. */
type PutFn = (key: string, body: BlobBody, options?: BlobPutOptions) => Promise<BlobHead>;
/** Resolve the object with its body, or `null` when missing. */
type GetFn = (key: string) => Promise<BlobObject | null>;
/** Resolve the object's attributes without its body, or `null` when missing. */
type HeadFn = (key: string) => Promise<BlobHead | null>;
/** Remove the object. Deleting a missing key succeeds. */
type DeleteFn = (key: string) => Promise<void>;
/** Resolve one page of objects ordered by key. */
type ListFn = (options?: BlobListOptions) => Promise<BlobListPage>;
/** Store only when the key is missing, atomically. Resolve `true` when this call wrote the object. */
type PutIfAbsentFn = (key: string, body: BlobBody, options?: BlobPutOptions) => Promise<boolean>;

/** Sign a request that uploads the object without credentials. */
type UploadUrlFn = (key: string, options: BlobUploadUrlOptions) => Promise<BlobSignedRequest>;
/** Sign a request that downloads the object without credentials. */
type DownloadUrlFn = (key: string, options: BlobDownloadUrlOptions) => Promise<BlobSignedRequest>;

/**
 * Callbacks an adapter provides. `put`, `get`, `head` and `delete` are required.
 * `list`, `putIfAbsent`, `uploadUrl` and `downloadUrl` are optional, and {@link BlobStorage.make} removes the matching
 * methods from the store type when they are omitted.
 *
 * @category configuration
 */
export type BlobStorageArgs = {
  put: PutFn;
  get: GetFn;
  head: HeadFn;
  delete: DeleteFn;
  list?: ListFn;
  putIfAbsent?: PutIfAbsentFn;
  uploadUrl?: UploadUrlFn;
  downloadUrl?: DownloadUrlFn;
};

type Core<Tag extends string> = {
  readonly _tag: Tag;
  put(key: string, body: BlobBody, options?: BlobPutOptions): AsyncResult<BlobHead, NativeError>;
  get(key: string): AsyncResult<BlobObject, NotPresentError | NativeError>;
  head(key: string): AsyncResult<BlobHead, NotPresentError | NativeError>;
  /** Check whether a key exists without fetching its body. */
  exists(key: string): AsyncResult<boolean, NativeError>;
  delete(key: string): AsyncResult<void, NativeError>;
};

/**
 * The store returned by {@link BlobStorage.make}, typed by its tag and the adapter args.
 *
 * @category types
 */
export type BlobStorage<
  Tag extends string = string,
  A extends BlobStorageArgs = BlobStorageArgs,
> = Core<Tag> &
  (A extends { list: ListFn } ? { list(options?: BlobListOptions): AsyncResult<BlobListPage, NativeError> } : {}) &
  (A extends { putIfAbsent: PutIfAbsentFn }
    ? {
        putIfAbsent(
          key: string,
          body: BlobBody,
          options?: BlobPutOptions,
        ): AsyncResult<boolean, NativeError>;
      }
    : {}) &
  (A extends { uploadUrl: UploadUrlFn }
    ? {
        /** Sign a PUT request. Fails with {@link InvalidTtlError} when `expiresIn` is not a positive integer. */
        uploadUrl(
          key: string,
          options: BlobUploadUrlOptions,
        ): AsyncResult<BlobSignedRequest, InvalidTtlError | NativeError>;
      }
    : {}) &
  (A extends { downloadUrl: DownloadUrlFn }
    ? {
        /** Sign a GET request. Fails with {@link InvalidTtlError} when `expiresIn` is not a positive integer. */
        downloadUrl(
          key: string,
          options: BlobDownloadUrlOptions,
        ): AsyncResult<BlobSignedRequest, InvalidTtlError | NativeError>;
      }
    : {});

/**
 * Build a blob store from a tag and adapter callbacks. The tag becomes `_tag`, so distinct
 * stores have distinct types. A missing object is a `NotPresentError`, not a `null` value.
 *
 * @example
 * ```ts
 * import { BlobStorage, MemoryBlobAdapter } from "@d4ario0/stdx/unstable";
 *
 * const certificates = BlobStorage.make("Certificates", MemoryBlobAdapter());
 * const first = await certificates.putIfAbsent("a.cer", new Uint8Array([1])); // Ok(true)
 * ```
 *
 * @category construction
 */
export const BlobStorage = {
  make<const Tag extends string, const A extends BlobStorageArgs>(tag: Tag, args: A): BlobStorage<Tag, A> {
    const present = <T>(fn: () => Promise<T | null>) =>
      Result.try(async () => {
        const value = await fn();
        return value === null ? Result.error(new NotPresentError({ message: "No object for key" })) : Result.ok(value);
      });

    const signed = (expiresIn: number, fn: () => Promise<BlobSignedRequest>) =>
      Result.try(async () =>
        isInteger(expiresIn) && expiresIn > 0
          ? Result.ok(await fn())
          : Result.error(new InvalidTtlError({ message: "expiresIn must be positive whole seconds" })),
      );

    const typed = (body: BlobBody, options?: BlobPutOptions): BlobPutOptions | undefined =>
      options?.contentType === undefined && body instanceof Blob && body.type
        ? { ...options, contentType: body.type }
        : options;

    const store: Record<string, unknown> = {
      _tag: tag,
      put: (key: string, body: BlobBody, options?: BlobPutOptions) =>
        Result.try(() => args.put(key, body, typed(body, options))),
      get: (key: string) => present(() => args.get(key)),
      head: (key: string) => present(() => args.head(key)),
      exists: (key: string) => Result.try(async () => (await args.head(key)) !== null),
      delete: (key: string) => Result.try(() => args.delete(key)),
    };

    if (args.list) {
      const list = args.list;
      store.list = (options?: BlobListOptions) => Result.try(() => list(options));
    }

    if (args.putIfAbsent) {
      const putIfAbsent = args.putIfAbsent;
      store.putIfAbsent = (key: string, body: BlobBody, options?: BlobPutOptions) =>
        Result.try(() => putIfAbsent(key, body, typed(body, options)));
    }

    if (args.uploadUrl) {
      const uploadUrl = args.uploadUrl;
      store.uploadUrl = (key: string, options: BlobUploadUrlOptions) =>
        signed(options.expiresIn, () => uploadUrl(key, options));
    }

    if (args.downloadUrl) {
      const downloadUrl = args.downloadUrl;
      store.downloadUrl = (key: string, options: BlobDownloadUrlOptions) =>
        signed(options.expiresIn, () => downloadUrl(key, options));
    }

    return store as BlobStorage<Tag, A>;
  },
};
