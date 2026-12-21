import type { BlobStorageArgs } from "@d4ario0/stdx/Unstable";

/** Every callback except signed URLs. Only S3-style adapters can sign. */
export type BaseBlobArgs = Required<Omit<BlobStorageArgs, "uploadUrl" | "downloadUrl">>;
