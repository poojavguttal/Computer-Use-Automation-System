import express from "express";
import { join } from "node:path";
import { setInputChannel } from "./inputChannel.js";
import { WebChannel } from "./webChannel.js";

export interface OperatorServer {
  channel: WebChannel;
  start(port: number): Promise<number>;
}

/** The local operator console: one static page, an SSE stream for pushing
 * prompts/log lines to it, and a plain POST endpoint for answers. Deliberately
 * a bare page rather than a full co-browsing console, per the brief's scope
 * note - the live ParaBank automation itself runs in its own real, separate
 * headed browser window, not embedded here. */
export function createOperatorServer(onQuery: (query: string) => void): OperatorServer {
  const app = express();
  app.use(express.json());
  app.use(express.static(join(process.cwd(), "src/ui/public")));

  const channel = new WebChannel();
  setInputChannel(channel);

  app.get("/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();
    channel.addClient(res);
  });

  app.post("/respond/:id", (req, res) => {
    const ok = channel.resolve(req.params.id, req.body ?? {});
    res.json({ ok });
  });

  app.post("/query", (req, res) => {
    const query = String((req.body as { query?: string })?.query ?? "").trim();
    if (!query) {
      res.status(400).json({ ok: false, error: "empty query" });
      return;
    }
    res.json({ ok: true });
    onQuery(query);
  });

  return {
    channel,
    start(port: number) {
      return new Promise((resolve) => {
        app.listen(port, () => resolve(port));
      });
    },
  };
}
