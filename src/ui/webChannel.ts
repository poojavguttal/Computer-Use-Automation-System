import { randomUUID } from "node:crypto";
import type { Response } from "express";
import type { AskOptions, AskResult, FormField, InputChannel } from "./inputChannel.js";

/** Web-backed InputChannel: prompts are pushed to any connected browser
 * tab over Server-Sent Events, and answers arrive back over a normal POST
 * that resolves the matching pending promise. Same InputChannel contract
 * as the CLI version - engine.ts/interventions.ts/invoke.ts don't know or
 * care which one is active. */
export class WebChannel implements InputChannel {
  private clients: Response[] = [];
  private pending = new Map<string, (value: any) => void>();

  addClient(res: Response): void {
    this.clients.push(res);
    res.on("close", () => {
      this.clients = this.clients.filter((c) => c !== res);
    });
  }

  private broadcast(event: Record<string, unknown>): void {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of this.clients) client.write(data);
  }

  notify(message: string, kind: "info" | "error" | "success" = "info"): void {
    this.broadcast({ type: "notify", message, kind });
  }

  ask(options: AskOptions): Promise<AskResult> {
    const id = randomUUID();
    this.broadcast({ type: "ask", id, ...options });
    return new Promise((resolve) => this.pending.set(id, resolve));
  }

  askForm(prompt: string, fields: FormField[]): Promise<Record<string, string>> {
    const id = randomUUID();
    this.broadcast({ type: "askForm", id, prompt, fields });
    return new Promise((resolve) => this.pending.set(id, resolve));
  }

  /** Called by the /respond/:id route when the browser posts an answer. */
  resolve(id: string, value: unknown): boolean {
    const resolver = this.pending.get(id);
    if (!resolver) return false;
    resolver(value);
    this.pending.delete(id);
    return true;
  }
}
