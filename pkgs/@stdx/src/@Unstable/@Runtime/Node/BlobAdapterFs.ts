/**
 * `BlobStorage` adapter over a local directory, on `node:fs/promises`. For development, tests and
 * single-host apps; it has no signed URLs.
 *
 * Layout under `root`: `objects/<sha256(key)>` holds one object per file (a 4-byte header length,
 * the JSON head, then the body), and `tmp/` holds writes in progress. Hashed names keep any key
 * valid on every file system, including case-insensitive ones and keys longer than a file name.
 *
 * - `put` writes to `tmp/` and renames into place, so readers see the old object or the new one.
 * - `putIfAbsent` hard-links the temporary file into place, which fails atomically if the key
 *   exists. The file system must support hard links.
 * - `list` reads every object's head and sorts in memory: O(n) per page.
 *
 * @example
 * ```ts
 * import { BlobStorage } from "@d4ario0/stdx/Unstable";
 * import { BlobAdapterFs } from "@d4ario0/stdx/Unstable/Runtime/Node";
 *
 * const uploads = BlobStorage.make("Uploads", BlobAdapterFs("./var/uploads"));
 * await uploads.put("avatars/ada.png", new Uint8Array([1, 2]), { contentType: "image/png" });
 * ```
 * @module
 */
import * as fs from "node:fs/promises";
import { join } from "node:path";
import type { BlobBody, BlobHead, BlobHttpMetadata, BlobPutOptions, BlobStorageArgs } from "../../Storage/BlobStorage.ts";
import { listPage } from "../../_internal/storage/list.ts";
import * as Bytes from "../../../Bytes.ts";
import { Clock } from "../../../Async/index.ts";
import { Hash, SecureRandom } from "../../../Crypto/index.ts";
import { Hex, Json, Utf8 } from "../../../Encoding/index.ts";
import { isError } from "../../../Data/TaggedErrors.ts";

/**
 * Every callback except signed URLs.
 * @category types
 */
export type BlobAdapterFsArgs = Required<Omit<BlobStorageArgs, "uploadUrl" | "downloadUrl">>;

/**
 * Options for {@link BlobAdapterFs}.
 * @category configuration
 */
export interface BlobAdapterFsOptions {
  /** Source of `uploadedAt`. Defaults to `Clock.system`; pass `Clock.manual()` in tests. */
  readonly clock?: Pick<Clock.Clock, "now">;
}

const httpFields = ["contentType", "contentLanguage", "contentDisposition", "contentEncoding", "cacheControl", "expires"] as const;

const httpMetadata = (options: BlobPutOptions): BlobHttpMetadata =>
  Object.fromEntries(httpFields.filter(field => options[field] !== undefined).map(field => [field, options[field]]));

const code = (error: unknown) =>
  isError(error) && "code" in error ? (error as { code?: unknown }).code : undefined;

const missing = (error: unknown) => code(error) === "ENOENT";

const sha256Hex = async (data: string | Uint8Array) => (await Hash.digest(data)).map(Hex.encode).getOrThrow();

/** Strict UTF-8 and JSON: a corrupted header fails the read instead of yielding a bogus head. */
const parseHead = (bytes: Uint8Array) => Utf8.decode(bytes).flatMap(Json.parse).getOrThrow() as BlobHead;

function encode(head: BlobHead, body: Uint8Array): Uint8Array {
  const json = Utf8.encode(Json.stringify(head).getOrThrow());
  const file = new Uint8Array(4 + json.length + body.length);
  new DataView(file.buffer).setUint32(0, json.length);
  file.set(json, 4);
  file.set(body, 4 + json.length);
  return file;
}

function decode(file: Uint8Array): { head: BlobHead; body: Uint8Array } {
  const length = new DataView(file.buffer, file.byteOffset, file.byteLength).getUint32(0);
  const head = parseHead(file.subarray(4, 4 + length));
  return { head, body: file.slice(4 + length) };
}

/**
 * Create the adapter. `root` is created on first use. `Blob` bodies are read into memory before
 * writing, since the head (with the body's SHA-256 `etag`) precedes the body in the file.
 *
 * @category construction
 */
export function BlobAdapterFs(root: string, options: BlobAdapterFsOptions = {}): BlobAdapterFsArgs {
  const clock = options.clock ?? Clock.system;
  const now = () => clock.now().epochMilliseconds;
  const objects = join(root, "objects");
  const tmp = join(root, "tmp");
  let ready: Promise<unknown> | undefined;
  const setup = () => (ready ??= Promise.all([
    fs.mkdir(objects, { recursive: true }),
    fs.mkdir(tmp, { recursive: true }),
  ]).catch(error => { ready = undefined; throw error; }));

  const pathOf = async (key: string) => join(objects, await sha256Hex(key));

  const readHead = async (path: string): Promise<BlobHead | null> => {
    let handle: fs.FileHandle | undefined;
    try {
      handle = await fs.open(path, "r");
      const size = new Uint8Array(4);
      await handle.read(size, 0, 4, 0);
      const length = new DataView(size.buffer).getUint32(0);
      const json = new Uint8Array(length);
      await handle.read(json, 0, length, 4);
      return parseHead(json);
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    } finally {
      await handle?.close();
    }
  };

  /** Write the object to a temporary file, then let `commit` move it into place. */
  const stage = async <T>(key: string, input: BlobBody, putOptions: BlobPutOptions = {}, commit: (temp: string, head: BlobHead) => Promise<T>) => {
    await setup();
    const body = input instanceof Blob ? await Bytes.fromBlob(input).getOrThrow() : input;
    const head: BlobHead = {
      key,
      size: body.byteLength,
      metadata: { ...putOptions.metadata },
      uploadedAt: now(),
      etag: await sha256Hex(body),
      ...httpMetadata(putOptions),
    };
    const temp = join(tmp, SecureRandom.uuidV4().getOrThrow());
    await fs.writeFile(temp, encode(head, body));
    try {
      return await commit(temp, head);
    } finally {
      await fs.rm(temp, { force: true });
    }
  };

  return {
    put: (key, body, putOptions) => stage(key, body, putOptions, async (temp, head) => {
      await fs.rename(temp, await pathOf(key));
      return head;
    }),
    putIfAbsent: (key, body, putOptions) => stage(key, body, putOptions, async temp => {
      try {
        await fs.link(temp, await pathOf(key));
        return true;
      } catch (error) {
        if (code(error) === "EEXIST") return false;
        throw error;
      }
    }),
    get: async key => {
      try {
        const { head, body } = decode(new Uint8Array(await fs.readFile(await pathOf(key))));
        return { ...head, body };
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    head: async key => readHead(await pathOf(key)),
    delete: async key => {
      await fs.rm(await pathOf(key), { force: true });
    },
    list: async listOptions => {
      let names: string[];
      try {
        names = await fs.readdir(objects);
      } catch (error) {
        if (missing(error)) return listPage([], listOptions);
        throw error;
      }
      const heads = await Promise.all(names.map(name => readHead(join(objects, name))));
      return listPage(
        heads.flatMap(head => head ? [{ key: head.key, size: head.size, uploadedAt: head.uploadedAt, ...(head.etag ? { etag: head.etag } : {}) }] : []),
        listOptions,
      );
    },
  };
}
