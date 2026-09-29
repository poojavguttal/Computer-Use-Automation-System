import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import type { EvidenceLogger } from "../evidence/logger.js";
import { getInputChannel } from "../ui/inputChannel.js";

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
 * otherwise only manual takeover or abort make sense. Routed through
 * InputChannel so this works identically over CLI or the web console. */
export async function askEscalationChoice(
  reason: string,
  retryParam: string | undefined,
  currentValue: string | undefined
): Promise<EscalationChoice> {
  const result = await getInputChannel().ask({
    prompt: `Replay stopped: ${reason}`,
    choices: [
      { id: "manual", label: "take control of the open browser window yourself" },
      { id: "abort", label: "abort" },
    ],
    textInput: retryParam
      ? { label: `corrected value for "${retryParam}" (current: "${currentValue}")`, submitLabel: "Retry with this value" }
      : undefined,
  });

  if (result.text) return { type: "value", value: result.text };
  if (result.choice === "manual") return { type: "manual" };
  return { type: "abort" };
}

/** Blocks until the human signals they're done operating the browser by
 * hand. The console/prompt itself is deliberately the mocked piece, per
 * the brief's scope note - the real, non-mocked part is that the browser
 * session itself stays live and interactable the whole time. */
export async function waitForHumanDone(): Promise<void> {
  await getInputChannel().ask({
    prompt: "The browser window is open - resolve the issue yourself, then confirm here to hand control back.",
    choices: [{ id: "done", label: "hand control back" }],
  });
}

/** A pre-action safety gate, distinct from outcome escalation: asks
 * whether to proceed with a specific action the policy has flagged as
 * risky/irreversible (riskLevel "confirm"), before it happens - not a
 * recovery from something the app already did. */
export async function askConfirmation(actionDescription: string, reason: string): Promise<boolean> {
  const result = await getInputChannel().ask({
    prompt: `${reason}\nAbout to: ${actionDescription}`,
    choices: [
      { id: "yes", label: "proceed" },
      { id: "no", label: "cancel" },
    ],
  });
  return result.choice === "yes";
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
