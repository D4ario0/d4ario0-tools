import { unwrapError } from "@d4ario0/stdx/Testing";
import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import * as z from "zod";
import * as v from "valibot";
import { FormData, HttpBody } from "@d4ario0/stdx";
import * as Fields from "@d4ario0/stdx/Http/FormData";

test("mixed fields preserve files, empty strings and submission order", () => {
  assert.equal(Fields, FormData);
  const empty = new File([], "empty.txt");
  const image = new File(["image"], "logo.png");
  const form = FormData.fromRecord({ item: [empty, "", image, "last"], skip: [] });
  assert.ok(form instanceof globalThis.FormData);
  assert.equal(FormData.getString(form, "item"), "");
  assert.equal(FormData.getFile(form, "item"), empty);
  assert.deepEqual(FormData.getStrings(form, "item"), ["", "last"]);
  assert.deepEqual(FormData.getFiles(form, "item"), [empty, image]);
  assert.equal(FormData.getString(form, "skip"), undefined);
  assert.equal(FormData.getFile(form, "missing"), undefined);
  assert.deepEqual(FormData.toRecord(form).item, [empty, "", image, "last"]);
});

test("edits leave both sources untouched and retain interleaved duplicates", () => {
  const first = FormData.fromRecord({ a: "1", b: "2" });
  const second = FormData.fromRecord({ a: ["3", "4"] });
  const merged = FormData.merge(first, second);
  const added = FormData.append(merged, "b", "5");
  assert.deepEqual([...FormData.set(added, "a", "6")], [["a", "6"], ["b", "2"], ["b", "5"]]);
  assert.deepEqual([...FormData.remove(added, "b")], [...first, ...second].filter(([k]) => k !== "b"));
  assert.deepEqual([...merged], [["a", "1"], ["b", "2"], ["a", "3"], ["a", "4"]]);
  assert.equal(added.getAll("b").length, 2);
  assert.deepEqual(first.getAll("a"), ["1"]);
  assert.deepEqual(second.getAll("a"), ["3", "4"]);
});

test("grouping handles arbitrary field names and round-trips a single value", () => {
  const form = FormData.fromRecord({ ["__proto__"]: "one", constructor: "two" });
  const record = FormData.toRecord(form);
  assert.equal(Object.getPrototypeOf(record), null);
  assert.deepEqual(record["__proto__"], ["one"]);
  assert.deepEqual([...FormData.fromRecord(record)], [...form]);
});

test("multipart requests preserve file metadata and validate with Standard Schema", async () => {
  const body = FormData.fromRecord({
    title: "Notes", attachment: new File(["hello"], "note.txt", { type: "text/plain" }),
  });
  const req = new Request("https://example.org/upload", { method: "POST", body });
  const form = (await HttpBody.formData(req)).getOrThrow();
  const schema = z.object({ title: z.array(z.string()), attachment: z.array(z.file()) });
  const data = FormData.decode(schema, form).getOrThrow();
  assert.deepEqual(data.title, ["Notes"]);
  assert.equal(data.attachment[0]!.name, "note.txt");
  assert.equal(data.attachment[0]!.type, "text/plain");
  assert.equal(await data.attachment[0]!.text(), "hello");
  const length: number = (await FormData.decodeAsync(schema.transform(async d => d.title[0]!.length), form)).getOrThrow();
  assert.equal(length, 5);
  const invalid = FormData.decode(v.object({ title: v.array(v.number()) }), form);
  assert.equal(unwrapError(invalid)._tag, "SchemaError");
});

test("URL-encoded form reads preserve duplicates and report body reuse", async () => {
  const request = new Request("https://example.org", {
    method: "POST", body: new URLSearchParams("tag=a&tag=b"),
  });
  assert.deepEqual((await HttpBody.formData(request)).getOrThrow().getAll("tag"), ["a", "b"]);
  const second = await HttpBody.formData(request);
  assert.ok(unwrapError(second) instanceof HttpBody.ReadError);
});

test("FormData.Native is the platform class the module name shadows", () => {
  assert.equal(FormData.Native, globalThis.FormData);
  const form: FormData.Native = FormData.fromRecord({ a: "1" });
  assert.ok(form instanceof FormData.Native);
});
