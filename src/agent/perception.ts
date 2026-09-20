import type { Locator, Page } from "playwright";

export interface ObservedElement {
  ref: string;
  role: string;
  name: string;
  tag: string;
  extra?: string;
  /** False when `name` is a fallback (e.g. a select's `name` attribute,
   * used only for display since it has no real label) rather than a true
   * accessible name Playwright's getByRole(..., {name}) could match on. */
  nameIsAccessibleName: boolean;
  /** HTML id attribute, if present - some legacy forms (e.g. ParaBank's
   * <select> elements) have an id but no name attribute at all, so both
   * need to be captured independently as possible locator fallbacks. */
  htmlId?: string;
  /** HTML name attribute, if present. */
  nameAttr?: string;
}

export interface Observation {
  url: string;
  title: string;
  elements: ObservedElement[];
  refMap: Map<string, Locator>;
  text: string;
}

const INTERACTIVE_SELECTOR =
  'a, button, input, select, textarea, [role="button"], [role="link"], [role="textbox"]';

/** Accessibility-tree-style snapshot: every visible interactive element on
 * the page gets a ref valid for this turn only, plus its role/accessible
 * name. This is the "no clean DOM" grounding — the model acts on refs,
 * never on raw CSS/coordinates. */
export async function observe(page: Page): Promise<Observation> {
  const locators = await page.locator(INTERACTIVE_SELECTOR).all();
  const elements: ObservedElement[] = [];
  const refMap = new Map<string, Locator>();

  let i = 0;
  for (const loc of locators) {
    const visible = await loc.isVisible().catch(() => false);
    if (!visible) continue;

    const tag = await loc.evaluate((el) => el.tagName.toLowerCase());
    const type = await loc.getAttribute("type").catch(() => null);
    const role =
      (await loc.getAttribute("role").catch(() => null)) ??
      inferRole(tag, type);
    const { name, isAccessibleName } = await accessibleName(loc);
    const nameAttr = await loc.getAttribute("name").catch(() => null);
    const htmlId = await loc.getAttribute("id").catch(() => null);

    const extraParts = [
      nameAttr ? `name="${nameAttr}"` : null,
      htmlId ? `id="${htmlId}"` : null,
    ].filter(Boolean);

    i += 1;
    const ref = `e${i}`;
    elements.push({
      ref,
      role,
      name: name.trim().replace(/\s+/g, " ").slice(0, 80),
      tag,
      extra: extraParts.length > 0 ? extraParts.join(" ") : undefined,
      nameIsAccessibleName: isAccessibleName,
      nameAttr: nameAttr ?? undefined,
      htmlId: htmlId ?? undefined,
    });
    refMap.set(ref, loc);
  }

  const text = elements
    .map((e) => `${e.ref} [${e.role}] "${e.name}"${e.extra ? ` (${e.extra})` : ""}`)
    .join("\n");

  return { url: page.url(), title: await page.title(), elements, refMap, text };
}

function inferRole(tag: string, type: string | null): string {
  if (tag === "a") return "link";
  if (tag === "button") return "button";
  if (tag === "select") return "combobox";
  if (tag === "input") {
    if (type === "password") return "textbox (password)";
    if (type === "submit" || type === "button") return "button";
    if (type === "checkbox") return "checkbox";
    if (type === "radio") return "radio";
    return "textbox";
  }
  return tag;
}

interface NameResult {
  name: string;
  /** True only for signals Playwright's getByRole(..., {name}) can
   * actually match at replay time (aria-label, associated <label>,
   * placeholder, submit/button value, or real text content). */
  isAccessibleName: boolean;
}

async function accessibleName(loc: Locator): Promise<NameResult> {
  const ariaLabel = await loc.getAttribute("aria-label").catch(() => null);
  if (ariaLabel) return { name: ariaLabel, isAccessibleName: true };

  // A real <label for="id">/wrapping <label> is a stable, intentional
  // name. Check this before any text-content fallback.
  const labelText = await loc
    .evaluate((el) => (el as HTMLInputElement).labels?.[0]?.textContent ?? null)
    .catch(() => null);
  if (labelText?.trim()) return { name: labelText.trim(), isAccessibleName: true };

  const placeholder = await loc.getAttribute("placeholder").catch(() => null);
  if (placeholder) return { name: placeholder, isAccessibleName: true };

  const tag = await loc.evaluate((el) => el.tagName.toLowerCase());
  const type = await loc.getAttribute("type").catch(() => null);

  // Only submit/button-style inputs use `value` as their visible label
  // (e.g. <input type="submit" value="Log In">). Deliberately NOT read
  // for text/password/other inputs - never want a filled-in value
  // (including a secret) to leak into an observation/log.
  if (tag === "input" && (type === "submit" || type === "button")) {
    const value = await loc.getAttribute("value").catch(() => null);
    if (value) return { name: value, isAccessibleName: true };
  }

  // A <select>'s innerText is the CURRENTLY SELECTED option (or a
  // concatenation of all options in some renderers) - not a stable name,
  // and not something getByRole(..., {name}) would match either way.
  // Fall back to its `name` attribute for display only - the recorder
  // must not build a role-based locator from this.
  if (tag === "select") {
    const nameAttr = await loc.getAttribute("name").catch(() => null);
    return { name: nameAttr ?? "", isAccessibleName: false };
  }

  const text = await loc.innerText().catch(() => "");
  return { name: text, isAccessibleName: true };
}
