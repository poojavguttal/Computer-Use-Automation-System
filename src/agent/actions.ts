import type { Page } from "playwright";
import { checkPolicy, loadPolicy } from "../safety/policy.js";
import type { Observation } from "./perception.js";

export interface ActionResult {
  ok: boolean;
  detail: string;
  value?: string;
}

/** Executes one model-chosen tool call against the live page, resolving
 * its ref against this turn's Observation (refs are not stable across
 * turns, so acting on a stale ref is treated as a failed resolution).
 * Every action is gated by the same allowlist replay uses - the agent
 * must not act outside it either (§3.4). A blocked action is reported
 * back as a normal failed action, which the model sees like any other
 * failure and can react to (try something else, or escalate). */
export async function executeAction(
  page: Page,
  observation: Observation,
  toolName: string,
  args: Record<string, unknown>,
  secrets: Record<string, string> = {}
): Promise<ActionResult> {
  const policy = loadPolicy();
  const checkUrl = toolName === "navigate" ? String(args.url ?? page.url()) : page.url();
  const verdict = checkPolicy(policy, { url: checkUrl, actionType: toolName });
  if (verdict.decision === "block") {
    return { ok: false, detail: `Blocked by safety policy: ${verdict.reason}` };
  }

  try {
    switch (toolName) {
      case "fillSecret": {
        const loc = observation.refMap.get(String(args.ref));
        if (!loc) return { ok: false, detail: `Unknown ref: ${args.ref}` };
        const secretName = String(args.secretName);
        const value = secrets[secretName];
        if (value === undefined) return { ok: false, detail: `Unknown secret: "${secretName}"` };
        await loc.fill(value, { timeout: 10000 });
        // Never include the actual value here - this string is logged.
        return { ok: true, detail: `Filled ${args.ref} with secret "${secretName}"` };
      }
      case "click": {
        const loc = observation.refMap.get(String(args.ref));
        if (!loc) return { ok: false, detail: `Unknown ref: ${args.ref}` };
        await loc.click({ timeout: 10000 });
        return { ok: true, detail: `Clicked ${args.ref}` };
      }
      case "fill": {
        const loc = observation.refMap.get(String(args.ref));
        if (!loc) return { ok: false, detail: `Unknown ref: ${args.ref}` };
        await loc.fill(String(args.value), { timeout: 10000 });
        return { ok: true, detail: `Filled ${args.ref} with "${args.value}"` };
      }
      case "select": {
        const loc = observation.refMap.get(String(args.ref));
        if (!loc) return { ok: false, detail: `Unknown ref: ${args.ref}` };
        const value = String(args.value);
        await loc
          .selectOption({ label: value }, { timeout: 10000 })
          .catch(() => loc.selectOption(value, { timeout: 10000 }));
        return { ok: true, detail: `Selected "${value}" in ${args.ref}` };
      }
      case "navigate": {
        await page.goto(String(args.url), { waitUntil: "networkidle", timeout: 20000 });
        return { ok: true, detail: `Navigated to ${args.url}` };
      }
      case "extract": {
        const loc = observation.refMap.get(String(args.ref));
        if (!loc) return { ok: false, detail: `Unknown ref: ${args.ref}` };
        const value = (
          await loc.innerText().catch(() => loc.inputValue().catch(() => ""))
        ).trim();
        return { ok: true, detail: `Extracted "${value}" as ${args.name}`, value };
      }
      default:
        return { ok: false, detail: `Unsupported action: ${toolName}` };
    }
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}
