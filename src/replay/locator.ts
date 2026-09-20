import type { Locator, Page } from "playwright";
import type { LocatorCandidate, Target } from "../artifact/schema.js";

export interface LocatorResolution {
  locator: Locator;
  candidate: LocatorCandidate;
  tier: number;
  ambiguous: boolean;
}

/** Tries each candidate in an artifact's Target in priority order, returning
 * the first that resolves to at least one element. This is the replay-time
 * half of the record-time locator chain: whichever tier actually works is
 * logged, so locator brittleness shows up in evidence rather than being
 * silently masked by the fallback. */
export async function resolveTarget(
  page: Page,
  target: Target,
  timeoutMs: number
): Promise<LocatorResolution | null> {
  for (let i = 0; i < target.candidates.length; i++) {
    const candidate = target.candidates[i];
    const locator = toLocator(page, candidate);

    try {
      await locator.first().waitFor({ state: "attached", timeout: timeoutMs });
    } catch {
      continue; // this tier didn't resolve in time - try the next fallback
    }

    const count = await locator.count();
    if (count === 0) continue;

    return { locator: locator.first(), candidate, tier: i, ambiguous: count > 1 };
  }
  return null;
}

function toLocator(page: Page, candidate: LocatorCandidate): Locator {
  switch (candidate.strategy) {
    case "role":
      return page.getByRole(candidate.role as Parameters<Page["getByRole"]>[0], {
        name: candidate.name,
      });
    case "text":
      return page.getByText(candidate.text, { exact: false });
    case "css":
      return page.locator(candidate.selector);
    case "xpath":
      return page.locator(`xpath=${candidate.expression}`);
  }
}
