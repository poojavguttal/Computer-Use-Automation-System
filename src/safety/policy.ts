import { existsSync, readFileSync } from "node:fs";
import type { RiskLevel } from "../artifact/schema.js";

/** Explicit, configurable allowlist per §3.4 - loaded from a plain JSON
 * file an operator can review/edit without touching code. Nothing in this
 * system may act outside these bounds. */
export interface SafetyPolicy {
  allowedDomains: string[];
  allowedActionTypes: string[];
  /** URL path substrings that are always blocked outright, regardless of
   * declared risk tier - e.g. ParaBank's own Admin Page, which can wipe
   * the shared demo database for every other person using the site. This
   * is a real, not hypothetical, irreversible action available on our
   * actual target surface. */
  blockedRoutes: string[];
}

const DEFAULT_POLICY_PATH = "config/allowlist.json";

export function loadPolicy(path: string = DEFAULT_POLICY_PATH): SafetyPolicy {
  if (!existsSync(path)) {
    throw new Error(`Safety policy file not found at "${path}" - refusing to run without an explicit allowlist.`);
  }
  return JSON.parse(readFileSync(path, "utf-8"));
}

export interface PolicyCheckInput {
  url: string;
  actionType: string;
  /** The artifact/agent's own risk assessment for this action, if known.
   * Steps default to "safe" unless a human reviewer has marked otherwise -
   * see recorder.ts and the artifact schema. */
  declaredRiskLevel?: RiskLevel;
}

export type PolicyVerdict =
  | { decision: "allow" }
  | { decision: "confirm"; reason: string }
  | { decision: "block"; reason: string };

/** The single gate every action - discovery or replay - passes through
 * before it's allowed to touch the live page. Domain/action-type/route
 * checks are hard blocks (outside the allowlist entirely); a step's own
 * declared riskLevel additionally escalates safe-but-in-scope actions to
 * "confirm" or "block" per §3.4's safe-vs-risky distinction. */
export function checkPolicy(policy: SafetyPolicy, input: PolicyCheckInput): PolicyVerdict {
  let host: string;
  let path: string;
  try {
    const u = new URL(input.url);
    host = u.hostname;
    path = u.pathname;
  } catch {
    return { decision: "block", reason: `Could not parse URL "${input.url}".` };
  }

  if (!policy.allowedDomains.some((d) => host === d || host.endsWith(`.${d}`))) {
    return { decision: "block", reason: `Domain "${host}" is not in the allowlist (${policy.allowedDomains.join(", ")}).` };
  }

  if (!policy.allowedActionTypes.includes(input.actionType)) {
    return { decision: "block", reason: `Action type "${input.actionType}" is not in the allowed action list.` };
  }

  const blockedRoute = policy.blockedRoutes.find((r) => path.includes(r));
  if (blockedRoute) {
    return { decision: "block", reason: `Route "${path}" is explicitly blocked (matches "${blockedRoute}").` };
  }

  if (input.declaredRiskLevel === "blocked") {
    return { decision: "block", reason: "This step is declared blocked (irreversible/high-risk) in the capability artifact." };
  }
  if (input.declaredRiskLevel === "confirm") {
    return {
      decision: "confirm",
      reason: "This step is declared as requiring human confirmation (risky/irreversible) in the capability artifact.",
    };
  }

  return { decision: "allow" };
}
