/**
 * Run Kysely queries as `Result`s. {@link ResultKysely.make} takes your `Kysely<DB>` instance and
 * makes its select, insert, update and delete builders yieldable: `yield*` a builder inside
 * `Result.gen` or `Result.fn` to execute it, get its rows, or stop with a {@link SqlError}.
 * Queries are still built with plain Kysely; nothing here re-types its builder API.
 * `withTransaction` replaces `transaction()`: the body returns a `Result`, and a failure rolls back.
 *
 * Kysely is an optional peer dependency used for types only. This module is not part of the
 * `@d4ario0/stdx/unstable` barrel, so projects without Kysely never see it; import it from
 * `@d4ario0/stdx/unstable/kysely`.
 *
 * `make` patches the builder prototypes of the Kysely copy your instance comes from, once. Builders
 * from any instance of that copy, transactions included, become yieldable; before the first `make`
 * they are not, and `yield*` on one throws a `TypeError`. Schema builders (`db.schema`) and `sql`
 * template queries are not yieldable: run them with `await` as usual.
 *
 * @example
 * ```ts
 * import { Kysely, SqliteDialect, type Generated } from "kysely";
 * import { Result } from "@d4ario0/stdx";
 * import { ResultKysely } from "@d4ario0/stdx/unstable/kysely";
 *
 * interface DB {
 *   ticket: {
 *     id: Generated<number>;
 *     owner: string;
 *   };
 * }
 * declare const dialect: SqliteDialect;
 *
 * const db = ResultKysely.make(new Kysely<DB>({ dialect }));
 *
 * const claim = Result.fn("claim")(async function* (owner: string) {
 *   const [ticket] = yield* db.insertInto("ticket").values({ owner }).returning("id");
 *   const mine = yield* db.selectFrom("ticket").selectAll().where("owner", "=", owner);
 *   return { id: ticket!.id, count: mine.length };
 * }); // (owner: string) => AsyncResult<{ id: number; count: number }, SqlError>
 * ```
 * @module
 */
import type { Kysely, SimplifyResult, Transaction } from "kysely";
import { Result, type AsyncResult } from "../Result.ts";
import { Panic, TaggedError, isPanic } from "../Data/TaggedErrors.ts";

/**
 * A query or transaction failed in the driver or the database: a constraint violation, a lost
 * connection, a syntax error. `cause` is what the driver threw; `sql` is the compiled statement,
 * without parameters, when the failure came from a query.
 *
 * `code` and `constraint` are copied from the driver's error when it has them as strings, so a
 * caller can branch without parsing the message. What they hold is the driver's choice:
 * `pg` and `postgres` give the SQLSTATE (`"23505"` for a unique violation) and the constraint
 * name, `mysql2` a name such as `"ER_DUP_ENTRY"`, `better-sqlite3` a result code such as
 * `"SQLITE_CONSTRAINT_UNIQUE"`. `node:sqlite` only says `"ERR_SQLITE_ERROR"`; its numeric
 * `errcode` stays on `cause`.
 * @category errors
 */
export class SqlError extends /* @__PURE__ */ TaggedError("Sql.SqlError")<{
  message: string;
  sql?: string;
  /** The driver's error code, such as a Postgres SQLSTATE. */
  code?: string;
  /** The violated constraint, when the driver names it (Postgres does). */
  constraint?: string;
  cause: unknown;
}> {}

type Yield<T> = Generator<{ error: SqlError; async: true }, T, any>;

declare module "kysely" {
  interface SelectQueryBuilder<DB, TB extends keyof DB, O> {
    /** Execute with `yield*` inside `Result.gen` or `Result.fn` once {@link ResultKysely.make} ran. */
    [Symbol.iterator](): Yield<NonNullable<SimplifyResult<O>>[]>;
  }
  interface InsertQueryBuilder<DB, TB extends keyof DB, out O> {
    /** Execute with `yield*` inside `Result.gen` or `Result.fn` once {@link ResultKysely.make} ran. */
    [Symbol.iterator](): Yield<SimplifyResult<O>[]>;
  }
  interface UpdateQueryBuilder<DB, UT extends keyof DB, TB extends keyof DB, O> {
    /** Execute with `yield*` inside `Result.gen` or `Result.fn` once {@link ResultKysely.make} ran. */
    [Symbol.iterator](): Yield<SimplifyResult<O>[]>;
  }
  interface DeleteQueryBuilder<DB, TB extends keyof DB, O> {
    /** Execute with `yield*` inside `Result.gen` or `Result.fn` once {@link ResultKysely.make} ran. */
    [Symbol.iterator](): Yield<SimplifyResult<O>[]>;
  }
}

/**
 * A Kysely instance whose transactions return `Result`s. Everything else is the instance itself.
 * @category types
 */
export type ResultKysely<DB> = Omit<Kysely<DB>, "transaction"> & {
  /**
   * Run `body` in a transaction. It commits when `body` succeeds and rolls back when it fails,
   * returning that failure. Begin and commit failures are {@link SqlError}s. A `body` that throws
   * is a defect: the transaction rolls back and the call rejects with a `Panic`.
   */
  withTransaction<T, E>(
    body: (trx: Transaction<DB>) => Result<T, E> | AsyncResult<T, E> | Promise<Result<T, E>>,
  ): AsyncResult<T, E | SqlError>;
};

type Query = { execute(): Promise<unknown>; compile(): { sql: string } };

const stringField = (cause: unknown, key: "code" | "constraint") => {
  const value = typeof cause === "object" && cause !== null ? (cause as Record<string, unknown>)[key] : undefined;
  return typeof value === "string" ? { [key]: value } : {};
};

const sqlError = (cause: unknown, sql?: string) =>
  new SqlError({
    message: cause instanceof Error ? cause.message : String(cause),
    ...(sql !== undefined && { sql }),
    ...stringField(cause, "code"),
    ...stringField(cause, "constraint"),
    cause,
  });

const execute = (query: Query) =>
  Result.try(
    () => query.execute(),
    cause => sqlError(cause, query.compile().sql),
  );

function* run(this: Query): Yield<unknown> {
  return yield* execute(this);
}

const patched = new WeakSet<object>();
const patch = (builder: object) => {
  const prototype = Object.getPrototypeOf(builder) as object;
  if (patched.has(prototype)) return;
  Object.defineProperty(prototype, Symbol.iterator, { value: run, configurable: true, writable: true });
  patched.add(prototype);
};

// Carries a failed body result through Kysely's transaction callback, which rolls back on throw.
class Rollback {
  constructor(readonly result: Result.Error<unknown>) {}
}

/**
 * Wrap a Kysely instance. The returned value is the same instance behind a proxy that adds
 * `withTransaction`; the original keeps working, and its builders are yieldable too.
 *
 * @example
 * ```ts
 * import { Kysely, SqliteDialect } from "kysely";
 * import { Result } from "@d4ario0/stdx";
 * import { ResultKysely } from "@d4ario0/stdx/unstable/kysely";
 *
 * interface DB {
 *   account: {
 *     id: string;
 *     balance: number;
 *   };
 * }
 * declare const dialect: SqliteDialect;
 * class Overdrawn extends Error {}
 *
 * const db = ResultKysely.make(new Kysely<DB>({ dialect }));
 * const moved = await db.withTransaction(trx =>
 *   Result.gen(async function* () {
 *     const [from] = yield* trx.selectFrom("account").select("balance").where("id", "=", "a");
 *     if (!from || from.balance < 10) return yield* Result.error(new Overdrawn());
 *     yield* trx.updateTable("account").set(eb => ({ balance: eb("balance", "-", 10) })).where("id", "=", "a");
 *     yield* trx.updateTable("account").set(eb => ({ balance: eb("balance", "+", 10) })).where("id", "=", "b");
 *     return 10;
 *   }),
 * ); // AsyncResult<number, Overdrawn | SqlError>; Overdrawn rolled back
 * ```
 *
 * @category construction
 */
const make = <DB>(db: Kysely<DB>): ResultKysely<DB> => {
  const table = "_" as never;
  patch(db.selectFrom(table));
  patch(db.insertInto(table));
  patch(db.updateTable(table));
  patch(db.deleteFrom(table));

  const withTransaction = <T, E>(
    body: (trx: Transaction<DB>) => Result<T, E> | AsyncResult<T, E> | Promise<Result<T, E>>,
  ): AsyncResult<T, E | SqlError> =>
    Result.try(
      async () => {
        try {
          const value = await db.transaction().execute(async trx => {
            let result: Result<T, E>;
            try {
              result = await body(trx);
            } catch (cause) {
              throw isPanic(cause) ? cause : new Panic("ResultKysely.withTransaction body threw", cause);
            }
            if (!result.ok) throw new Rollback(result);
            return result.value;
          });
          return Result.ok(value);
        } catch (thrown) {
          if (thrown instanceof Rollback) return thrown.result as Result.Error<E>;
          throw thrown;
        }
      },
      cause => {
        if (isPanic(cause)) throw cause;
        return sqlError(cause);
      },
    );

  return new Proxy(db, {
    get(target, property) {
      if (property === "withTransaction") return withTransaction;
      const value: unknown = Reflect.get(target, property, target);
      // Kysely keeps its state in private fields, so methods must run against the instance itself.
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as unknown as ResultKysely<DB>;
};

/**
 * Make Kysely builders yieldable and transactions `Result`-based.
 * @category construction
 */
export const ResultKysely = { make };
