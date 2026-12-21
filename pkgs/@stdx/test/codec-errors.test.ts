import { assertError } from "@d4ario0/stdx/Testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Yaml, isEncodingError, type EncodingError } from "@d4ario0/stdx";
import * as Errors from "@d4ario0/stdx/Encoding/EncodingError";
import { Xml } from "@d4ario0/stdx";

test("std codec errors retain their constructors and tags", () => {
  assert.equal(Errors.YamlParseError, Yaml.ParseError);
  const result = Yaml.parse("a: [");
  assertError(result);
  const value: unknown = result.error;
  assert.ok(isEncodingError(value));
  const error: EncodingError = value;
  assert.equal(error._tag, "Yaml.ParseError");
  assert.ok(error instanceof Errors.YamlParseError);
  assert.equal(isEncodingError({ _tag: error._tag }), false);
  assert.equal(isEncodingError(new Error()), false);
});

test("Xml errors are std EncodingErrors, re-exported under the module's short names", () => {
  assert.equal(Errors.XmlParseError, Xml.ParseError);
  assert.equal(Errors.XmlWriteError, Xml.WriteError);
  assert.equal(Errors.XmlShapeError, Xml.ShapeError);
  const result = Xml.parse("<open>");
  assertError(result);
  assert.equal(result.error._tag, "Xml.ParseError");
  assert.ok(result.error instanceof Xml.ParseError);
  assert.ok(isEncodingError(result.error));
});
