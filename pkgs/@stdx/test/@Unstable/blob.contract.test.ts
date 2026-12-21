import { afterAll, beforeAll, describe, it } from "vite-plus/test";
import { compatibilityDate } from "./support/compat.ts";
import { Clock } from "@d4ario0/stdx/Async";
import assert from "node:assert/strict";
import { AwsClient } from "aws4fetch";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { BlobStorage, InvalidTtlError, MemoryBlobAdapter, NotPresentError, type BlobStorageArgs } from "@d4ario0/stdx/Unstable";
import type { R2Bucket } from "@cloudflare/workers-types";
import { BlobAdapterR2 } from "@d4ario0/stdx/Unstable/Runtime/Cloudflare";
import { BlobAdapterFs } from "@d4ario0/stdx/Unstable/Runtime/Node";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BaseBlobArgs } from "./support/types.ts";
import { s3FetchAdapter } from "./support/s3-fetch.ts";

type Setup = () => Promise<{ args: BaseBlobArgs; dispose?: () => Promise<void> }>;

const bytes = (...values: number[]) => new Uint8Array(values);

/** The behavior every blob adapter must have to back `BlobStorage.make`. */
function blobContract(name: string, setup: Setup, options: { skip?: boolean } = {}) {
  describe.skipIf(!!options.skip)(`BlobStorage over ${name}`, () => {
    let store: BlobStorage<string, BaseBlobArgs>;
    let dispose: (() => Promise<void>) | undefined;
    // Stores may share a bucket across tests, so every test works under its own prefix.
    const prefix = () => `contract/${crypto.randomUUID()}/`;

    beforeAll(async () => {
      const ready = await setup();
      store = BlobStorage.make(name, ready.args);
      dispose = ready.dispose;
    });
    afterAll(async () => dispose?.());

    it("round-trips the body, HTTP metadata and user metadata", async () => {
      const key = `${prefix()}file`;
      const put = {
        contentType: "text/plain",
        contentLanguage: "en",
        contentDisposition: "attachment",
        contentEncoding: "gzip",
        cacheControl: "max-age=60",
        expires: 5_000,
        // Lowercase keys: S3 returns user metadata as HTTP headers, so case does not survive.
        metadata: { claveacceso: "abc" },
      };
      (await store.put(key, bytes(1, 2, 3), put)).getOrThrow();
      const head = (await store.head(key)).getOrThrow();
      const got = (await store.get(key)).getOrThrow();
      for (const result of [head, got]) {
        assert.equal(result.key, key);
        assert.equal(result.size, 3);
        assert.equal(typeof result.uploadedAt, "number");
        assert.equal(typeof result.etag, "string");
        assert.deepEqual({ ...result.metadata }, put.metadata);
        for (const field of ["contentType", "contentLanguage", "contentDisposition", "contentEncoding", "cacheControl", "expires"] as const) {
          assert.equal(result[field], put[field], field);
        }
      }
      assert.deepEqual(got.body, bytes(1, 2, 3));
    });

    it("accepts Blob bodies and takes their type when contentType is absent", async () => {
      const key = `${prefix()}blob`;
      assert.equal((await store.put(key, new Blob([bytes(4, 5, 6)], { type: "image/png" }))).getOrThrow().size, 3);
      const got = (await store.get(key)).getOrThrow();
      assert.deepEqual(got.body, bytes(4, 5, 6));
      assert.equal(got.contentType, "image/png");

      const explicit = `${prefix()}explicit`;
      (await store.put(explicit, new Blob([bytes(1)], { type: "image/png" }), { contentType: "application/octet-stream" })).getOrThrow();
      assert.equal((await store.head(explicit)).getOrThrow().contentType, "application/octet-stream");

      const untyped = `${prefix()}untyped`;
      assert.equal((await store.putIfAbsent(untyped, new Blob([bytes(7)]))).getOrThrow(), true);
      assert.equal((await store.putIfAbsent(untyped, new Blob([bytes(8)]))).getOrThrow(), false);
      const kept = (await store.get(untyped)).getOrThrow();
      assert.deepEqual(kept.body, bytes(7));
    });

    it("fails with NotPresentError for a missing key and exists is false", async () => {
      const key = `${prefix()}missing`;
      for (const result of [await store.get(key), await store.head(key)]) {
        assert.ok(!result.ok && result.error instanceof NotPresentError);
      }
      assert.equal((await store.exists(key)).getOrThrow(), false);
    });

    it("put replaces the object and changes the etag", async () => {
      const key = `${prefix()}file`;
      const first = (await store.put(key, bytes(1))).getOrThrow();
      const second = (await store.put(key, bytes(2))).getOrThrow();
      assert.notEqual(first.etag, second.etag);
      assert.deepEqual((await store.get(key)).getOrThrow().body, bytes(2));
    });

    it("putIfAbsent keeps the first write and reports the loss", async () => {
      const key = `${prefix()}file`;
      assert.equal((await store.putIfAbsent(key, bytes(1), { metadata: { n: "first" } })).getOrThrow(), true);
      assert.equal((await store.putIfAbsent(key, bytes(2), { metadata: { n: "second" } })).getOrThrow(), false);
      const got = (await store.get(key)).getOrThrow();
      assert.deepEqual(got.body, bytes(1));
      assert.deepEqual({ ...got.metadata }, { n: "first" });
    });

    it("lets exactly one of two racing putIfAbsent writers win", async () => {
      const key = `${prefix()}file`;
      const results = await Promise.all([store.putIfAbsent(key, bytes(1)), store.putIfAbsent(key, bytes(2))]);
      assert.equal(results.filter(result => result.getOrThrow()).length, 1);
    });

    it("deletes, and deleting a missing key succeeds", async () => {
      const key = `${prefix()}file`;
      (await store.put(key, bytes(1))).getOrThrow();
      (await store.delete(key)).getOrThrow();
      assert.equal((await store.exists(key)).getOrThrow(), false);
      (await store.delete(key)).getOrThrow();
    });

    it("lists by prefix, groups by delimiter and pages with a cursor", async () => {
      const p = prefix();
      for (const key of ["a-1", "a/1", "a/2", "b"]) (await store.put(p + key, bytes(1))).getOrThrow();

      const flat = (await store.list({ prefix: p })).getOrThrow();
      assert.deepEqual(flat.objects.map(o => o.key), ["a-1", "a/1", "a/2", "b"].map(key => p + key));
      assert.equal(flat.prefixes, undefined);
      assert.equal(flat.cursor, undefined);
      assert.ok(flat.objects.every(o => o.size === 1 && typeof o.uploadedAt === "number"));

      const grouped = (await store.list({ prefix: p, delimiter: "/" })).getOrThrow();
      assert.deepEqual(grouped.objects.map(o => o.key), [p + "a-1", p + "b"]);
      assert.deepEqual(grouped.prefixes, [p + "a/"]);

      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = (await store.list({ prefix: p, delimiter: "/", limit: 1, ...(cursor === undefined ? {} : { cursor }) })).getOrThrow();
        seen.push(...page.objects.map(o => o.key), ...(page.prefixes ?? []));
        cursor = page.cursor;
      } while (cursor !== undefined);
      assert.deepEqual([...seen].sort(), [p + "a-1", p + "a/", p + "b"]);
    });
  });
}

/** Signed URLs, for adapters that can sign. A client uploads and downloads with plain `fetch`. */
function signedUrlContract(name: string, setup: () => Promise<Required<BlobStorageArgs>>, options: { skip?: boolean } = {}) {
  describe.skipIf(!!options.skip)(`BlobStorage signed URLs over ${name}`, () => {
    let store: BlobStorage<string, Required<BlobStorageArgs>>;
    beforeAll(async () => {
      store = BlobStorage.make(name, await setup());
    });
    const key = () => `contract/${crypto.randomUUID()}/file`;

    it("uploads through an upload URL and reads the object back", async () => {
      const k = key();
      const signed = (await store.uploadUrl(k, { expiresIn: 60, contentType: "text/plain" })).getOrThrow();
      assert.equal(signed.method, "PUT");
      assert.ok(signed.expiresAt > Clock.now().epochMilliseconds);
      const response = await fetch(signed.url, { method: "PUT", headers: signed.headers, body: bytes(1, 2, 3) });
      assert.equal(response.status, 200);
      const got = (await store.get(k)).getOrThrow();
      assert.deepEqual(got.body, bytes(1, 2, 3));
      assert.equal(got.contentType, "text/plain");
    });

    it("rejects an upload with a different content type", async () => {
      const k = key();
      const signed = (await store.uploadUrl(k, { expiresIn: 60, contentType: "text/plain" })).getOrThrow();
      const response = await fetch(signed.url, { method: "PUT", headers: { "content-type": "image/png" }, body: bytes(1) });
      assert.equal(response.status, 403);
      assert.equal((await store.exists(k)).getOrThrow(), false);
    });

    it("downloads through a download URL, and the URL works for GET only", async () => {
      const k = key();
      (await store.put(k, bytes(4, 5))).getOrThrow();
      const signed = (await store.downloadUrl(k, { expiresIn: 60 })).getOrThrow();
      assert.equal(signed.method, "GET");
      const response = await fetch(signed.url);
      assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes(4, 5));
      assert.equal((await fetch(signed.url, { method: "PUT", body: bytes(9) })).status, 403);
    });

    it("rejects an expiresIn that is not a positive integer before signing", async () => {
      for (const expiresIn of [0, -1, 1.5, Number.NaN]) {
        const result = await store.uploadUrl(key(), { expiresIn });
        assert.ok(!result.ok && result.error instanceof InvalidTtlError, String(expiresIn));
      }
    });
  });
}

blobContract("MemoryBlobAdapter", async () => ({ args: MemoryBlobAdapter() }));

describe("BlobAdapterFs specifics", () => {
  it("keeps case-distinct and over-long keys apart and leaves no temporary files", async () => {
    const root = await mkdtemp(join(tmpdir(), "blob-fs-"));
    try {
      const store = BlobStorage.make("Fs", BlobAdapterFs(root));
      const long = "k/".repeat(400);
      for (const [key, value] of [["Report", 1], ["report", 2], [long, 3]] as const) {
        (await store.put(key, bytes(value))).getOrThrow();
      }
      assert.deepEqual((await store.get("Report")).getOrThrow().body, bytes(1));
      assert.deepEqual((await store.get("report")).getOrThrow().body, bytes(2));
      assert.equal((await store.head(long)).getOrThrow().key, long);
      assert.equal((await store.putIfAbsent("report", bytes(9))).getOrThrow(), false);
      assert.deepEqual(await readdir(join(root, "tmp")), []);
      assert.equal((await readdir(join(root, "objects"))).length, 3);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

blobContract("BlobAdapterFs", async () => {
  const root = await mkdtemp(join(tmpdir(), "blob-fs-"));
  return { args: BlobAdapterFs(join(root, "store")), dispose: () => rm(root, { recursive: true, force: true }) };
});

// Miniflare simulates R2 locally, including its S3 endpoint. It is not the real service.
const bucketName = "contract-bucket";
const credentials = { accessKeyId: "test-access-key", secretAccessKey: "test-secret-key" };
let miniflare: Promise<{ mf: Miniflare; origin: string }> | undefined;
const local = () =>
  (miniflare ??= (async () => {
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: "export default { fetch: () => new Response('ok') }",
        compatibilityDate,
        r2Buckets: { BUCKET: { id: bucketName, s3Credentials: credentials } },
      }),
    );
    return { mf, origin: (await mf.ready).origin };
  })());
afterAll(async () => (await miniflare)?.mf.dispose());

blobContract("an R2 binding (Miniflare)", async () => {
  const { mf } = await local();
  const bucket = (await mf.getR2Bucket("BUCKET")) as unknown as R2Bucket;
  return { args: BlobAdapterR2(bucket) };
});

blobContract("the S3 API via aws4fetch (Miniflare)", async () => {
  const { origin } = await local();
  const client = new AwsClient({ ...credentials, service: "s3", region: "auto" });
  return { args: s3FetchAdapter(client, `${origin}/cdn-cgi/local/r2/s3/${bucketName}`) };
});

signedUrlContract("the S3 API via aws4fetch (Miniflare)", async () => {
  const { origin } = await local();
  const client = new AwsClient({ ...credentials, service: "s3", region: "auto" });
  return s3FetchAdapter(client, `${origin}/cdn-cgi/local/r2/s3/${bucketName}`);
});

// Real R2 or any S3-compatible bucket, for example R2_S3_URL=https://<account>.r2.cloudflarestorage.com/<bucket>.
const { R2_S3_URL, R2_S3_ACCESS_KEY_ID, R2_S3_SECRET_ACCESS_KEY } = process.env;
blobContract(
  "the S3 API via aws4fetch (real bucket)",
  async () => {
    const client = new AwsClient({
      accessKeyId: R2_S3_ACCESS_KEY_ID!,
      secretAccessKey: R2_S3_SECRET_ACCESS_KEY!,
      service: "s3",
      region: "auto",
    });
    return { args: s3FetchAdapter(client, R2_S3_URL!) };
  },
  { skip: !(R2_S3_URL && R2_S3_ACCESS_KEY_ID && R2_S3_SECRET_ACCESS_KEY) },
);

signedUrlContract(
  "the S3 API via aws4fetch (real bucket)",
  async () => {
    const client = new AwsClient({
      accessKeyId: R2_S3_ACCESS_KEY_ID!,
      secretAccessKey: R2_S3_SECRET_ACCESS_KEY!,
      service: "s3",
      region: "auto",
    });
    return s3FetchAdapter(client, R2_S3_URL!);
  },
  { skip: !(R2_S3_URL && R2_S3_ACCESS_KEY_ID && R2_S3_SECRET_ACCESS_KEY) },
);
