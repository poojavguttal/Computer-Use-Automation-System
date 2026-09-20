import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ObservedElement } from "../agent/perception.js";
import {
  CapabilitySchema,
  type Capability,
  type Condition,
  type InputParam,
  type LocatorCandidate,
  type OutcomeDef,
  type OutputField,
  type Step,
  type Target,
  type ValueRef,
} from "./schema.js";

export interface RecordOptions {
  id: string;
  name: string;
  description: string;
  version?: string;
  /** Same params map passed to discover() - used to detect which literal
   * fill/select values were actually caller-supplied parameters. */
  params?: Record<string, string>;
}

interface LogEvent {
  type: string;
  [key: string]: unknown;
}

const ACTIONS_WITH_TARGET = new Set(["click", "fill", "fillSecret", "select", "extract"]);

/** Turns a discovery run's evidence log into a typed, reusable Capability
 * artifact: each acted-on element becomes a durable LocatorCandidate chain
 * (not the run's ephemeral refs), and literal values that match a supplied
 * param/secret become parameter references instead of hardcoded literals. */
export function recordCapability(runId: string, opts: RecordOptions): Capability {
  const logPath = join("evidence", "discovery", runId, "logs.jsonl");
  const events: LogEvent[] = readFileSync(logPath, "utf-8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  const runStart = events.find((e) => e.type === "run_start");
  if (!runStart) throw new Error(`No run_start event found in ${logPath}`);
  const startUrl = new URL(String(runStart.startUrl));

  const params = opts.params ?? {};
  const paramsUsed = new Set<string>();
  const secretsUsed = new Set<string>();
  const outputFields: OutputField[] = [];
  const steps: Step[] = [];

  let latestElements: Map<string, ObservedElement> = new Map();
  let finishedSummary: string | undefined;

  for (let i = 0; i < events.length; i++) {
    const event = events[i];

    if (event.type === "observation") {
      latestElements = new Map(
        (event.elements as ObservedElement[]).map((el) => [el.ref, el])
      );
      continue;
    }

    if (event.type === "run_end" && event.status === "finished") {
      finishedSummary = String(event.summary ?? "");
      continue;
    }

    if (event.type !== "decision") continue;
    const tool = String(event.tool);
    if (!ACTIONS_WITH_TARGET.has(tool)) continue;

    const result = events[i + 1];
    if (result?.type !== "action_result" || result.ok !== true) continue;

    const args = event.args as Record<string, unknown>;
    const el = latestElements.get(String(args.ref));
    if (!el) continue;

    const target = buildTarget(el);
    const step = buildStep(`s${steps.length + 1}`, tool, args, target, params, paramsUsed, secretsUsed);
    if (step) steps.push(step);

    if (tool === "extract") {
      const outputName = String(args.name);
      outputFields.push({ name: outputName, type: "string", description: `Extracted from ${el.role} "${el.name}".` });
    }
  }

  if (steps.length === 0) {
    throw new Error(`No recordable steps found for run ${runId} - was it a successful run?`);
  }

  const inputSchema: InputParam[] = [
    ...[...paramsUsed].map(
      (name): InputParam => ({
        name,
        type: "string",
        required: true,
        description: `Provided value for "${name}".`,
        sensitive: false,
      })
    ),
    ...[...secretsUsed].map(
      (name): InputParam => ({
        name,
        type: "string",
        required: true,
        description: `Sensitive value for "${name}" - never logged or persisted in plaintext.`,
        sensitive: true,
      })
    ),
  ];

  // Heuristic checkpoint/outcome: the last extract step's target is what
  // proves the goal actually completed (e.g. the confirmation screen's
  // account-number field), rather than trusting the model's self-reported
  // finish() alone.
  const lastExtractStep = [...steps].reverse().find((s) => s.action === "extract");
  const checkpointCondition: Condition = lastExtractStep
    ? {
        description: `"${lastExtractStep.extract?.outputName}" is visible, confirming the flow reached its end state.`,
        target: lastExtractStep.target!,
        expect: "visible",
      }
    : {
        description: "Final step completed without error.",
        target: steps[steps.length - 1].target ?? { candidates: [] },
        expect: "visible",
      };

  const outcomes: OutcomeDef[] = [
    {
      name: "SUCCESS",
      kind: "success",
      detect: checkpointCondition,
      outputs: outputFields.map((o) => o.name),
      description: finishedSummary ?? "The flow completed successfully.",
    },
  ];

  const capability: Capability = {
    id: opts.id,
    name: opts.name,
    description: opts.description,
    version: opts.version ?? "1.0.0",
    target: {
      app: startUrl.hostname,
      baseUrl: `${startUrl.protocol}//${startUrl.host}`,
      entryPath: startUrl.pathname,
    },
    inputSchema,
    outputSchema: outputFields,
    outcomes,
    steps,
    checkpoint: checkpointCondition,
    overrides: [],
    provenance: {
      discoveryRunId: runId,
      model: String(runStart.llmProvider ?? "unknown"),
      recordedAt: new Date().toISOString(),
    },
  };

  const validated = CapabilitySchema.parse(capability);
  mkdirSync("artifacts", { recursive: true });
  const outPath = join("artifacts", `${opts.id}.v1.json`);
  writeFileSync(outPath, JSON.stringify(validated, null, 2));
  console.log(`Wrote capability artifact: ${outPath}`);

  return validated;
}

function normalizeRole(role: string): string {
  return role.split(" ")[0];
}

export function buildTarget(el: ObservedElement): Target {
  const candidates: LocatorCandidate[] = [];

  // Only a genuine accessible name (aria-label/associated label/etc.) is
  // safe to record as a "role" locator - Playwright's getByRole(...,
  // {name}) matches the computed accessible name, not any arbitrary
  // display string, so a fallback name (e.g. a <select>'s own `name`
  // attribute) would build a candidate that can never resolve.
  if (el.name && el.nameIsAccessibleName) {
    candidates.push({
      strategy: "role",
      role: normalizeRole(el.role),
      name: el.name,
      confidence: "high",
      rationale: "Accessible role + name; survives markup/CSS changes as long as the visible label is unchanged.",
    });
  }

  const roleConfidence = el.name && el.nameIsAccessibleName ? "medium" : "high";

  if (el.nameAttr) {
    candidates.push({
      strategy: "css",
      selector: `${el.tag}[name="${el.nameAttr}"]`,
      confidence: roleConfidence,
      rationale: `Fallback on the '${el.tag}[name]' attribute - legacy server-rendered forms typically keep this stable even when layout changes.`,
    });
  }

  // Some legacy markup (e.g. ParaBank's <select> elements) has an id but
  // no name attribute at all - both need to be tried independently, not
  // just name, or elements like that end up with no working fallback.
  if (el.htmlId) {
    candidates.push({
      strategy: "css",
      selector: `#${el.htmlId}`,
      confidence: roleConfidence,
      rationale: "Fallback on the element's id attribute, used when no name attribute is present.",
    });
  }

  if (candidates.length === 0) {
    candidates.push({
      strategy: "text",
      text: el.name || el.ref,
      confidence: "low",
      rationale: "No accessible name or name attribute was available; least-robust fallback.",
    });
  }

  return { candidates };
}

function resolveValue(
  literal: string,
  params: Record<string, string>,
  paramsUsed: Set<string>
): ValueRef {
  const matchedParam = Object.entries(params).find(([, v]) => v === literal)?.[0];
  if (matchedParam) {
    paramsUsed.add(matchedParam);
    return { kind: "param", param: matchedParam };
  }
  return { kind: "literal", value: literal };
}

function buildStep(
  id: string,
  tool: string,
  args: Record<string, unknown>,
  target: Target,
  params: Record<string, string>,
  paramsUsed: Set<string>,
  secretsUsed: Set<string>
): Step | null {
  const base = { id, target, timeoutMs: 10000, waitStrategy: "visible" as const, riskLevel: "safe" as const };

  switch (tool) {
    case "click":
      return { ...base, action: "click" };
    case "fill":
      return { ...base, action: "fill", value: resolveValue(String(args.value), params, paramsUsed) };
    case "fillSecret": {
      const secretName = String(args.secretName);
      secretsUsed.add(secretName);
      return { ...base, action: "fill", value: { kind: "param", param: secretName } };
    }
    case "select":
      return { ...base, action: "select", value: resolveValue(String(args.value), params, paramsUsed) };
    case "extract":
      return { ...base, action: "extract", extract: { outputName: String(args.name), from: "text" } };
    default:
      return null;
  }
}
