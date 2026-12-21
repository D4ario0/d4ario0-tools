/**
 * The Node implementation of the `@d4ario0/stdx` `FileSystem` port, on `node:fs/promises`. Also works in Bun
 * and Deno. Relative paths resolve from the working directory; {@link NodeFileSystem.at} scopes
 * every path to a root directory instead.
 *
 * @example
 * ```ts
 * import { FileSystem } from "@d4ario0/stdx";
 * import { NodeFileSystem } from "@d4ario0/stdx/Runtime/Node";
 *
 * const text = await FileSystem.readText(NodeFileSystem, "notes.txt");
 * if (!text.ok && text.error._tag === "FileSystem.Error" && text.error.reason === "NotFound") {
 *   await NodeFileSystem.writeFile("notes.txt", "first note\n", { exclusive: true });
 * }
 * ```
 * @module
 */
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { platform } from "node:process";
import { Result, type AsyncResult } from "../../Result.ts";
import { segments } from "../../_internal/fs/segments.ts";
import {
  fileSystemError, type FileInfo, type FileSystem, type FileSystemError, type FileSystemErrorReason, type Operation,
} from "../../FileSystem.ts";
import { isError } from "../../Data/TaggedErrors.ts";

const reasons: Record<string, FileSystemErrorReason> = {
  ENOENT: "NotFound",
  EEXIST: "AlreadyExists",
  ENOTDIR: "NotADirectory",
  EISDIR: "IsADirectory",
  ENOTEMPTY: "NotEmpty",
  EACCES: "PermissionDenied",
  EPERM: "PermissionDenied",
};

const io = <T>(operation: Operation, path: string, run: () => Promise<T>): AsyncResult<T, FileSystemError> =>
  Result.try(run, cause => {
    const code = isError(cause) && "code" in cause && typeof cause.code === "string" ? cause.code : undefined;
    return fileSystemError((code && reasons[code]) || "Unknown", operation, path, { code, cause });
  });

const host: FileSystem = {
  readFile: path => io("readFile", path, async () => new Uint8Array(await fs.readFile(path))),
  writeFile: (path, data, options) => io("writeFile", path, () =>
    fs.writeFile(path, data, { flag: options?.exclusive ? "wx" : "w", mode: options?.mode })),
  appendFile: (path, data, options) => io("appendFile", path, () => fs.appendFile(path, data, { mode: options?.mode })),
  makeDirectory: path => io("makeDirectory", path, async () => { await fs.mkdir(path, { recursive: true }); }),
  readDirectory: path => io("readDirectory", path, () => fs.readdir(path)),
  stat: path => io("stat", path, async (): Promise<FileInfo> => {
    const info = await fs.stat(path);
    return {
      type: info.isFile() ? "file" : info.isDirectory() ? "directory" : "other",
      size: info.size,
      modified: info.mtime,
    };
  }),
  remove: (path, options) => io("remove", path, async () => {
    const info = await fs.lstat(path);
    if (!info.isDirectory()) await fs.unlink(path);
    else if (options?.recursive) await fs.rm(path, { recursive: true });
    else await fs.rmdir(path);
  }),
};

const separator = platform === "win32" ? /[\\/]/ : "/";

/**
 * A `FileSystem` rooted at `root`, with the same path rules as `FileSystem.memory`: absolute and
 * relative paths both resolve from the root, and `..` stops there. On Windows `\` also separates.
 * Errors report the caller's path, not the host path. Symbolic links inside the root are
 * followed, so this confines path strings, not the process.
 */
function at(root: string): FileSystem {
  const inside = (path: string) => join(root, ...segments(path, separator));
  const caller = (path: string) => (error: FileSystemError) =>
    fileSystemError(error.reason, error.operation, path, { code: error.code, cause: error.cause });
  return {
    readFile: path => host.readFile(inside(path)).mapError(caller(path)),
    writeFile: (path, data, options) => host.writeFile(inside(path), data, options).mapError(caller(path)),
    appendFile: (path, data, options) => host.appendFile(inside(path), data, options).mapError(caller(path)),
    makeDirectory: path => host.makeDirectory(inside(path)).mapError(caller(path)),
    readDirectory: path => host.readDirectory(inside(path)).mapError(caller(path)),
    stat: path => host.stat(inside(path)).mapError(caller(path)),
    remove: (path, options) => host.remove(inside(path), options).mapError(caller(path)),
  };
}

/**
 * `FileSystem` backed by `node:fs/promises`. `mode` is applied to new files, subject to the umask.
 * Use it with native paths directly, or call `at(root)` for a rooted instance, which is what
 * `FileSystem.open` should build for a `File` location.
 *
 * @example
 * ```ts
 * import { FileSystem } from "@d4ario0/stdx";
 * import { NodeFileSystem } from "@d4ario0/stdx/Runtime/Node";
 *
 * const data = FileSystem.open("file:///var/app", { File: ({ path }) => NodeFileSystem.at(path) });
 * ```
 * @category adapters
 */
export const NodeFileSystem: FileSystem & { readonly at: (root: string) => FileSystem } = { ...host, at };
