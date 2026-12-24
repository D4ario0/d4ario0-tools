import { beforeEach, describe, it } from "vite-plus/test";
import assert from "node:assert/strict";
import { Kysely, SqliteDialect, type Generated } from "kysely";
import { Panic, Result, TaggedError, isPanic } from "@d4ario0/stdx";
import { ResultKysely, SqlError } from "@d4ario0/stdx/unstable/kysely";
import { memorySqlite } from "./support/sqlite.ts";

interface DB {
  account: {
    id: Generated<number>;
    owner: string;
    balance: number;
  };
}

class Overdrawn extends TaggedError("Overdrawn")<{ message: string }> {}

let db: ResultKysely<DB>;
beforeEach(async () => {
  db = ResultKysely.make(new Kysely<DB>({ dialect: new SqliteDialect({ database: memorySqlite() }) }));
  await db.schema
    .createTable("account")
    .addColumn("id", "integer", c => c.primaryKey().autoIncrement())
    .addColumn("owner", "text", c => c.notNull().unique())
    .addColumn("balance", "integer", c => c.notNull())
    .execute();
});

const balances = async () =>
  (await db.selectFrom("account").select(["owner", "balance"]).orderBy("owner").execute()).map(r => [r.owner, r.balance]);

describe("ResultKysely", () => {
  it("runs yielded builders and returns their rows", async () => {
    const result = await Result.gen(async function* () {
      const [ada] = yield* db.insertInto("account").values({ owner: "ada", balance: 10 }).returning(["id", "owner"]);
      yield* db.insertInto("account").values({ owner: "bob", balance: 0 });
      yield* db.updateTable("account").set({ balance: 5 }).where("owner", "=", "bob");
      yield* db.deleteFrom("account").where("owner", "=", "nobody");
      const rows = yield* db.selectFrom("account").selectAll().orderBy("id");
      return { ada, rows };
    });
    const { ada, rows } = result.getOrThrow();
    assert.deepEqual({ ...ada }, { id: 1, owner: "ada" }); // node:sqlite rows have a null prototype
    assert.deepEqual(rows.map(r => [r.owner, r.balance]), [["ada", 10], ["bob", 5]]);
  });

  it("stops at a failing query with SqlError carrying the statement", async () => {
    let after = false;
    const result = await Result.gen(async function* () {
      yield* db.insertInto("account").values({ owner: "ada", balance: 1 });
      yield* db.insertInto("account").values({ owner: "ada", balance: 2 });
      after = true;
    });
    assert.ok(!result.ok && result.error instanceof SqlError);
    assert.match(result.error.sql ?? "", /^insert into "account"/);
    assert.match(result.error.message, /UNIQUE/);
    assert.equal(result.error.code, "ERR_SQLITE_ERROR"); // node:sqlite's code; pg would give "23505"
    assert.equal(after, false);
  });

  it("commits a successful transaction", async () => {
    await db.insertInto("account").values([{ owner: "ada", balance: 10 }, { owner: "bob", balance: 0 }]).execute();
    const moved = await db.withTransaction(trx =>
      Result.gen(async function* () {
        yield* trx.updateTable("account").set(eb => ({ balance: eb("balance", "-", 4) })).where("owner", "=", "ada");
        yield* trx.updateTable("account").set(eb => ({ balance: eb("balance", "+", 4) })).where("owner", "=", "bob");
        return 4;
      }),
    );
    assert.equal(moved.getOrThrow(), 4);
    assert.deepEqual(await balances(), [["ada", 6], ["bob", 4]]);
  });

  it("rolls back on a failed body and returns its error", async () => {
    await db.insertInto("account").values({ owner: "ada", balance: 10 }).execute();
    const result = await db.withTransaction(trx =>
      Result.gen(async function* () {
        yield* trx.updateTable("account").set({ balance: 0 }).where("owner", "=", "ada");
        return yield* new Overdrawn({ message: "no" });
      }),
    );
    assert.ok(!result.ok && result.error instanceof Overdrawn);
    assert.deepEqual(await balances(), [["ada", 10]]);
  });

  it("rolls back on a failed query inside the transaction", async () => {
    await db.insertInto("account").values({ owner: "ada", balance: 10 }).execute();
    const result = await db.withTransaction(trx =>
      Result.gen(async function* () {
        yield* trx.updateTable("account").set({ balance: 0 }).where("owner", "=", "ada");
        yield* trx.insertInto("account").values({ owner: "ada", balance: 1 });
      }),
    );
    assert.ok(!result.ok && result.error instanceof SqlError);
    assert.deepEqual(await balances(), [["ada", 10]]);
  });

  it("rolls back and panics when the body throws", async () => {
    await db.insertInto("account").values({ owner: "ada", balance: 10 }).execute();
    await assert.rejects(
      () =>
        db.withTransaction(async trx => {
          await trx.updateTable("account").set({ balance: 0 }).execute();
          throw new TypeError("bug");
        }),
      e => isPanic(e) && e.cause instanceof TypeError,
    );
    assert.deepEqual(await balances(), [["ada", 10]]);
    await assert.rejects(() => db.withTransaction(() => { throw new Panic("p", undefined); }), isPanic);
  });

  it("copies string code and constraint from the driver error", async () => {
    const failing = ResultKysely.make(
      new Kysely<DB>({
        dialect: new SqliteDialect({
          database: {
            close() {},
            prepare: () => {
              throw Object.assign(new Error("duplicate key"), { code: "23505", constraint: "account_owner_key", errno: 7 });
            },
          },
        }),
      }),
    );
    const result = await Result.gen(async function* () {
      yield* failing.insertInto("account").values({ owner: "ada", balance: 1 });
    });
    assert.ok(!result.ok && result.error instanceof SqlError);
    assert.equal(result.error.code, "23505");
    assert.equal(result.error.constraint, "account_owner_key");
  });

  it("leaves the instance usable as plain Kysely", async () => {
    await db.insertInto("account").values({ owner: "ada", balance: 1 }).execute();
    const row = await db.selectFrom("account").select("owner").executeTakeFirstOrThrow();
    assert.equal(row.owner, "ada");
    await db.destroy();
  });
});
