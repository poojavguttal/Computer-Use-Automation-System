/** The single shared redaction utility - used before anything (evidence
 * logs, intervention records, artifacts) is persisted, per §3.4: "never
 * persist secrets or raw sensitive data... into artifacts or logs."
 * Centralized deliberately rather than re-implemented per call site. */
export function redactParams(
  inputSchema: { name: string; sensitive: boolean }[],
  params: Record<string, string>
): Record<string, string> {
  const sensitiveNames = new Set(inputSchema.filter((p) => p.sensitive).map((p) => p.name));
  return Object.fromEntries(Object.entries(params).map(([k, v]) => [k, sensitiveNames.has(k) ? "***" : v]));
}

/** Scans free text (e.g. a log message, an error string) for any known
 * secret value and masks it - a defense-in-depth backstop for cases where
 * a sensitive value could leak into text we didn't explicitly redact by
 * field name (e.g. a Playwright error message that happens to echo back
 * what was typed). */
export function redactText(text: string, secretValues: string[]): string {
  let out = text;
  for (const s of secretValues) {
    if (s) out = out.split(s).join("***");
  }
  return out;
}
