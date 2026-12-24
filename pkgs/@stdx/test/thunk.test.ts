import { expect, expectTypeOf, it, vi } from "vite-plus/test";
import { Thunk } from "@d4ario0/stdx";
import * as Direct from "@d4ario0/stdx/thunk";

it("initializes lazily and shares values per instance, even with the same id", () => {
  const init = vi.fn(() => ({ count: 0 }));
  const first = Thunk.make("counter", init);
  const second = Thunk.make("counter", init);

  expectTypeOf(first).toEqualTypeOf<Thunk.Thunk<{ count: number }>>();
  expect(first.id).toBe("counter");
  expect(init).not.toHaveBeenCalled();
  expect(first()).toBe(first());
  expect(second()).not.toBe(first());
  expect(init).toHaveBeenCalledTimes(2);
});

it("caches undefined", () => {
  const init = vi.fn(() => undefined);
  const get = Thunk.make("empty", init);
  expect(get()).toBeUndefined();
  expect(get()).toBeUndefined();
  expect(init).toHaveBeenCalledTimes(1);
});

it("retries after a synchronous throw", () => {
  let attempts = 0;
  const get = Thunk.make("retry", () => {
    if (++attempts === 1) throw new Error("unavailable");
    return attempts;
  });
  expect(get).toThrow("unavailable");
  expect(get()).toBe(2);
  expect(get()).toBe(2);
});

it("shares the same promise before and after rejection", async () => {
  const get = Thunk.make("async", async () => { throw new Error("offline"); });
  const pending = get();
  expect(get()).toBe(pending);
  await expect(pending).rejects.toThrow("offline");
  expect(get()).toBe(pending);
});

it("is available from the root and the subpath", () => {
  expect(Thunk.make).toBe(Direct.make);
});
