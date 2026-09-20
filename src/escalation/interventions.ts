import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";

export interface InterventionRequest {
  capabilityId: string;
  runId: string;
  step: string;
  outcome: string;
  reason: string;
  retryParam: string;
  requestedAt: string;
  resolvedAt?: string;
  humanProvidedValue?: string;
  aborted?: boolean;
}

/** Persists one intervention record under evidence/interventions/, per the
 * plan's design - a durable log of every time this system had to bring a
 * human in, independent of any single run's own evidence folder. */
export function recordIntervention(request: InterventionRequest): void {
  mkdirSync("evidence/interventions", { recursive: true });
  const filename = `${request.requestedAt.replace(/[:.]/g, "-")}-${request.capabilityId}.json`;
  writeFileSync(join("evidence/interventions", filename), JSON.stringify(request, null, 2));
}

/** Pauses for a human to provide a corrected input value. The live browser
 * (when running headed) stays open and interactable the whole time - this
 * is the same session, not a fresh one, satisfying the "operate the same
 * live session" requirement even though the console itself is a bare CLI
 * prompt rather than a full operator UI. */
export async function askForRetryValue(
  paramName: string,
  currentValue: string | undefined,
  reason: string
): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(
      `\n[HUMAN INPUT NEEDED] Replay stopped: ${reason}\n` +
        `Enter a corrected value for "${paramName}" (current: "${currentValue}") to retry, ` +
        `or press Enter to abort.\n> `
    );
    return answer.trim();
  } catch {
    // stdin closed/EOF (e.g. no interactive terminal attached) - treat the
    // same as an explicit abort rather than leaving the caller hanging.
    return "";
  } finally {
    rl.close();
  }
}
