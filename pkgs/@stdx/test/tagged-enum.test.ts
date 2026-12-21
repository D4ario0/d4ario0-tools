import assert from "node:assert/strict";
import { expectTypeOf, test } from "vite-plus/test";
import { Data, Equals, Hash, isPanic } from "@d4ario0/stdx";

type Shape = Data.TaggedEnum<{
  Circle: { radius: number };
  Square: { side: number };
  Empty: {};
}>;
const Shape = Data.taggedEnum<Shape>();

test("constructors build frozen tagged records", () => {
  const c = Shape.Circle({ radius: 2 });
  assert.deepEqual(c, { _tag: "Circle", radius: 2 });
  assert.ok(Object.isFrozen(c));
  assert.deepEqual(Shape.Empty(), { _tag: "Empty" });
  assert.equal(Shape.Circle, Shape.Circle);
  expectTypeOf(c).toEqualTypeOf<{ readonly _tag: "Circle"; readonly radius: number }>();
  expectTypeOf(Shape.Empty).parameters.toEqualTypeOf<[]>();
  // @ts-expect-error radius is required
  Shape.Circle();
  // @ts-expect-error unknown variant
  Shape.Triangle;
});

test("variants compare and hash structurally", () => {
  assert.ok(Equals.equals(Shape.Square({ side: 3 }), Shape.Square({ side: 3 })));
  assert.ok(!Equals.equals(Shape.Square({ side: 3 }), Shape.Circle({ radius: 3 })));
  assert.equal(Hash.hash(Shape.Square({ side: 3 })), Hash.hash(Shape.Square({ side: 3 })));
});

test("$is narrows and $match is exhaustive in both forms", () => {
  const values: Shape[] = [Shape.Circle({ radius: 1 }), Shape.Square({ side: 2 }), Shape.Empty()];
  const isSquare = Shape.$is("Square");
  const squares = values.filter(isSquare);
  expectTypeOf(squares).toEqualTypeOf<Extract<Shape, { _tag: "Square" }>[]>();
  assert.equal(squares.length, 1);
  assert.equal(isSquare({ _tag: "Square" }), true);
  assert.equal(isSquare(null), false);

  const area = Shape.$match({
    Circle: ({ radius }) => radius * radius * 3,
    Square: ({ side }) => side * side,
    Empty: () => 0,
  });
  assert.deepEqual(values.map(area), [3, 4, 0]);
  assert.equal(Shape.$match(Shape.Square({ side: 5 }), { Circle: () => "c", Square: () => "s", Empty: () => "e" }), "s");
  // @ts-expect-error missing Empty handler
  Shape.$match({ Circle: () => 0, Square: () => 0 });
});

test("reserved _tag field and throwing handlers", () => {
  assert.throws(() => (Shape.Circle as (p: object) => unknown)({ _tag: "Square", radius: 1 }), TypeError);
  assert.throws(
    () => Shape.$match(Shape.Empty(), { Circle: () => 0, Square: () => 0, Empty: () => { throw new Error("boom"); } }),
    (e: unknown) => isPanic(e),
  );
});
