import { assertError, unwrapError } from "@d4ario0/stdx/testing";
import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { AsyncIter } from "@d4ario0/stdx";
import { Csv } from "@d4ario0/stdx";

test("CSV preserves headers, whitespace, empty fields and line endings inside quotes", () => {
  assert.deepEqual(Csv.parse('\uFEFFname,id,\r\n"Lee, ""Jo""",001, \n"a\r\nb",,c\r').getOrThrow(), [
    ["name", "id", ""],
    ['Lee, "Jo"', "001", " "],
    ["a\r\nb", "", "c"],
  ]);
  assert.deepEqual(Csv.parse("").getOrThrow(), []);
  assert.deepEqual(Csv.parse("\n,").getOrThrow(), [[""], ["", ""]]);
});

test("CSV round trips special characters and empty records", () => {
  const rows = [["é", "a,b", '"', "a\nb"], [""]] as const;
  assert.equal(Csv.stringify(rows).getOrThrow(), 'é,"a,b","""","a\nb"\r\n""');
  for (const table of [rows, [], [[""]], [["\uFEFFx", "a\rb", ""]]]) {
    assert.deepEqual(Csv.parse(Csv.stringify(table).getOrThrow()).getOrThrow(), table);
  }
  assertError(Csv.stringify([[]]));
});

test("CSV reports malformed quoting with a record and field position", () => {
  for (const field of ['"open', 'a"b', '"a"b']) {
    const error = unwrapError(Csv.parse("a,b\nx," + field));
    assert.equal(error._tag, "Csv.CsvError");
    assert.match(error.message, /row 2, field 2/);
  }
});

test("CSV streams text and bytes across arbitrary boundaries", async () => {
  const text = '\uFEFFname;city\r\n"Jo""é";"A\r\nB"\r\n';
  const options = { headers: true, delimiter: ";" } as const;
  const expected = [{ name: 'Jo"é', city: "A\r\nB" }];
  const parts = Array.from(new TextEncoder().encode(text), byte => Uint8Array.of(byte));
  assert.deepEqual((await AsyncIter.collectResult(Csv.decode(parts, options))).getOrThrow(), expected);
  assert.deepEqual((await AsyncIter.collectResult(Csv.decodeString([...text], options))).getOrThrow(), expected);
  assertError(await AsyncIter.collectResult(Csv.decode([Uint8Array.of(255)])));
});

test("CSV headers enforce unique names and matching widths", () => {
  for (const text of ["a,a", "a,b\nx", "a\nx,y"]) {
    const r = Csv.parse(text, { headers: true });
    assertError(r);
    assert.ok(Csv.isCsvError(r.error));
    assert.equal(r.error.kind, "Header");
  }
  assert.deepEqual(Csv.parse("\n__proto__,n\nx,001", { headers: true, ignoreEmptyLines: true }).getOrThrow(),
    [{ ["__proto__"]: "x", n: "001" }]);
});

test("CSV stops at the record limit and counts skipped and multiline rows", async () => {
  const rows = await AsyncIter.collect(Csv.decodeString(['\n"a\nb"\r', '\n123', '456\nx'], {
    maxRecordSize: 5, ignoreEmptyLines: true,
  }));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0]!.getOrThrow(), ["a\nb"]);
  const bad = unwrapError(rows[1]!);
  assert.equal(bad.kind, "RecordSize");
  assert.equal(bad.record, 3);
  assert.equal(bad.line, 4);
});

test("CSV writes ordered columns, empty cells and terminated stream records", async () => {
  const options = { headers: true, columns: ["name", "id"], delimiter: ";", newline: "\n" } as const;
  const rows = [{ name: "a;b" }];
  assert.equal(Csv.stringify(rows, options).getOrThrow(), 'name;id\n"a;b";');
  assert.deepEqual((await AsyncIter.collectResult(Csv.encodeString([], options))).getOrThrow(), ["name;id\n"]);
  const bytes = (await AsyncIter.collectResult(Csv.encode(rows, options))).getOrThrow();
  assert.deepEqual(bytes.map(b => new TextDecoder().decode(b)), ["name;id\n", '"a;b";\n']);
});

test("CSV fails before reading invalid options and stops at the first invalid row", async () => {
  const invalid = Csv.parse("", { delimiter: '"' });
  assert.ok(!invalid.ok && invalid.error.kind === "Options");
  function* unread() { assert.fail("should not consume input"); }
  const bad = await AsyncIter.collectResult(Csv.decodeString(unread(), { maxRecordSize: 0 }));
  assert.ok(!bad.ok && bad.error.kind === "Options");
  const options = await AsyncIter.collectResult(Csv.encode(unread(), { headers: true }));
  assert.ok(!options.ok && options.error instanceof Csv.StringifyError);
  const records = await AsyncIter.collect(Csv.encodeString([["ok"], [], ["ignored"]]));
  assert.equal(records.length, 2);
  assert.equal(records[0]!.getOrThrow(), "ok\r\n");
  assert.ok(!records[1]!.ok && records[1]!.error instanceof Csv.StringifyError);
});
