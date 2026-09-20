import type { Page } from "playwright";
import type { Condition, OutcomeDef } from "../artifact/schema.js";
import { resolveTarget } from "./locator.js";

/** Checks one Condition (used for both the artifact's checkpoint and each
 * outcome's detect rule) against the current page state. */
export async function checkCondition(page: Page, condition: Condition, timeoutMs = 5000): Promise<boolean> {
  const resolution = await resolveTarget(page, condition.target, timeoutMs);

  if (condition.expect === "hidden") {
    return resolution === null;
  }
  if (resolution === null) return false;

  if (condition.expect === "visible") {
    return resolution.locator.isVisible();
  }
  if (condition.expect === "textContains" && condition.text) {
    const text = await resolution.locator.innerText().catch(() => "");
    return text.includes(condition.text);
  }
  return false;
}

/** Evaluates each declared outcome in order and returns the first whose
 * detect condition matches the current page - e.g. SUCCESS, or a business
 * outcome like USERNAME_TAKEN. Returns null if none match (a genuine
 * unrecognized state, distinct from a declared business outcome). */
export async function matchOutcome(page: Page, outcomes: OutcomeDef[]): Promise<OutcomeDef | null> {
  for (const outcome of outcomes) {
    if (await checkCondition(page, outcome.detect)) {
      return outcome;
    }
  }
  return null;
}
