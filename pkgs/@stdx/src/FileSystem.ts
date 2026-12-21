/**
 * The file system port: the {@link FileSystem} interface that runtime adapters implement,
 * {@link FileSystemError}, helpers that work over any adapter, and an in-memory adapter.
 *
 * Paths are `/`-separated strings. Adapters decide how relative paths resolve: the Node adapter
 * (`@d4ario0/stdx/Runtime/Node`) uses the working directory, {@link memory} uses its root.
 * Text is UTF-8. Every operation resolves to a `Result`; expected I/O failures are
 * `FileSystemError` values with a portable `reason` and the host's raw `code`.
 *
 * A {@link Location} names a backend and its root (`memory://`, `file:///var/app`, `./data`).
 * {@link open} turns one into a `FileSystem` using only the adapters the caller passes, so
 * unused backends stay out of the bundle.
 *
 * @example
 * ```ts
 * import { FileSystem } from "@d4ario0/stdx";
 *
 * const fs = FileSystem.memory({ "/config/app.json": '{"port":8080}' });
 * const text = await FileSystem.readText(fs, "/config/app.json"); // Ok('{"port":8080}')
 * await fs.appendFile("/logs/app.log", "ready\n"); // Err: NotFound, /logs does not exist
 *
 * // Pick the backend from config: "memory://", "file:///var/app" or "./data".
 * // import { NodeFileSystem } from "@d4ario0/stdx/Runtime/Node";
 * const open = (dataDir: string) => FileSystem.open(dataDir, {
 *   Memory: () => FileSystem.memory(),
 *   // File: ({ path }) => NodeFileSystem.at(path),
 * });
 * ```
 * @module
 */
import { AsyncResult, Result } from "./Result.ts";
import { TaggedError } from "./Data/TaggedErrors.ts";
import * as Utf8 from "./Encoding/Utf8.ts";
import * as Url from "./Url.ts";
import { taggedEnum, type TaggedEnum } from "./Data/TaggedEnum.ts";
import { segments } from "./_internal/fs/segments.ts";

/**
 * Portable failure categories. Adapters map host codes (`ENOENT`, `NotFoundError`) onto these.
 * @category errors
 */
export type FileSystemErrorReason =
  | "NotFound" | "AlreadyExists" | "NotADirectory" | "IsADirectory" | "NotEmpty"
  | "PermissionDenied" | "Unknown";

/**
 * The operations of {@link FileSystem}, as reported in {@link FileSystemError}.
 * @category errors
 */
export type Operation =
  | "readFile" | "writeFile" | "appendFile" | "makeDirectory" | "readDirectory" | "stat" | "remove";

/**
 * A failed file system operation. `code` is the host's own code when there is one,
 * such as `"ENOENT"` in Node.
 * @category errors
 */
export class FileSystemError extends /* @__PURE__ */ TaggedError("FileSystem.Error")<{
  reason: FileSystemErrorReason;
  operation: Operation;
  path: string;
  code?: string;
  message: string;
  cause?: unknown;
}> {}

/**
 * Build a {@link FileSystemError} with a standard message. For adapter authors.
 * @category errors
 */
export function fileSystemError(
  reason: FileSystemErrorReason,
  operation: Operation,
  path: string,
  options?: { code?: string; cause?: unknown },
): FileSystemError {
  const { code, cause } = options ?? {};
  return new FileSystemError({
    reason, operation, path, code, cause,
    message: `${reason}: FileSystem.${operation} (${path}${code ? " " + code : ""})`,
  });
}

/** Metadata returned by {@link FileSystem.stat}. Symbolic links are followed. */
export interface FileInfo {
  readonly type: "file" | "directory" | "other";
  /** Size in bytes. Directory sizes are adapter-specific. */
  readonly size: number;
  readonly modified: Date;
}

/** Options for {@link FileSystem.writeFile}. */
export interface WriteOptions {
  /** Fail with `AlreadyExists` instead of replacing an existing file. */
  readonly exclusive?: boolean;
  /** POSIX permissions for a newly created file. Adapters without permissions ignore it. */
  readonly mode?: number;
}

/**
 * File access as a port. Parent directories are never created implicitly, except by
 * `makeDirectory`. Writes accept bytes or text, which is encoded as UTF-8.
 */
export interface FileSystem {
  /** Read a whole file. The returned bytes are not shared with the adapter. */
  readFile(path: string): AsyncResult<Uint8Array, FileSystemError>;
  /** Create or replace a file. */
  writeFile(path: string, data: string | Uint8Array, options?: WriteOptions): AsyncResult<void, FileSystemError>;
  /** Append to a file, creating it if absent. No separator is added. */
  appendFile(path: string, data: string | Uint8Array, options?: Pick<WriteOptions, "mode">): AsyncResult<void, FileSystemError>;
  /** Create a directory and any missing parents. An existing directory is not an error. */
  makeDirectory(path: string): AsyncResult<void, FileSystemError>;
  /** Names of a directory's direct children, in an unspecified order. */
  readDirectory(path: string): AsyncResult<string[], FileSystemError>;
  stat(path: string): AsyncResult<FileInfo, FileSystemError>;
  /** Remove a file or an empty directory. `recursive` also removes a directory's contents. */
  remove(path: string, options?: { readonly recursive?: boolean }): AsyncResult<void, FileSystemError>;
}

/**
 * Read a whole file as strict UTF-8. Malformed bytes return `Utf8.DecodeError` rather than
 * being replaced with U+FFFD.
 * @category reading
 */
export const readText = /* @__PURE__ */ Result.fn(async function* readText(fs: FileSystem, path: string) {
  const bytes = yield* fs.readFile(path);
  return yield* Utf8.decode(bytes);
});

/**
 * Whether a path exists. A missing path or a missing parent is `Ok(false)`; permission errors
 * and other failures stay errors, since they do not mean "absent".
 * @category metadata
 */
export const exists = /* @__PURE__ */ Result.fn(async function* exists(fs: FileSystem, path: string) {
  const info = await fs.stat(path);
  if (info.ok) return true;
  if (info.error.reason === "NotFound" || info.error.reason === "NotADirectory") return false;
  return yield* Result.error(info.error);
});

type Entry =
  | { readonly kind: "file"; data: Uint8Array; modified: Date }
  | { readonly kind: "directory"; readonly entries: Map<string, Entry>; modified: Date };

const bytesOf = (data: string | Uint8Array) => typeof data === "string" ? Utf8.encode(data) : data.slice();

const later = <T>(result: Result<T, FileSystemError>): AsyncResult<T, FileSystemError> =>
  result.ok ? AsyncResult.ok(result.value) : AsyncResult.error(result.error);

/**
 * An in-memory adapter for tests and ephemeral storage. Relative paths resolve from `/`, and
 * `..` never leaves the root. `files` seeds file contents; their parent directories are created.
 * `mode` is ignored.
 * @category adapters
 */
export function memory(files: Readonly<Record<string, string | Uint8Array>> = {}): FileSystem {
  const root: Entry = { kind: "directory", entries: new Map(), modified: new Date() };

  /** Walk to the parent of `path`. Fails when a component is missing or is a file. */
  const parent = (operation: Operation, path: string) => {
    const parts = segments(path);
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      const next = dir.entries.get(part);
      if (!next) return Result.error(fileSystemError("NotFound", operation, path));
      if (next.kind !== "directory") return Result.error(fileSystemError("NotADirectory", operation, path));
      dir = next;
    }
    return Result.ok({ dir, name: parts.at(-1) });
  };

  const lookup = (operation: Operation, path: string): Result<Entry, FileSystemError> => {
    const found = parent(operation, path);
    if (!found.ok) return found;
    const { dir, name } = found.value;
    if (name === undefined) return Result.ok(root);
    const entry = dir.entries.get(name);
    return entry ? Result.ok(entry) : Result.error(fileSystemError("NotFound", operation, path));
  };

  const write = (operation: "writeFile" | "appendFile", path: string, data: string | Uint8Array, exclusive: boolean) => {
    const found = parent(operation, path);
    if (!found.ok) return found;
    const { dir, name } = found.value;
    if (name === undefined) return Result.error(fileSystemError("IsADirectory", operation, path));
    const existing = dir.entries.get(name);
    if (existing?.kind === "directory") return Result.error(fileSystemError("IsADirectory", operation, path));
    if (existing && exclusive) return Result.error(fileSystemError("AlreadyExists", operation, path));
    const now = new Date();
    const bytes = bytesOf(data);
    if (existing && operation === "appendFile") {
      const merged = new Uint8Array(existing.data.length + bytes.length);
      merged.set(existing.data);
      merged.set(bytes, existing.data.length);
      existing.data = merged;
      existing.modified = now;
    } else {
      dir.entries.set(name, { kind: "file", data: bytes, modified: now });
      dir.modified = now;
    }
    return Result.ok(undefined);
  };

  const makeDirectory = (path: string): Result<void, FileSystemError> => {
    let dir = root;
    const parts = segments(path);
    for (const [i, part] of parts.entries()) {
      const next = dir.entries.get(part);
      if (next?.kind === "file") {
        return Result.error(fileSystemError(i === parts.length - 1 ? "AlreadyExists" : "NotADirectory", "makeDirectory", path));
      }
      if (next) { dir = next; continue; }
      const created: Entry = { kind: "directory", entries: new Map(), modified: new Date() };
      dir.entries.set(part, created);
      dir.modified = created.modified;
      dir = created;
    }
    return Result.ok(undefined);
  };

  for (const [path, data] of Object.entries(files)) {
    makeDirectory(segments(path).slice(0, -1).join("/")).getOrThrow();
    write("writeFile", path, data, false).getOrThrow();
  }

  return {
    readFile: path => later(lookup("readFile", path).flatMap(entry =>
      entry.kind === "file"
        ? Result.ok(entry.data.slice())
        : Result.error(fileSystemError("IsADirectory", "readFile", path)))),
    writeFile: (path, data, options) => later(write("writeFile", path, data, options?.exclusive === true)),
    appendFile: (path, data) => later(write("appendFile", path, data, false)),
    makeDirectory: path => later(makeDirectory(path)),
    readDirectory: path => later(lookup("readDirectory", path).flatMap(entry =>
      entry.kind === "directory"
        ? Result.ok([...entry.entries.keys()])
        : Result.error(fileSystemError("NotADirectory", "readDirectory", path)))),
    stat: path => later(lookup("stat", path).map((entry): FileInfo => ({
      type: entry.kind,
      size: entry.kind === "file" ? entry.data.length : 0,
      modified: new Date(entry.modified),
    }))),
    remove: (path, options) => later(parent("remove", path).flatMap(({ dir, name }) => {
      if (name === undefined) return Result.error(fileSystemError("PermissionDenied", "remove", path));
      const entry = dir.entries.get(name);
      if (!entry) return Result.error(fileSystemError("NotFound", "remove", path));
      if (entry.kind === "directory" && entry.entries.size > 0 && !options?.recursive) {
        return Result.error(fileSystemError("NotEmpty", "remove", path));
      }
      dir.entries.delete(name);
      dir.modified = new Date();
      return Result.ok(undefined);
    })),
  };
}

/**
 * Where a file system lives. `Memory` is ephemeral; `File` is a host directory, used as the root.
 * Build one with the variant constructors or parse a URI with {@link Location.parse}.
 *
 * @category locations
 */
export type Location = TaggedEnum<{
  Memory: {};
  File: { path: string };
}>;

/**
 * The input is not a valid location: empty, a malformed URI or an unconvertible `file:` URL.
 * @category errors
 */
export class InvalidLocation extends /* @__PURE__ */ TaggedError("FileSystem.InvalidLocation")<{
  input: string;
  message: string;
  cause?: unknown;
}> {}

/**
 * The URI scheme has no {@link Location} variant.
 * @category errors
 */
export class UnsupportedScheme extends /* @__PURE__ */ TaggedError("FileSystem.UnsupportedScheme")<{
  input: string;
  scheme: string;
  message: string;
}> {}

/**
 * {@link open} received no adapter for the location's variant.
 * @category errors
 */
export class UnsupportedLocation extends /* @__PURE__ */ TaggedError("FileSystem.UnsupportedLocation")<{
  location: Location;
  message: string;
}> {}

const variants = /* @__PURE__ */ taggedEnum<Location>();

// Two or more characters, so a Windows drive (`C:\data`) reads as a path, not a scheme.
const schemePattern = /^([a-z][a-z0-9+.-]+):/i;

const parseLocation = /* @__PURE__ */ Result.fn(function* parse(input: string, options: Url.FilePathOptions = {}) {
  const scheme = schemePattern.exec(input)?.[1]?.toLowerCase();
  if (scheme === undefined) {
    if (input === "") return yield* Result.error(new InvalidLocation({ input, message: "Location is empty" }));
    return variants.File({ path: input });
  }
  if (scheme === "memory") {
    if (!/^memory:(\/\/)?$/i.test(input)) {
      return yield* Result.error(new InvalidLocation({ input, message: "memory: takes no host or path" }));
    }
    return variants.Memory();
  }
  if (scheme === "file") {
    const path = Url.toFilePath(input, options);
    if (!path.ok) return yield* Result.error(new InvalidLocation({ input, message: path.error.message, cause: path.error }));
    return variants.File({ path: path.value });
  }
  return yield* Result.error(new UnsupportedScheme({ input, scheme, message: `No location for scheme ${scheme}:` }));
});

const formatLocation = (location: Location): string => {
  if (location._tag === "Memory") return "memory://";
  const windows = /^[A-Za-z]:[\\/]|^\\\\/.test(location.path);
  if (!windows && !location.path.startsWith("/")) return location.path;
  return Url.fromFilePath(location.path, { windows }).map(url => url.href).getOrNull() ?? location.path;
};

/**
 * Constructors, guards and matching for {@link Location}, plus URI conversion.
 *
 * - `parse("memory://")` is `Memory`.
 * - `parse("file:///var/app")` is `File` with a decoded native path. Pass `{ windows: true }` on
 *   Windows hosts.
 * - A string without a scheme is a `File` path, kept as written (relative paths stay relative).
 *   Prefix `./` when a relative path contains a colon.
 * - `format` is the inverse: absolute paths become `file:` URLs, relative paths stay as they are.
 *
 * @example
 * ```ts
 * FileSystem.Location.parse("file:///var/my%20app"); // Ok(File { path: "/var/my app" })
 * FileSystem.Location.format(FileSystem.Location.File({ path: "/var/my app" })); // "file:///var/my%20app"
 * ```
 * @category locations
 */
export const Location = /* @__PURE__ */ (() => ({
  Memory: variants.Memory,
  File: variants.File,
  $is: variants.$is,
  $match: variants.$match,
  parse: parseLocation,
  format: formatLocation,
}))();

/**
 * One factory per {@link Location} variant. Each receives only its own variant.
 * @category locations
 */
export type Adapters = {
  readonly [K in Location["_tag"]]?: (location: Extract<Location, { readonly _tag: K }>) => FileSystem;
};

/**
 * Create a `FileSystem` for a location, parsing it first if it is a string. Only the adapters
 * passed in are reachable, so a bundle carries just the backends the caller chose.
 *
 * @returns The adapter's file system, `UnsupportedLocation` when `adapters` has no factory for the
 * variant, or a parse failure for strings.
 * @category locations
 */
export const open = /* @__PURE__ */ Result.fn(function* open(location: Location | string, adapters: Adapters) {
  const resolved: Location = typeof location === "string" ? yield* parseLocation(location) : location;
  const make = adapters[resolved._tag] as ((location: Location) => FileSystem) | undefined;
  if (!make) {
    return yield* Result.error(new UnsupportedLocation({
      location: resolved, message: `No adapter for ${formatLocation(resolved)} (${resolved._tag})`,
    }));
  }
  return make(resolved);
});
