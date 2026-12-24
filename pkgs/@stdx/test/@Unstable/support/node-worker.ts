// Worker entry that imports the Node adapters, as a Worker with nodejs_compat may. Bundled by bundle-worker.ts.
import { Logging, Logger } from "@d4ario0/stdx";
import { NodeLogContext } from "@d4ario0/stdx/node";

const sink = Logging.Sink.memory();
const log = Logger.make({ sink, context: NodeLogContext.current });

export default {
  async fetch(request: Request) {
    const id = new URL(request.url).searchParams.get("id")!;
    return NodeLogContext.run({ requestId: id }, async () => {
      log.info("start");
      await scheduler.wait(Number(new URL(request.url).searchParams.get("wait")));
      log.info("end");
      return Response.json(sink.records.filter(r => r.fields.requestId === id).map(r => [r.message, r.fields.requestId]));
    });
  },
};

declare const scheduler: { wait(ms: number): Promise<void> };
