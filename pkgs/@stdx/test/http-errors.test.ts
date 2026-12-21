import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { TimeoutError, HttpStatus, isHttpError, type HttpError } from "@d4ario0/stdx";
import * as Errors from "@d4ario0/stdx/Http/HttpError";
import { JsonError } from "@d4ario0/stdx/Encoding/Json";

test("shared HTTP errors preserve constructors, status tags and unread responses", () => {
  assert.equal(Errors.JsonError, JsonError);
  assert.equal(Errors.TimeoutError, TimeoutError);
  assert.equal(Errors.NotFoundError, HttpStatus.NotFoundError);
  const response = new Response("missing", { status: 404 });
  const value: unknown = HttpStatus.fromResponse(response);
  assert.ok(isHttpError(value));
  const error: HttpError = value;
  assert.equal(error._tag, "HttpStatus.NotFoundError");
  assert.equal(error.response, response);
  assert.equal(response.bodyUsed, false);
  assert.equal(isHttpError({ _tag: error._tag }), false);
  assert.equal(isHttpError(new JsonError({ message: "invalid", cause: null })), false);
});
