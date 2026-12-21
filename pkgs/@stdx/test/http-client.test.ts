import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { unwrapError } from "@d4ario0/stdx/Testing";
import { FormData, HttpBody, HttpClient, HttpStatus, MediaType, Panic, Result, Xml } from "@d4ario0/stdx";
import * as z from "zod";
import * as v from "valibot";

const Todo = z.object({
  userId: z.string(),
  id: z.number(),
  title: z.string(),
  completed: z.boolean(),
});
const todo = { userId: "u1", id: 1, title: "write tests", completed: false };

/** Records each request and answers with the handler's response. */
function server(handler: (request: Request) => Response | Promise<Response> = () => Response.json(todo)) {
  const requests: Request[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    return handler(request);
  };
  return { requests, fetch };
}

test("route strings set method and path; {name} params are filled and encoded", async () => {
  const { requests, fetch } = server();
  const api = HttpClient.make("https://example.org/v1/", {
    fetch,
    routes: {
      getTodo: HttpClient.get("/todos/{id}", { output: Todo }),
      list: { route: HttpClient.path("GET", "/todos") },
      remove: HttpClient.delete("/todos/{id}"),
    },
  });
  const value = (await api.getTodo({ params: { id: "a/b?#" } })).getOrThrow();
  assert.deepEqual(value, todo);
  (await api.list()).getOrThrow();
  (await api.remove({ params: { id: 7 } })).getOrThrow();
  assert.deepEqual(
    requests.map(r => `${r.method} ${r.url}`),
    ["GET https://example.org/v1/todos/a%2Fb%3F%23", "GET https://example.org/v1/todos", "DELETE https://example.org/v1/todos/7"],
  );
});

test("input validates, transforms and JSON encodes the body before sending", async () => {
  const { requests, fetch } = server(async request => Response.json(await request.json()));
  const api = HttpClient.make("https://example.org", {
    fetch,
    routes: {
      create: HttpClient.post("/todos", {
        input: Todo.extend({ id: z.string().transform(Number) }),
        output: Todo,
      }),
    },
  });
  const created = (await api.create({ body: { ...todo, id: "1" } })).getOrThrow();
  assert.deepEqual(created, todo);
  assert.equal(requests[0]!.headers.get("content-type"), "application/json");

  const invalid = await api.create({ body: { ...todo, id: 1 } as never });
  assert.equal(unwrapError(invalid)._tag, "SchemaError");
  assert.equal(requests.length, 1);
});

test("output errors: status before read, then JSON syntax, then schema", async () => {
  let reply = new Response("missing", { status: 404 });
  const api = HttpClient.make("https://example.org", {
    fetch: async () => reply,
    routes: { get: HttpClient.get("/x", { output: v.number() }) },
  });
  const missing = unwrapError(await api.get());
  assert.ok(missing instanceof HttpStatus.NotFoundError);
  assert.equal(await missing.response.text(), "missing");

  reply = new Response("?!");
  assert.equal(unwrapError(await api.get())._tag, "Json.JsonError");
  reply = Response.json("text");
  assert.equal(unwrapError(await api.get())._tag, "SchemaError");
});

test("a route without output returns the unread Response, status checked", async () => {
  let status = 200;
  const api = HttpClient.make("https://example.org", {
    fetch: async () => new Response("file", { status }),
    routes: { download: HttpClient.get("/file") },
  });
  const ok = (await api.download()).getOrThrow();
  assert.equal(ok.bodyUsed, false);
  assert.equal(await ok.text(), "file");
  status = 503;
  assert.equal(unwrapError(await api.download())._tag, "HttpStatus.ServiceUnavailableError");
});

test("options layer client, route, call: headers and query merge, the rest replace", async () => {
  const { requests, fetch } = server(() => new Response("", { status: 503 }));
  const api = HttpClient.make("https://example.org/api?key=k", {
    fetch,
    headers: { "x-app": "client", accept: "application/json" },
    query: { lang: "en" },
    retry: { attempts: 3, delay: 0 },
    routes: {
      retried: HttpClient.get("/a", { headers: { "x-app": "route" } }),
      once: HttpClient.get("/b", { retry: undefined }),
    },
  });
  await api.retried({ headers: { "x-call": "1" }, query: { page: 2 } });
  assert.equal(requests.length, 3);
  const first = requests[0]!;
  assert.equal(first.url, "https://example.org/api/a?key=k&lang=en&page=2");
  assert.equal(first.headers.get("x-app"), "route");
  assert.equal(first.headers.get("x-call"), "1");
  assert.equal(first.headers.get("accept"), "application/json");

  await api.once();
  assert.equal(requests.length, 4);
});

test("client and call signals both abort a call", async () => {
  const hang: typeof fetch = (_, init) =>
    new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
  const shutdown = new AbortController();
  const api = HttpClient.make("https://example.org", { fetch: hang, signal: shutdown.signal, routes: { ping: HttpClient.get("/ping") } });

  const call = new AbortController();
  const byCall = api.ping({ signal: call.signal });
  call.abort();
  assert.equal(unwrapError(await byCall)._tag, "HttpClient.AbortError");

  const byClient = api.ping();
  shutdown.abort();
  assert.equal(unwrapError(await byClient)._tag, "HttpClient.AbortError");
});

test("Fetch errors pass through: BadUrlError for a bad param, auth on every call", async () => {
  const { requests, fetch } = server();
  const api = HttpClient.make("https://example.org", {
    fetch,
    auth: { type: "bearer", token: "t" },
    routes: { get: HttpClient.get("/todos/{id}") },
  });
  assert.equal(unwrapError(await api.get({ params: { id: ".." } }))._tag, "Fetch.BadUrlError");
  (await api.get({ params: { id: 1 } })).getOrThrow();
  assert.equal(requests[0]!.headers.get("authorization"), "Bearer t");
});

test("path() rejects an unknown method or a relative path with a Panic", () => {
  assert.throws(() => HttpClient.path("FETCH" as never, "/x"), Panic);
  assert.throws(() => HttpClient.path("GET", "x" as never), Panic);
  assert.deepEqual(HttpClient.path("PUT", "/x"), { method: "PUT", path: "/x" });
  assert.ok(Object.isFrozen(HttpClient.path("PUT", "/x")));
});

test("verb helpers set the method and keep route options", async () => {
  const { requests, fetch } = server(() => new Response());
  const verbs = ["get", "post", "put", "patch", "delete", "head", "options", "query"] as const;
  const routes = Object.fromEntries(verbs.map(verb => [verb, (HttpClient[verb] as HttpClient.Verb<HttpClient.Method>)("/r", { headers: { "x-verb": verb } })]));
  const api = HttpClient.make("https://example.org", { fetch, routes });
  for (const verb of verbs) (await api[verb]!()).getOrThrow();
  assert.deepEqual(
    requests.map(r => `${r.method} ${r.headers.get("x-verb")}`),
    verbs.map(verb => `${verb.toUpperCase()} ${verb}`),
  );
});

test("FormData built at the call site; input only types the body", async () => {
  const { requests, fetch } = server(async request => {
    const form = await request.formData();
    return Response.json({ name: form.get("name"), size: (form.get("file") as File).size });
  });
  const api = HttpClient.make("https://example.org", {
    fetch,
    routes: {
      upload: HttpClient.post("/files", {
        input: z.instanceof(FormData.Native),
        output: z.object({
          name: z.string(),
          size: z.number(),
        }),
      }),
    },
  });
  const file = new File(["abc"], "a.txt");
  const sent = await api.upload({ body: FormData.fromRecord({ name: "a", file }) });
  assert.deepEqual(sent.getOrThrow(), { name: "a", size: 3 });
  assert.match(requests[0]!.headers.get("content-type")!, /^multipart\/form-data; boundary=/);

  const wrong = await api.upload({ body: "name=a" as never });
  assert.equal(unwrapError(wrong)._tag, "SchemaError");
  assert.equal(requests.length, 1);
});

test("without input, BodyInit passes through and plain objects are JSON", async () => {
  const { requests, fetch } = server(() => new Response());
  const api = HttpClient.make("https://example.org", { fetch, routes: { send: HttpClient.post("/send") } });
  await api.send({ body: "raw" });
  await api.send({ body: new URLSearchParams({ a: "1" }) });
  await api.send({ body: { a: 1 } });
  await api.send({ body: [1, 2], headers: { "content-type": "application/json-patch+json" } });
  assert.deepEqual(
    await Promise.all(requests.map(async r => [r.headers.get("content-type"), await r.text()])),
    [
      ["text/plain;charset=UTF-8", "raw"],
      ["application/x-www-form-urlencoded;charset=UTF-8", "a=1"],
      ["application/json", '{"a":1}'],
      ["application/json-patch+json", "[1,2]"],
    ],
  );
  assert.equal(unwrapError(await api.send({ body: { n: 1n } }))._tag, "Json.JsonError");
  assert.equal(requests.length, 4);
});

test("XML in and out: Xml.Element canonical at the call site, Xml.decode in output", async () => {
  const { requests, fetch } = server(async request => {
    const id = Xml.parse(await request.text()).getOrThrow().getValue("id");
    return new Response(`<receipt><id>${id}</id><total>9.5</total></receipt>`, { headers: { "content-type": MediaType.xml } });
  });
  const Receipt = z.object({
    id: z.string(),
    total: z.number(),
  });
  const api = HttpClient.make("https://example.org", {
    fetch,
    routes: {
      submit: HttpClient.post("/submit", {
        headers: { "content-type": MediaType.xml },
        output: response => Result.gen(async function* () {
          const ok = yield* HttpStatus.check(response);
          const xml = yield* HttpBody.text(ok);
          return Xml.decode(Receipt, xml);
        }),
      }),
    },
  });
  const doc = new Xml.Element("order").add(Xml.Element.leaf("id", "A-1"));
  const receipt: { id: string; total: number } = (await api.submit({ body: doc.canonical().getOrThrow() })).getOrThrow();
  assert.deepEqual(receipt, { id: "A-1", total: 9.5 });
  assert.equal(requests[0]!.headers.get("content-type"), MediaType.xml);
});

test("output function sees non-2xx responses and decides (SOAP fault in a 500)", async () => {
  const fault = "<Envelope><Body><Fault><faultcode>soap:Client</faultcode></Fault></Body></Envelope>";
  const api = HttpClient.make("https://example.org", {
    fetch: async () => new Response(fault, { status: 500 }),
    routes: {
      call: HttpClient.post("/ws", {
        output: response => HttpBody.text(response).flatMap(xml => {
          const code = Xml.parse(xml).getOrThrow().find("faultcode")?.value();
          return code ? Result.error({ _tag: "Fault" as const, code }) : Result.ok(xml);
        }),
      }),
    },
  });
  assert.deepEqual(unwrapError(await api.call()), { _tag: "Fault", code: "soap:Client" });
});

test("output function: text with an explicit status check", async () => {
  let status = 200;
  const api = HttpClient.make("https://example.org", {
    fetch: async () => new Response("# readme", { status }),
    routes: {
      readme: HttpClient.get("/README", {
        output: response => Result.gen(async function* () {
          return HttpBody.text(yield* HttpStatus.check(response));
        }),
      }),
    },
  });
  assert.equal((await api.readme()).getOrThrow(), "# readme");
  status = 404;
  assert.equal(unwrapError(await api.readme())._tag, "HttpStatus.NotFoundError");
});

// Type-level contract.
async function types() {
  const api = HttpClient.make("https://example.org", {
    routes: {
      get: HttpClient.get("/todos/{id}", { output: Todo }),
      create: HttpClient.post("/todos", { input: Todo, output: Todo }),
      plain: { route: HttpClient.path("HEAD", "/health") },
    },
  });
  const value: z.output<typeof Todo> = (await api.get({ params: { id: 1 } })).getOrThrow();
  const response: Response = (await api.plain()).getOrThrow();
  // @ts-expect-error params required
  await api.get();
  // @ts-expect-error wrong param key
  await api.get({ params: { other: 1 } });
  // @ts-expect-error body required by input
  await api.create();
  // @ts-expect-error body must match input
  await api.create({ body: { id: 1 } });
  // @ts-expect-error unknown method
  HttpClient.path("FETCH", "/x");
  // @ts-expect-error path needs a leading slash
  HttpClient.get("todos");
  // @ts-expect-error a route needs a Path, not a string
  HttpClient.make("https://example.org", { routes: { x: { route: "/x" } } });
  void value;
  void response;

  const fns = HttpClient.make("https://example.org", {
    routes: {
      form: HttpClient.post("/f", { input: z.instanceof(FormData.Native) }),
      text: HttpClient.get("/t", { output: (r: Response) => HttpBody.text(r) }),
    },
  });
  // @ts-expect-error body typed by the input schema
  await fns.form({ body: "x" });
  await fns.form({ body: FormData.fromRecord({ a: "1" }) });
  // @ts-expect-error without input, body is a BodyInit or JSON value
  await api.plain({ body: 1 });
  const text = await fns.text();
  const s: string = text.getOrThrow();
  // A decoder owns status handling, so ResponseError is not in its union.
  if (!text.ok) {
    const tag: "HttpBody.ReadError" | "Json.JsonError" | "HttpClient.FetchError" | "HttpClient.AbortError" | "HttpClient.TimeoutError" | "Fetch.BadUrlError" | "Schedule.InvalidPolicy" = text.error._tag;
    void tag;
  }
  void s;
}
void types;
