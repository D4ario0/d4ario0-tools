// Kysely's SqliteDialect over node:sqlite, so tests need no native driver.
import { DatabaseSync } from "node:sqlite";
import type { SqliteDatabase } from "kysely";

export function memorySqlite(): SqliteDatabase {
  const db = new DatabaseSync(":memory:");
  return {
    close: () => db.close(),
    get inTransaction() {
      return db.isTransaction;
    },
    prepare(sql) {
      const statement = db.prepare(sql);
      const params = (p: ReadonlyArray<unknown>) => p as never[];
      return {
        reader: statement.columns().length > 0,
        all: p => statement.all(...params(p)),
        run: p => statement.run(...params(p)),
        iterate: p => statement.iterate(...params(p)),
      };
    },
  };
}
