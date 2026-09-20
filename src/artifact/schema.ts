import { z } from "zod";

export const ConfidenceSchema = z.enum(["high", "medium", "low"]);
export type Confidence = z.infer<typeof ConfidenceSchema>;

/**
 * An ordered fallback chain for identifying one UI element, recorded in
 * priority order (index 0 = most robust). Replay tries each candidate in
 * turn and logs which tier actually resolved, so locator brittleness is
 * visible rather than silently masked.
 */
export const LocatorCandidateSchema = z.discriminatedUnion("strategy", [
  z.object({
    strategy: z.literal("role"),
    role: z.string(),
    name: z.string(),
    confidence: ConfidenceSchema,
    rationale: z.string(),
  }),
  z.object({
    strategy: z.literal("text"),
    text: z.string(),
    confidence: ConfidenceSchema,
    rationale: z.string(),
  }),
  z.object({
    strategy: z.literal("css"),
    selector: z.string(),
    confidence: ConfidenceSchema,
    rationale: z.string(),
  }),
  z.object({
    strategy: z.literal("xpath"),
    expression: z.string(),
    confidence: ConfidenceSchema,
    rationale: z.string(),
  }),
]);
export type LocatorCandidate = z.infer<typeof LocatorCandidateSchema>;

export const TargetSchema = z.object({
  candidates: z.array(LocatorCandidateSchema).min(1),
});
export type Target = z.infer<typeof TargetSchema>;

/** A step value is either a literal recorded during discovery, or a
 * reference to a named input parameter supplied at replay time. */
export const ValueRefSchema = z.union([
  z.object({ kind: z.literal("literal"), value: z.string() }),
  z.object({ kind: z.literal("param"), param: z.string() }),
]);
export type ValueRef = z.infer<typeof ValueRefSchema>;

export const ActionTypeSchema = z.enum([
  "navigate",
  "click",
  "fill",
  "select",
  "check",
  "waitFor",
  "extract",
  "assertText",
  "keyPress",
]);
export type ActionType = z.infer<typeof ActionTypeSchema>;

/** Shared shape for any point-in-time assertion: step postconditions,
 * outcome detection rules, and the capability's final checkpoint. */
export const ConditionSchema = z.object({
  description: z.string(),
  target: TargetSchema,
  expect: z.enum(["visible", "hidden", "textContains"]),
  text: z.string().optional(),
});
export type Condition = z.infer<typeof ConditionSchema>;

export const RiskLevelSchema = z.enum(["safe", "confirm", "blocked"]);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

export const StepSchema = z.object({
  id: z.string(),
  action: ActionTypeSchema,
  target: TargetSchema.optional(),
  value: ValueRefSchema.optional(),
  extract: z
    .object({
      outputName: z.string(),
      from: z.enum(["text", "value", "attribute"]),
      attribute: z.string().optional(),
    })
    .optional(),
  timeoutMs: z.number().int().positive().default(10000),
  waitStrategy: z.enum(["visible", "attached", "networkidle"]).default("visible"),
  riskLevel: RiskLevelSchema.default("safe"),
  postCondition: ConditionSchema.optional(),
});
export type Step = z.infer<typeof StepSchema>;

export const InputParamSchema = z.object({
  name: z.string(),
  type: z.enum(["string", "number", "boolean"]),
  required: z.boolean().default(true),
  description: z.string(),
  /** If true, this param's raw value must never be written to a log or
   * artifact in plaintext — see safety/redact.ts. */
  sensitive: z.boolean().default(false),
  default: z.string().optional(),
});
export type InputParam = z.infer<typeof InputParamSchema>;

export const OutputFieldSchema = z.object({
  name: z.string(),
  type: z.enum(["string", "number", "boolean"]),
  description: z.string(),
});
export type OutputField = z.infer<typeof OutputFieldSchema>;

/**
 * A named, detectable business/runtime outcome the capability can end in
 * (e.g. SUCCESS, NOT_FOUND, SESSION_EXPIRED). Declared here at the schema
 * level rather than left as an ad hoc replay-time decision, so replay can
 * report "no such member" as a legitimate result rather than a crash.
 */
export const OutcomeKindSchema = z.enum(["success", "business", "recoverable", "failure"]);
export type OutcomeKind = z.infer<typeof OutcomeKindSchema>;

export const OutcomeDefSchema = z.object({
  name: z.string(),
  kind: OutcomeKindSchema,
  detect: ConditionSchema,
  /** Which declared output names are populated when this outcome fires. */
  outputs: z.array(z.string()).default([]),
  description: z.string(),
  /** If set, this outcome is escalatable: replay pauses, asks a human for
   * a corrected value for this input param, and retries the whole run
   * with it - e.g. USERNAME_TAKEN -> "username". Omitted means this
   * outcome is just reported, not retried. */
  retryParam: z.string().optional(),
});
export type OutcomeDef = z.infer<typeof OutcomeDefSchema>;

/**
 * Typed but intentionally unbuilt: shows how one recorded capability could
 * be specialized per tenant/vendor-product variant without a full
 * re-record, without us building the multi-tenant machinery itself.
 * See REPORT.md, "Heterogeneity & multi-tenant".
 */
export const TenantOverrideSchema = z.object({
  tenantId: z.string(),
  stepOverrides: z
    .record(z.string(), z.object({ target: TargetSchema.optional() }))
    .default({}),
});
export type TenantOverride = z.infer<typeof TenantOverrideSchema>;

export const CapabilitySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  version: z.string(),
  target: z.object({
    app: z.string(),
    baseUrl: z.string().url(),
    entryPath: z.string(),
  }),
  inputSchema: z.array(InputParamSchema),
  outputSchema: z.array(OutputFieldSchema),
  outcomes: z.array(OutcomeDefSchema).min(1),
  steps: z.array(StepSchema).min(1),
  checkpoint: ConditionSchema,
  overrides: z.array(TenantOverrideSchema).default([]),
  provenance: z.object({
    discoveryRunId: z.string(),
    model: z.string(),
    recordedAt: z.string().datetime(),
  }),
});
export type Capability = z.infer<typeof CapabilitySchema>;
