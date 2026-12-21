// Compile-time checks, verified by `pnpm typecheck`. The runtime test only keeps the runner happy.
import { test } from "vite-plus/test";
import type { Kysely } from "kysely";
import { Result, type AsyncResult } from "@d4ario0/stdx";
import { ResultKysely, type SqlError } from "@d4ario0/stdx/Unstable/Kysely";
import {
  EmailClient,
  type EmailClientArgs,
  KeyValueStore,
  MemoryEmailAdapter,
  MemoryAdapter,
  TupleKeyring,
  TypedCache,
  cacheAside,
  defineKey,
  type BoundKey,
  type KeySpec,
  type KeyValue,
  type TTLTable,
} from "@d4ario0/stdx/Unstable";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const expectType = <T extends true>(): T => true as T;

const profile = defineKey<[userId: string], { name: string }>({ namespace: "user", name: "profile" });
expectType<Equal<KeyValue<ReturnType<typeof profile>>, { name: string }>>();
// @ts-expect-error wrong segment count
profile();
// @ts-expect-error segments are strings
profile(1);

function invariance(n: BoundKey<number>) {
  // @ts-expect-error BoundKey is invariant in its value type
  const s: BoundKey<string> = n;
  return s;
}
void invariance;

type Specs = KeySpec<["user", "profile", id: string], { name: string }> | KeySpec<["user", "seen", id: string], Date>;
expectType<Equal<keyof TTLTable<Specs>, "user:profile" | "user:seen">>();

// Groups are optional.
new TupleKeyring<Specs>({ "user:profile": 1 });
new TupleKeyring<Specs>();
// @ts-expect-error TTLs are numbers
new TupleKeyring<Specs>({ "user:profile": "1" });
// @ts-expect-error unknown group
new TupleKeyring<Specs>({ "user:profile": 1, "user:seen": 1, "user:other": 1 });

const keys = new TupleKeyring<Specs>({ "user:profile": 1, "user:seen": 1 });
expectType<Equal<KeyValue<ReturnType<typeof keys.key<["user", "seen", string]>>>, Date>>();
// @ts-expect-error tuple not in Specs
keys.key(["user", "other", "1"]);

const cache = new TypedCache<Specs>({ store: KeyValueStore.make("Memory", MemoryAdapter()), keys });
// @ts-expect-error loader must return the spec's value type
cache.get(["user", "seen", "1"], async () => "not a date");

async function inference() {
  const result = await cacheAside(KeyValueStore.make("Memory", MemoryAdapter()), profile("1"), async () => ({ name: "Ada" }));
  if (result.ok) expectType<Equal<typeof result.value, { name: string }>>();
  // @ts-expect-error loader must match BoundKey value
  cacheAside(KeyValueStore.make("Memory", MemoryAdapter()), profile("1"), async () => 42);
}
void inference;

test("type tests compile", () => {});

// EmailClient: `from` is required unless the sender has a default one.
{
  const plain = EmailClient.make("Plain", MemoryEmailAdapter());
  // @ts-expect-error from is required without a default
  void plain.send({ to: "a@example.com", subject: "s", text: "t" });
  const withFrom = EmailClient.make("WithFrom", MemoryEmailAdapter(), { from: "hi@example.com" });
  void withFrom.send({ to: "a@example.com", subject: "s", text: "t" });
  expectType<Equal<typeof withFrom._tag, "WithFrom">>();
}

// EmailClient: methods and options follow the adapter's capabilities.
{
  const full = EmailClient.make("Full", MemoryEmailAdapter());
  void full.sendBatch;
  void full.schedule;
  void full.cancel;
  void full.send({ from: "a@example.com", to: "b@example.com", subject: "s", text: "t" }, { idempotencyKey: "k" });

  const sendOnly = EmailClient.make("SendOnly", { send: async () => ({ messageId: "x" }) });
  // @ts-expect-error no sendBatch callback
  void sendOnly.sendBatch;
  // @ts-expect-error no schedule callback
  void sendOnly.schedule;
  // @ts-expect-error no cancel callback
  void sendOnly.cancel;
  // @ts-expect-error no idempotencyKeys capability
  void sendOnly.send({ from: "a@example.com", to: "b@example.com", subject: "s", text: "t" }, { idempotencyKey: "k" });

  // An annotation widens the optional callbacks away; `satisfies` keeps them.
  const annotated: EmailClientArgs = { send: async () => ({ messageId: "x" }), cancel: async () => {} };
  // @ts-expect-error widened by the annotation
  void EmailClient.make("Annotated", annotated).cancel;
  const kept = { send: async () => ({ messageId: "x" }), cancel: async () => {}, idempotencyKeys: true } satisfies EmailClientArgs;
  void EmailClient.make("Kept", kept).cancel;
  void EmailClient.make("Kept", kept).send({ from: "a@example.com", to: "b@example.com", subject: "s", text: "t" }, { idempotencyKey: "k" });
}

// ResultKysely: yielded builders produce their row types; withTransaction adds SqlError.
// Never called: make() needs a real instance.
export function kyselyTypes() {
  type KDB = { ticket: { id: number; owner: string } };
  const kdb = ResultKysely.make(null as unknown as Kysely<KDB>);
  const flow = Result.gen(async function* () {
    const rows = yield* kdb.selectFrom("ticket").select("owner");
    expectType<Equal<typeof rows, { owner: string }[]>>();
    const inserted = yield* kdb.insertInto("ticket").values({ id: 1, owner: "a" }).returning("id");
    expectType<Equal<typeof inserted, { id: number }[]>>();
    return rows.length;
  });
  expectType<Equal<typeof flow, AsyncResult<number, SqlError>>>();
  const tx = kdb.withTransaction(() => Result.ok("x"));
  expectType<Equal<typeof tx, AsyncResult<string, SqlError>>>();
  // @ts-expect-error transaction() is replaced by withTransaction
  void kdb.transaction;
}
