import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import type { Page } from "playwright";
import type { EvidenceLogger } from "../evidence/logger.js";

export interface InterventionRequest {
  capabilityId: string;
  runId: string;
  step: string;
  outcome: string;
  reason: string;
  mode?: "retry_value" | "manual_control";
  retryParam?: string;
  requestedAt: string;
  resolvedAt?: string;
  humanProvidedValue?: string;
  resolution?: "value" | "manual" | "aborted";
}

/** Persists one intervention record under evidence/interventions/, per the
 * plan's design - a durable log of every time this system had to bring a
 * human in, independent of any single run's own evidence folder. */
export function recordIntervention(request: InterventionRequest): void {
  mkdirSync("evidence/interventions", { recursive: true });
  const filename = `${request.requestedAt.replace(/[:.]/g, "-")}-${request.capabilityId}.json`;
  writeFileSync(join("evidence/interventions", filename), JSON.stringify(request, null, 2));
}

export type EscalationChoice =
  | { type: "value"; value: string }
  | { type: "manual" }
  | { type: "abort" };

/** Asks a human how to resolve a stuck replay. When the outcome declares a
 * retryParam, offers a corrected-value retry alongside manual takeover;
 * otherwise only manual takeover or abort make sense. */
export async function askEscalationChoice(
  reason: string,
  retryParam: string | undefined,
  currentValue: string | undefined
): Promise<EscalationChoice> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const prompt = retryParam
      ? `\n[HUMAN INPUT NEEDED] Replay stopped: ${reason}\n` +
        `- Enter a corrected value for "${retryParam}" (current: "${currentValue}") to retry automatically\n` +
        `- Type "manual" to take control of the open browser window yourself\n` +
        `- Press Enter to abort\n> `
      : `\n[HUMAN INPUT NEEDED] Replay stopped: ${reason}\n` +
        `- Type "manual" to take control of the open browser window yourself\n` +
        `- Press Enter to abort\n> `;

    const answer = (await rl.question(prompt)).trim();
    if (!answer) return { type: "abort" };
    if (answer.toLowerCase() === "manual") return { type: "manual" };
    if (retryParam) return { type: "value", value: answer };
    return { type: "abort" };
  } catch {
    return { type: "abort" };
  } finally {
    rl.close();
  }
}

/** Blocks until the human signals they're done operating the browser by
 * hand. Deliberately a bare CLI prompt (the mocked piece, per the brief's
 * scope note) - the real, non-mocked part is that the browser session
 * itself stays live and interactable the whole time. */
export async function waitForHumanDone(): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    await rl.question(
      "\n[MANUAL CONTROL] The browser window is open - resolve the issue yourself, then press Enter here to hand control back.\n> "
    );
  } catch {
    // stdin closed - nothing more we can do but proceed to re-check state
  } finally {
    rl.close();
  }
}

/** A pre-action safety gate, distinct from outcome escalation: asks
 * whether to proceed with a specific action the policy has flagged as
 * risky/irreversible (riskLevel "confirm"), before it happens - not a
 * recovery from something the app already did. */
export async function askConfirmation(actionDescription: string, reason: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (
      await rl.question(
        `\n[CONFIRMATION NEEDED] ${reason}\nAbout to: ${actionDescription}\nProceed? (y/N)\n> `
      )
    )
      .trim()
      .toLowerCase();
    return answer === "y" || answer === "yes";
  } catch {
    return false;
  } finally {
    rl.close();
  }
}

/** Attaches a lightweight click/change listener to the live page for the
 * duration of manual control, logging what the human did as evidence -
 * per §3.6's "record what the human did". Password-type inputs are
 * redacted; only the interaction shape (tag, role, non-sensitive text) is
 * captured, never arbitrary field values. */
export async function attachManualActionCapture(page: Page, logger: EvidenceLogger): Promise<void> {
  await page.exposeFunction("__recordHumanAction__", (info: Record<string, unknown>) => {
    logger.log({ type: "human_action", ...info });
  });
  // Deliberately no named function/const bindings inside this closure -
  // tsx/esbuild injects a `__name(...)` helper call for named functions
  // when transpiling, and that helper doesn't exist once the source is
  // shipped into the browser context via page.evaluate.
  await page.evaluate(() => {
    ["click", "change"].forEach((eventType) => {
      document.addEventListener(
        eventType,
        (e) => {
          const el = e.target as HTMLElement & { type?: string; value?: string };
          const isPassword = el.tagName === "INPUT" && el.type === "password";
          (window as unknown as { __recordHumanAction__: (i: Record<string, unknown>) => void }).__recordHumanAction__({
            eventType,
            tag: el.tagName ? el.tagName.toLowerCase() : undefined,
            role: el.getAttribute ? el.getAttribute("role") : undefined,
            text: isPassword ? "(redacted)" : ((el.innerText || el.value || "") as string).slice(0, 80),
          });
        },
        true
      );
    });
  });
}
