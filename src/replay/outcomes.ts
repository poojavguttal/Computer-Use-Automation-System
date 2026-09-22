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

/** Generic, engine-level check (not declared per-artifact) for ParaBank's
 * own "An internal error has occurred and has been logged." banner - a
 * site-wide failure mode we've observed repeatedly across unrelated flows
 * (registration, login), not something specific to any one capability's
 * business logic, so every artifact shouldn't have to redeclare it. */
export async function detectSiteError(page: Page): Promise<string | null> {
  const visible = await page
    .getByText("An internal error has occurred", { exact: false })
    .isVisible()
    .catch(() => false);
  return visible ? "ParaBank returned its own internal server error page - a third-party site issue, not a problem with the recorded flow." : null;
}
