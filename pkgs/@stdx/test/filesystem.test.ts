import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { FileSystem, Logging, Logger, Url, Utf8 } from "@d4ario0/stdx";
import * as direct from "@d4ario0/stdx/file-system";
import { NodeFileSystem } from "@d4ario0/stdx/node";

const scratch = await mkdtemp(join(tmpdir(), "std-fs-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

const rooted = await mkdtemp(join(tmpdir(), "std-fs-root-"));
afterAll(() => rm(rooted, { recursive: true, force: true }));

const adapters: [string, FileSystem.FileSystem, string][] = [
  ["memory", FileSystem.memory(), "/work"],
  ["node", NodeFileSystem, scratch],
  ["node at(root)", NodeFileSystem.at(rooted), "/work"],
];

const reason = async (pending: PromiseLike<{ ok: boolean; error?: unknown }>) => {
  const result = await pending;
  expect(result.ok).toBe(false);
  return (result.error as FileSystem.FileSystemError).reason;
};

test("root and subpath expose the same module", () => {
  expect(FileSystem).toBe(direct);
});

describe.each(adapters)("%s adapter", (_, fs, base) => {
  const p = (...parts: string[]) => [base, ...parts].join("/");

  test("files: write, read, append, exclusive", async () => {
    expect((await fs.makeDirectory(p("a", "b"))).ok).toBe(true);
    expect((await fs.makeDirectory(p("a", "b"))).ok).toBe(true);
    expect((await fs.writeFile(p("a", "b", "f.txt"), "hé")).ok).toBe(true);
    expect((await fs.appendFile(p("a", "b", "f.txt"), new Uint8Array([33]))).ok).toBe(true);
    expect((await FileSystem.readText(fs, p("a", "b", "f.txt"))).getOrThrow()).toBe("hé!");
    expect(await reason(fs.writeFile(p("a", "b", "f.txt"), "x", { exclusive: true }))).toBe("AlreadyExists");

    const bytes = (await fs.readFile(p("a", "b", "f.txt"))).getOrThrow();
    bytes[0] = 0;
    expect((await FileSystem.readText(fs, p("a", "b", "f.txt"))).getOrThrow()).toBe("hé!");
  });

  test("metadata and listing", async () => {
    await fs.makeDirectory(p("m"));
    await fs.writeFile(p("m", "one"), "123");
    const info = (await fs.stat(p("m", "one"))).getOrThrow();
    expect(info.type).toBe("file");
    expect(info.size).toBe(3);
    expect(info.modified).toBeInstanceOf(Date);
    expect((await fs.stat(p("m"))).getOrThrow().type).toBe("directory");
    expect((await fs.readDirectory(p("m"))).getOrThrow()).toEqual(["one"]);
    expect((await FileSystem.exists(fs, p("m", "one"))).getOrThrow()).toBe(true);
    expect((await FileSystem.exists(fs, p("m", "nope", "deeper"))).getOrThrow()).toBe(false);
    expect((await FileSystem.exists(fs, p("m", "one", "under-file"))).getOrThrow()).toBe(false);
  });

  test("failures carry portable reasons", async () => {
    await fs.makeDirectory(p("e", "dir"));
    await fs.writeFile(p("e", "dir", "f"), "x");
    expect(await reason(fs.readFile(p("e", "missing")))).toBe("NotFound");
    expect(await reason(fs.writeFile(p("e", "nope", "f"), "x"))).toBe("NotFound");
    expect(await reason(fs.readFile(p("e", "dir")))).toBe("IsADirectory");
    expect(await reason(fs.readDirectory(p("e", "dir", "f")))).toBe("NotADirectory");
    expect(await reason(fs.makeDirectory(p("e", "dir", "f")))).toBe("AlreadyExists");
    expect(await reason(fs.remove(p("e", "dir")))).toBe("NotEmpty");
    expect(await reason(fs.remove(p("e", "missing")))).toBe("NotFound");

    const error = (await fs.readFile(p("e", "missing"))).errorOrNull()!;
    expect(error._tag).toBe("FileSystem.Error");
    expect(error.operation).toBe("readFile");
    expect(error.path).toBe(p("e", "missing"));
  });

  test("remove files, empty and non-empty directories", async () => {
    await fs.makeDirectory(p("r", "full", "deep"));
    await fs.writeFile(p("r", "full", "deep", "f"), "x");
    await fs.makeDirectory(p("r", "empty"));
    await fs.writeFile(p("r", "file"), "x");
    for (const path of [p("r", "file"), p("r", "empty")]) expect((await fs.remove(path)).ok).toBe(true);
    expect((await fs.remove(p("r", "full"), { recursive: true })).ok).toBe(true);
    expect((await fs.readDirectory(p("r"))).getOrThrow()).toEqual([]);
  });

  test("readText rejects malformed UTF-8", async () => {
    await fs.makeDirectory(p("t"));
    await fs.writeFile(p("t", "bad"), new Uint8Array([0xff]));
    const result = await FileSystem.readText(fs, p("t", "bad"));
    expect(result.errorOrNull()).toBeInstanceOf(Utf8.DecodeError);
  });

  test("Logging.Sink.file appends JSON Lines in batches", async () => {
    await fs.makeDirectory(p("logs"));
    const sink = Logging.Sink.file(fs, p("logs", "app.jsonl"), { window: 0 }).getOrThrow();
    const logger = Logger.make({ sink });
    logger.info("one");
    logger.warn("two");
    expect((await sink.close()).ok).toBe(true);
    const lines = (await FileSystem.readText(fs, p("logs", "app.jsonl"))).getOrThrow().trimEnd().split("\n");
    expect(lines.map(line => JSON.parse(line).message)).toEqual(["one", "two"]);
  });

  test("Logging.Sink.file reports append failures on close", async () => {
    const sink = Logging.Sink.file(fs, p("no-such-dir", "app.log"), { formatter: r => String(r.message) }).getOrThrow();
    Logger.make({ sink }).info("lost");
    const closed = await sink.close();
    expect(closed.errorOrNull()?.reason).toBe("NotFound");
  });
});

test("memory adapter: seeding, path normalization and isolation", async () => {
  const fs = FileSystem.memory({ "config/app.json": "{}", "/a/b/c.txt": new Uint8Array([104, 105]) });
  expect((await FileSystem.readText(fs, "/config/./app.json")).getOrThrow()).toBe("{}");
  expect((await FileSystem.readText(fs, "a//b/../b/c.txt")).getOrThrow()).toBe("hi");
  expect((await FileSystem.readText(fs, "../../a/b/c.txt")).getOrThrow()).toBe("hi");
  expect((await fs.readDirectory("/")).getOrThrow().sort()).toEqual(["a", "config"]);
  expect((await fs.remove("/")).errorOrNull()?.reason).toBe("PermissionDenied");

  const seed = new Uint8Array([1]);
  const other = FileSystem.memory({ "/x": seed });
  seed[0] = 9;
  expect([...(await other.readFile("/x")).getOrThrow()]).toEqual([1]);
  expect((await fs.stat("/x")).errorOrNull()?.reason).toBe("NotFound");
});

test("node adapter keeps the host error code", async () => {
  const error = (await NodeFileSystem.readFile(join(scratch, "missing"))).errorOrNull();
  expect(error?.code).toBe("ENOENT");
  expect(error?.message).toBe(`NotFound: FileSystem.readFile (${join(scratch, "missing")} ENOENT)`);
});

test("NodeFileSystem.at confines paths to the root and reports caller paths", async () => {
  const fs = NodeFileSystem.at(rooted);
  expect((await fs.writeFile("../../../escape.txt", "x")).ok).toBe(true);
  expect(await readFile(join(rooted, "escape.txt"), "utf8")).toBe("x");
  expect((await fs.readFile("/escape.txt")).getOrThrow()).toEqual(new Uint8Array([120]));
  const error = (await fs.readFile("/nope/../missing")).errorOrNull();
  expect(error?.path).toBe("/nope/../missing");
  expect(error?.code).toBe("ENOENT");
  expect(error?.message).not.toContain(rooted);
});

describe("Url file paths", () => {
  test.each([
    ["file:///var/my%20app/data", "/var/my app/data"],
    ["file://localhost/etc/hosts", "/etc/hosts"],
    ["file:///a/%23b%3Fc", "/a/#b?c"],
  ])("POSIX %s", (url, path) => {
    expect(Url.toFilePath(url).getOrThrow()).toBe(path);
    if (!url.includes("localhost")) expect(Url.fromFilePath(path).getOrThrow().href).toBe(url);
  });

  test.each([
    ["file:///C:/Users/me/a%20b", "C:\\Users\\me\\a b"],
    ["file:///C:/", "C:\\"],
    ["file://server/share/x", "\\\\server\\share\\x"],
  ])("Windows %s", (url, path) => {
    expect(Url.toFilePath(url, { windows: true }).getOrThrow()).toBe(path);
    expect(Url.fromFilePath(path, { windows: true }).getOrThrow().href).toBe(url);
  });

  test("rejections", () => {
    const tag = (r: { errorOrNull(): { _tag: string } | null }) => r.errorOrNull()?._tag;
    expect(tag(Url.toFilePath("https://example.com/a"))).toBe("Url.FilePathError");
    expect(tag(Url.toFilePath("file://remote/a"))).toBe("Url.FilePathError");
    expect(tag(Url.toFilePath("file:///a%2Fb"))).toBe("Url.FilePathError");
    expect(tag(Url.toFilePath("file:///a%00"))).toBe("Url.FilePathError");
    expect(tag(Url.toFilePath("file:///a%E0%A4%A"))).toBe("Url.FilePathError");
    expect(tag(Url.toFilePath("file:///var/x", { windows: true }))).toBe("Url.FilePathError");
    expect(tag(Url.toFilePath("not a url"))).toBe("Url.ParseError");
    expect(tag(Url.fromFilePath("relative/path"))).toBe("Url.FilePathError");
    expect(tag(Url.fromFilePath("relative\\path", { windows: true }))).toBe("Url.FilePathError");
  });
});

describe("Location", () => {
  const { Location } = FileSystem;

  test.each([
    ["memory://", Location.Memory()],
    ["memory:", Location.Memory()],
    ["MEMORY://", Location.Memory()],
    ["file:///var/my%20app", Location.File({ path: "/var/my app" })],
    ["./data", Location.File({ path: "./data" })],
    ["/abs/dir", Location.File({ path: "/abs/dir" })],
    ["C:\\data", Location.File({ path: "C:\\data" })],
  ])("parse %s", (input, expected) => {
    expect(Location.parse(input).getOrThrow()).toEqual(expected);
  });

  test("parse errors", () => {
    expect(Location.parse("").errorOrNull()?._tag).toBe("FileSystem.InvalidLocation");
    expect(Location.parse("memory://x").errorOrNull()?._tag).toBe("FileSystem.InvalidLocation");
    expect(Location.parse("file://remote/x").errorOrNull()?._tag).toBe("FileSystem.InvalidLocation");
    const unsupported = Location.parse("idb://app").errorOrNull();
    expect(unsupported?._tag).toBe("FileSystem.UnsupportedScheme");
    expect(unsupported?._tag === "FileSystem.UnsupportedScheme" && unsupported.scheme).toBe("idb");
    expect(Location.parse("file:///C:/data", { windows: true }).getOrThrow()).toEqual(Location.File({ path: "C:\\data" }));
  });

  test("format round-trips", () => {
    for (const input of ["memory://", "file:///var/my%20app", "./data", "rel/dir"]) {
      expect(Location.format(Location.parse(input).getOrThrow())).toBe(input);
    }
    expect(Location.format(Location.File({ path: "C:\\data" }))).toBe("file:///C:/data");
    expect(Location.$match(Location.Memory(), { Memory: () => "m", File: ({ path }) => path })).toBe("m");
  });

  test("open picks the adapter for the variant", async () => {
    const mem = FileSystem.open("memory://", { Memory: () => FileSystem.memory({ "/a": "1" }) }).getOrThrow();
    expect((await FileSystem.readText(mem, "/a")).getOrThrow()).toBe("1");

    const roots: string[] = [];
    const file = FileSystem.open(Url.fromFilePath(rooted).getOrThrow().href, {
      File: ({ path }) => (roots.push(path), NodeFileSystem.at(path)),
    }).getOrThrow();
    expect(roots).toEqual([rooted]);
    expect((await file.writeFile("/opened.txt", "ok")).ok).toBe(true);
    expect(await readFile(join(rooted, "opened.txt"), "utf8")).toBe("ok");

    const missing = FileSystem.open(Location.File({ path: "/x" }), { Memory: () => FileSystem.memory() }).errorOrNull();
    expect(missing?._tag).toBe("FileSystem.UnsupportedLocation");
    expect(missing?.message).toBe("No adapter for file:///x (File)");
    expect(FileSystem.open("idb://app", {}).errorOrNull()?._tag).toBe("FileSystem.UnsupportedScheme");
  });
});
