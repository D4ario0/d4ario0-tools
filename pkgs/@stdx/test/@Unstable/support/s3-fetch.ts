import type { AwsClient } from "aws4fetch";
import { Clock } from "@d4ario0/stdx/async";
import type { BlobHead, BlobListEntry, BlobPutOptions, BlobStorageArgs } from "@d4ario0/stdx/unstable";

const entities: Record<string, string> = { "&quot;": '"', "&apos;": "'", "&lt;": "<", "&gt;": ">", "&amp;": "&" };
const unescapeXml = (text: string) => text.replace(/&(quot|apos|lt|gt|amp);/g, match => entities[match]!);
const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1];
const tags = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g"))].map(m => m[1]!);

const defined = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

const headers = (options: BlobPutOptions = {}): Record<string, string> => ({
  ...(defined({
    "content-type": options.contentType,
    "content-language": options.contentLanguage,
    "content-disposition": options.contentDisposition,
    "content-encoding": options.contentEncoding,
    "cache-control": options.cacheControl,
    expires: options.expires === undefined ? undefined : new Date(options.expires).toUTCString(),
  }) as Record<string, string>),
  ...Object.fromEntries(Object.entries(options.metadata ?? {}).map(([k, v]) => [`x-amz-meta-${k}`, v])),
});

const toHead = (key: string, response: Response, size = Number(response.headers.get("content-length"))): BlobHead => {
  const h = response.headers;
  const metadata: Record<string, string> = {};
  for (const [name, value] of h) if (name.startsWith("x-amz-meta-")) metadata[name.slice("x-amz-meta-".length)] = value;
  const expires = h.get("expires");
  return {
    key,
    size,
    uploadedAt: Date.parse(h.get("last-modified")!),
    metadata,
    ...defined({
      etag: h.get("etag")?.replaceAll('"', ""),
      contentType: h.get("content-type") ?? undefined,
      contentLanguage: h.get("content-language") ?? undefined,
      contentDisposition: h.get("content-disposition") ?? undefined,
      contentEncoding: h.get("content-encoding") ?? undefined,
      cacheControl: h.get("cache-control") ?? undefined,
      expires: expires ? Date.parse(expires) : undefined,
    }),
  };
};

/**
 * Adapter over the S3 API with `aws4fetch`. `bucketUrl` is the bucket endpoint without a trailing slash,
 * for example `https://<account>.r2.cloudflarestorage.com/<bucket>`. User metadata comes back with
 * lowercase keys because S3 returns it as HTTP headers.
 */
export function s3FetchAdapter(client: AwsClient, bucketUrl: string): Required<BlobStorageArgs> {
  const url = (key: string) => `${bucketUrl}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const fail = async (operation: string, response: Response): Promise<never> => {
    throw new Error(`S3 ${operation} failed with ${response.status}: ${(await response.text()).slice(0, 200)}`);
  };

  // Presigned URLs sign the query string. `allHeaders` puts `content-type` in the signature.
  const sign = async (key: string, method: "GET" | "PUT", expiresIn: number, signedHeaders: Record<string, string> = {}) => {
    if (expiresIn > 604_800) throw new RangeError("S3 and R2 presigned URLs last at most 7 days");
    const request = new Request(`${url(key)}?X-Amz-Expires=${expiresIn}`, { method, headers: signedHeaders });
    const signed = await client.sign(request, { aws: { signQuery: true, allHeaders: true } });
    return { url: signed.url, method, headers: signedHeaders, expiresAt: Clock.now().epochMilliseconds + expiresIn * 1000 };
  };

  const head = async (key: string): Promise<BlobHead | null> => {
    const response = await client.fetch(url(key), { method: "HEAD" });
    if (response.status === 404) return null;
    if (!response.ok) return fail("head", response);
    return toHead(key, response);
  };
  const put = async (key: string, body: Uint8Array | Blob, options?: BlobPutOptions, extra: Record<string, string> = {}) => {
    // aws4fetch hashes the payload, so hand it bytes.
    const bytes = body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : body.slice();
    const response = await client.fetch(url(key), { method: "PUT", body: bytes, headers: { ...headers(options), ...extra } });
    return response;
  };

  return {
    uploadUrl: (key, { expiresIn, contentType }) =>
      sign(key, "PUT", expiresIn, contentType === undefined ? {} : { "content-type": contentType }),
    downloadUrl: (key, { expiresIn }) => sign(key, "GET", expiresIn),
    head,
    put: async (key, body, options) => {
      const response = await put(key, body, options);
      if (!response.ok) return fail("put", response);
      return (await head(key))!;
    },
    putIfAbsent: async (key, body, options) => {
      const response = await put(key, body, options, { "if-none-match": "*" });
      if (response.status === 412) return false;
      if (!response.ok) return fail("putIfAbsent", response);
      return true;
    },
    get: async key => {
      const response = await client.fetch(url(key));
      if (response.status === 404) return null;
      if (!response.ok) return fail("get", response);
      const body = new Uint8Array(await response.arrayBuffer());
      return { ...toHead(key, response, body.byteLength), body };
    },
    delete: async key => {
      const response = await client.fetch(url(key), { method: "DELETE" });
      if (!response.ok && response.status !== 404) await fail("delete", response);
    },
    list: async (options = {}) => {
      const query = new URLSearchParams({ "list-type": "2" });
      if (options.prefix) query.set("prefix", options.prefix);
      if (options.delimiter) query.set("delimiter", options.delimiter);
      if (options.limit !== undefined) query.set("max-keys", String(options.limit));
      if (options.cursor !== undefined) query.set("continuation-token", options.cursor);
      const response = await client.fetch(`${bucketUrl}?${query}`);
      if (!response.ok) return fail("list", response);
      const xml = await response.text();
      const objects: BlobListEntry[] = tags(xml, "Contents").map(item => ({
        key: unescapeXml(tag(item, "Key")!),
        size: Number(tag(item, "Size")),
        uploadedAt: Date.parse(tag(item, "LastModified")!),
        etag: unescapeXml(tag(item, "ETag")!).replaceAll('"', ""),
      }));
      const token = tag(xml, "NextContinuationToken");
      return {
        objects,
        ...(options.delimiter
          ? { prefixes: tags(xml, "CommonPrefixes").map(item => unescapeXml(tag(item, "Prefix")!)) }
          : {}),
        ...(tag(xml, "IsTruncated") === "true" && token !== undefined ? { cursor: unescapeXml(token) } : {}),
      };
    },
  };
}
