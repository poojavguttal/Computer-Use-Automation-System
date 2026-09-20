import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";

export type EvidenceKind = "discovery" | "replay" | "manual";

export interface LogEvent {
  ts: string;
  runId: string;
  type: string;
  [key: string]: unknown;
}

/** Structured JSONL action log + screenshot capture for one run, filed
 * under evidence/<kind>/<runId>/ per the artifact/evidence layout. */
export class EvidenceLogger {
  readonly dir: string;
  private readonly logPath: string;
  private screenshotCount = 0;

  constructor(
    readonly runId: string,
    kind: EvidenceKind
  ) {
    this.dir = join("evidence", kind, runId);
    mkdirSync(join(this.dir, "screenshots"), { recursive: true });
    this.logPath = join(this.dir, "logs.jsonl");
  }

  log(event: { type: string } & Record<string, unknown>): void {
    const entry: LogEvent = { ts: new Date().toISOString(), runId: this.runId, ...event };
    appendFileSync(this.logPath, JSON.stringify(entry) + "\n");
  }

  async screenshot(page: Page, label: string): Promise<string> {
    this.screenshotCount += 1;
    const filename = `${String(this.screenshotCount).padStart(2, "0")}-${label}.png`;
    const path = join(this.dir, "screenshots", filename);
    await page.screenshot({ path, fullPage: true }).catch(() => {});
    this.log({ type: "screenshot", label, path });
    return path;
  }
}
