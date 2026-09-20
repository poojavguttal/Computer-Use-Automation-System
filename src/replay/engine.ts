import { chromium, type Locator, type Page } from "playwright";
import type { Capability, LocatorCandidate, Step, Target, ValueRef } from "../artifact/schema.js";
import { askForRetryValue, recordIntervention } from "../escalation/interventions.js";
import { EvidenceLogger } from "../evidence/logger.js";
import type { FailureType, ReplayResult } from "./errors.js";
import { resolveTarget } from "./locator.js";
import { matchOutcome } from "./outcomes.js";

export interface ReplayOptions {
  headless?: boolean;
  /** Deliberately clears cookies right after the initial navigation, to
   * simulate a session-expiry failure for controlled error-case testing -
   * per the brief's own suggestion of "an injected/simulated failure". */
  simulateSessionExpired?: boolean;
  /** How many times to retry after a human corrects an escalated business
   * outcome (e.g. USERNAME_TAKEN) before giving up. */
  maxRetries?: number;
}

/** Deterministic production execution path: given a saved Capability and
 * caller-supplied params, replays the recorded steps with NO LLM in the
 * decision loop. Per §3.6, a business outcome the artifact marks as
 * escalatable (has a retryParam) pauses here - live browser stays open,
 * same session - and asks a human for a corrected value before retrying,
 * rather than just reporting the outcome back to the caller unattended. */
export async function replay(
  artifact: Capability,
  params: Record<string, string>,
  opts: ReplayOptions = {}
): Promise<ReplayResult> {
  let currentParams = { ...params };
  const maxAttempts = (opts.maxRetries ?? 2) + 1;
  let lastResult: ReplayResult | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const result = await runOnce(artifact, currentParams, opts);
    lastResult = result;

    if (result.status !== "business_outcome" || !result.retryParam || attempt === maxAttempts) {
      return result;
    }

    const requestedAt = new Date().toISOString();
    console.log(`\n*** replay escalation: ${result.outcome} - ${result.description} ***`);
    recordIntervention({
      capabilityId: artifact.id,
      runId: result.runId,
      step: result.step,
      outcome: result.outcome,
      reason: result.description,
      retryParam: result.retryParam,
      requestedAt,
    });

    const newValue = await askForRetryValue(result.retryParam, currentParams[result.retryParam], result.description);
    recordIntervention({
      capabilityId: artifact.id,
      runId: result.runId,
      step: result.step,
      outcome: result.outcome,
      reason: result.description,
      retryParam: result.retryParam,
      requestedAt,
      resolvedAt: new Date().toISOString(),
      humanProvidedValue: newValue || undefined,
      aborted: !newValue,
    });

    if (!newValue) return result; // human chose to abort
    currentParams = { ...currentParams, [result.retryParam]: newValue };
  }

  return lastResult!;
}

async function runOnce(
  artifact: Capability,
  params: Record<string, string>,
  opts: ReplayOptions
): Promise<ReplayResult> {
  const runId = `replay-${Date.now()}`;
  const logger = new EvidenceLogger(runId, "replay");

  const missing = artifact.inputSchema.filter((p) => p.required && !(p.name in params));
  if (missing.length > 0) {
    const detail = `Missing required param(s): ${missing.map((p) => p.name).join(", ")}`;
    logger.log({ type: "run_end", status: "failure", failureType: "unknown", detail });
    return { status: "failure", failureType: "unknown", step: "validation", expected: "all required params provided", observed: detail, runId };
  }

  logger.log({
    type: "run_start",
    capabilityId: artifact.id,
    version: artifact.version,
    params: redactParams(artifact, params),
    simulateSessionExpired: opts.simulateSessionExpired ?? false,
  });

  const browser = await chromium.launch({ headless: opts.headless ?? true });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${artifact.target.baseUrl}${artifact.target.entryPath}`, { waitUntil: "networkidle" });

  if (opts.simulateSessionExpired) {
    await context.clearCookies();
    logger.log({ type: "fault_injected", detail: "cleared cookies to simulate session expiry" });
  }

  const outputs: Record<string, string> = {};

  for (const step of artifact.steps) {
    logger.log({ type: "step_start", stepId: step.id, action: step.action });

    if (step.action === "navigate") {
      const url = step.value ? resolveStepValue(step.value, params) : artifact.target.baseUrl;
      await page.goto(url, { waitUntil: "networkidle" }).catch(() => {});
      logger.log({ type: "step_ok", stepId: step.id });
      continue;
    }

    if (!step.target) {
      await browser.close();
      return failureResult(logger, runId, step.id, "unknown", `Step ${step.id} (${step.action}) has no target`, "");
    }

    const resolution = await resolveTarget(page, step.target, step.timeoutMs);
    if (!resolution) {
      // Before declaring a hard failure, check whether the page is
      // actually showing a declared business outcome (e.g. the app
      // rejected the input and never reached the field we expected).
      const outcome = await matchOutcome(page, artifact.outcomes);
      if (outcome && outcome.kind !== "success") {
        logger.log({ type: "run_end", status: "business_outcome", outcome: outcome.name, retryParam: outcome.retryParam });
        await logger.screenshot(page, `business-outcome-${step.id}`);
        await browser.close();
        return {
          status: "business_outcome",
          outcome: outcome.name,
          description: outcome.description,
          outputs,
          runId,
          step: step.id,
          retryParam: outcome.retryParam,
        };
      }
      await logger.screenshot(page, `failure-${step.id}`);
      await browser.close();
      return failureResult(
        logger,
        runId,
        step.id,
        "locator_not_found",
        describeTarget(step.target),
        `No candidate resolved on ${page.url()}`
      );
    }

    logger.log({
      type: "locator_resolved",
      stepId: step.id,
      tier: resolution.tier,
      strategy: resolution.candidate.strategy,
      confidence: resolution.candidate.confidence,
      ambiguous: resolution.ambiguous,
    });

    try {
      await executeStep(page, step, resolution.locator, params);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      await logger.screenshot(page, `failure-${step.id}`);
      await browser.close();
      return failureResult(logger, runId, step.id, "timeout", `${step.action} to succeed`, detail);
    }

    if (step.action === "extract" && step.extract) {
      const value = await resolution.locator.innerText().catch(() => "");
      outputs[step.extract.outputName] = value.trim();
      logger.log({ type: "extracted", stepId: step.id, outputName: step.extract.outputName });
    }

    logger.log({ type: "step_ok", stepId: step.id });
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  }

  const outcome = await matchOutcome(page, artifact.outcomes);
  if (!outcome) {
    await logger.screenshot(page, "checkpoint-failed");
    await browser.close();
    return failureResult(
      logger,
      runId,
      "checkpoint",
      "checkpoint_failed",
      artifact.checkpoint.description,
      `Not matched on ${page.url()}`
    );
  }

  await browser.close();
  if (outcome.kind !== "success") {
    logger.log({ type: "run_end", status: "business_outcome", outcome: outcome.name, retryParam: outcome.retryParam });
    return {
      status: "business_outcome",
      outcome: outcome.name,
      description: outcome.description,
      outputs,
      runId,
      step: "checkpoint",
      retryParam: outcome.retryParam,
    };
  }

  logger.log({ type: "run_end", status: "success", outputNames: Object.keys(outputs) });
  return { status: "success", outputs, runId };
}

function failureResult(
  logger: EvidenceLogger,
  runId: string,
  step: string,
  failureType: FailureType,
  expected: string,
  observed: string
): ReplayResult {
  logger.log({ type: "run_end", status: "failure", failureType, step, expected, observed });
  return { status: "failure", failureType, step, expected, observed, runId };
}

async function executeStep(page: Page, step: Step, locator: Locator, params: Record<string, string>): Promise<void> {
  switch (step.action) {
    case "click":
      await locator.click({ timeout: step.timeoutMs });
      return;
    case "fill": {
      const value = resolveStepValue(step.value!, params);
      await locator.fill(value, { timeout: step.timeoutMs });
      return;
    }
    case "select": {
      const value = resolveStepValue(step.value!, params);
      await locator
        .selectOption({ label: value }, { timeout: step.timeoutMs })
        .catch(() => locator.selectOption(value, { timeout: step.timeoutMs }));
      return;
    }
    case "extract":
      return; // read-only; value extraction happens in the caller after resolution
    default:
      throw new Error(`Replay does not yet support action type "${step.action}"`);
  }
}

function resolveStepValue(value: ValueRef, params: Record<string, string>): string {
  if (value.kind === "literal") return value.value;
  return params[value.param] ?? "";
}

function describeTarget(target: Target): string {
  const c = target.candidates[0] as LocatorCandidate | undefined;
  if (!c) return "(no candidates)";
  if (c.strategy === "role") return `role=${c.role} name="${c.name}"`;
  if (c.strategy === "css") return `css=${c.selector}`;
  if (c.strategy === "text") return `text="${c.text}"`;
  return `xpath=${c.expression}`;
}

function redactParams(artifact: Capability, params: Record<string, string>): Record<string, string> {
  const sensitiveNames = new Set(artifact.inputSchema.filter((p) => p.sensitive).map((p) => p.name));
  return Object.fromEntries(
    Object.entries(params).map(([k, v]) => [k, sensitiveNames.has(k) ? "***" : v])
  );
}
