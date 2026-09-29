import { chromium, type Browser, type Locator, type Page } from "playwright";
import type { Capability, LocatorCandidate, Step, Target, ValueRef } from "../artifact/schema.js";
import {
  askConfirmation,
  askEscalationChoice,
  attachManualActionCapture,
  recordIntervention,
  waitForHumanDone,
} from "../escalation/interventions.js";
import { EvidenceLogger } from "../evidence/logger.js";
import { checkPolicy, loadPolicy, type SafetyPolicy } from "../safety/policy.js";
import { getInputChannel } from "../ui/inputChannel.js";
import { redactParams } from "../safety/redact.js";
import type { FailureType, ReplayBusinessOutcome, ReplayResult } from "./errors.js";
import { resolveTarget } from "./locator.js";
import { detectSiteError, matchOutcome } from "./outcomes.js";

export interface ReplayOptions {
  headless?: boolean;
  /** Deliberately clears cookies right after the initial navigation, to
   * simulate a session-expiry failure for controlled error-case testing -
   * per the brief's own suggestion of "an injected/simulated failure". */
  simulateSessionExpired?: boolean;
  /** How many times to auto-retry after a human corrects an escalated
   * business outcome's retryParam, before manual control is the only
   * option left. */
  maxRetries?: number;
}

/** Deterministic production execution path: given a saved Capability and
 * caller-supplied params, replays the recorded steps with NO LLM in the
 * decision loop. Per §3.6, when replay hits a business outcome it can't
 * resolve on its own, it pauses with the SAME live browser session still
 * open (not a fresh one) and lets a human either supply a corrected input
 * to auto-retry, or take manual control of that live page directly - and
 * once they hand back, automation RESUMES the remaining recorded steps
 * from where it paused, rather than just re-checking and stopping. */
export async function replay(
  artifact: Capability,
  params: Record<string, string>,
  opts: ReplayOptions = {}
): Promise<ReplayResult> {
  let currentParams = { ...params };
  const maxAutoRetries = opts.maxRetries ?? 2;
  let autoRetriesUsed = 0;

  for (;;) {
    const outcome = await runOnce(artifact, currentParams, opts);
    if (outcome.kind === "final") return outcome.result;

    const { result, browser, page, logger } = outcome;
    console.log(`\n*** replay escalation: ${result.outcome} - ${result.description} ***`);

    const requestedAt = new Date().toISOString();
    const canAutoRetry = Boolean(result.retryParam) && autoRetriesUsed < maxAutoRetries;
    recordIntervention({
      capabilityId: artifact.id,
      runId: result.runId,
      step: result.step,
      outcome: result.outcome,
      reason: result.description,
      retryParam: result.retryParam,
      requestedAt,
    });

    const choice = await askEscalationChoice(
      result.description,
      canAutoRetry ? result.retryParam : undefined,
      result.retryParam ? currentParams[result.retryParam] : undefined
    );

    if (choice.type === "value") {
      recordIntervention({
        capabilityId: artifact.id,
        runId: result.runId,
        step: result.step,
        outcome: result.outcome,
        reason: result.description,
        retryParam: result.retryParam,
        requestedAt,
        resolvedAt: new Date().toISOString(),
        humanProvidedValue: choice.value,
        resolution: "value",
      });
      await browser.close();
      currentParams = { ...currentParams, [result.retryParam!]: choice.value };
      autoRetriesUsed += 1;
      continue;
    }

    if (choice.type === "manual") {
      recordIntervention({
        capabilityId: artifact.id,
        runId: result.runId,
        step: result.step,
        outcome: result.outcome,
        reason: result.description,
        requestedAt,
        resolvedAt: new Date().toISOString(),
        resolution: "manual",
      });
      return await handOffToHuman(artifact, currentParams, page, browser, logger, result);
    }

    // abort
    recordIntervention({
      capabilityId: artifact.id,
      runId: result.runId,
      step: result.step,
      outcome: result.outcome,
      reason: result.description,
      requestedAt,
      resolvedAt: new Date().toISOString(),
      resolution: "aborted",
    });
    await browser.close();
    return result;
  }
}

/** The human drives the SAME live page directly. We just watch (via a
 * lightweight click/change listener, redacting password fields) and wait
 * for their signal, then RESUME the recorded steps from the one that was
 * paused - not just a one-shot re-check - so automation finishes the rest
 * of the flow itself once the human has unblocked it. */
async function handOffToHuman(
  artifact: Capability,
  params: Record<string, string>,
  page: Page,
  browser: Browser,
  logger: EvidenceLogger,
  pausedOn: ReplayBusinessOutcome
): Promise<ReplayResult> {
  await attachManualActionCapture(page, logger);
  logger.log({ type: "manual_control_started", resumeStep: pausedOn.step });
  await waitForHumanDone();
  logger.log({ type: "manual_control_ended" });

  // "checkpoint" means every step had already run and only the final
  // outcome check failed - nothing left to resume, just re-verify.
  const resumeIndex =
    pausedOn.step === "checkpoint" ? artifact.steps.length : artifact.steps.findIndex((s) => s.id === pausedOn.step);

  const outcome = await executeSteps(artifact, params, page, browser, logger, pausedOn.runId, pausedOn.outputs, resumeIndex, loadPolicy());
  if (outcome.kind === "final") {
    if (outcome.result.status === "failure") {
      logger.log({ type: "run_end", status: "failure", via: "manual_intervention_resume", detail: outcome.result.observed });
    }
    return outcome.result;
  }

  // Still stuck on a (possibly different) business outcome even after
  // resuming - report it rather than looping into another manual prompt.
  await outcome.browser.close();
  return outcome.result;
}

type RunOnceOutcome =
  | { kind: "final"; result: ReplayResult }
  | { kind: "paused"; result: ReplayBusinessOutcome; browser: Browser; page: Page; logger: EvidenceLogger };

async function runOnce(
  artifact: Capability,
  params: Record<string, string>,
  opts: ReplayOptions
): Promise<RunOnceOutcome> {
  const runId = `replay-${Date.now()}`;
  const logger = new EvidenceLogger(runId, "replay");

  const missing = artifact.inputSchema.filter((p) => p.required && !(p.name in params));
  if (missing.length > 0) {
    const detail = `Missing required param(s): ${missing.map((p) => p.name).join(", ")}`;
    logger.log({ type: "run_end", status: "failure", failureType: "unknown", detail });
    return final({ status: "failure", failureType: "unknown", step: "validation", expected: "all required params provided", observed: detail, runId });
  }

  logger.log({
    type: "run_start",
    capabilityId: artifact.id,
    version: artifact.version,
    params: redactParams(artifact.inputSchema, params),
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

  const policy = loadPolicy();
  return executeSteps(artifact, params, page, browser, logger, runId, {}, 0, policy);
}

/** Runs artifact.steps[startIndex..] against an already-live page, then
 * verifies the final checkpoint/outcome. Shared by a fresh run (startIndex
 * 0) and by resuming after a human hands control back (startIndex = the
 * step that was paused, or steps.length to just re-verify). */
async function executeSteps(
  artifact: Capability,
  params: Record<string, string>,
  page: Page,
  browser: Browser,
  logger: EvidenceLogger,
  runId: string,
  initialOutputs: Record<string, string>,
  startIndex: number,
  policy: SafetyPolicy
): Promise<RunOnceOutcome> {
  const outputs = { ...initialOutputs };

  for (let i = startIndex; i < artifact.steps.length; i++) {
    const step = artifact.steps[i];
    logger.log({ type: "step_start", stepId: step.id, action: step.action });
    getInputChannel().notify(`Step ${step.id}: ${step.action}...`);

    if (step.action === "navigate") {
      const url = step.value ? resolveStepValue(step.value, params) : artifact.target.baseUrl;
      const verdict = checkPolicy(policy, { url, actionType: step.action, declaredRiskLevel: step.riskLevel });
      if (verdict.decision === "block") {
        logger.log({ type: "policy_blocked", stepId: step.id, reason: verdict.reason });
        await browser.close();
        return final(failureResult(logger, runId, step.id, "policy_blocked", "action within policy", verdict.reason));
      }
      if (verdict.decision === "confirm") {
        const proceed = await askConfirmation(`navigate to ${url}`, verdict.reason);
        logger.log({ type: "policy_confirm", stepId: step.id, reason: verdict.reason, proceed });
        if (!proceed) {
          await browser.close();
          return final(failureResult(logger, runId, step.id, "policy_blocked", "human confirmation", "Human declined to confirm a risky action."));
        }
      }
      await page.goto(url, { waitUntil: "networkidle" }).catch(() => {});
      logger.log({ type: "step_ok", stepId: step.id });
      continue;
    }

    if (!step.target) {
      await browser.close();
      return final(failureResult(logger, runId, step.id, "unknown", `Step ${step.id} (${step.action}) has no target`, ""));
    }

    const policyVerdict = checkPolicy(policy, { url: page.url(), actionType: step.action, declaredRiskLevel: step.riskLevel });
    if (policyVerdict.decision === "block") {
      logger.log({ type: "policy_blocked", stepId: step.id, reason: policyVerdict.reason });
      await browser.close();
      return final(failureResult(logger, runId, step.id, "policy_blocked", "action within policy", policyVerdict.reason));
    }
    if (policyVerdict.decision === "confirm") {
      const proceed = await askConfirmation(`${step.action} on ${describeTarget(step.target)}`, policyVerdict.reason);
      logger.log({ type: "policy_confirm", stepId: step.id, reason: policyVerdict.reason, proceed });
      if (!proceed) {
        await browser.close();
        return final(failureResult(logger, runId, step.id, "policy_blocked", "human confirmation", "Human declined to confirm a risky action."));
      }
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
        return {
          kind: "paused",
          browser,
          page,
          logger,
          result: {
            status: "business_outcome",
            outcome: outcome.name,
            description: outcome.description,
            outputs,
            runId,
            step: step.id,
            retryParam: outcome.retryParam,
          },
        };
      }
      const siteError = await detectSiteError(page);
      if (siteError) {
        logger.log({ type: "run_end", status: "business_outcome", outcome: "SITE_ERROR" });
        await logger.screenshot(page, `site-error-${step.id}`);
        return {
          kind: "paused",
          browser,
          page,
          logger,
          result: { status: "business_outcome", outcome: "SITE_ERROR", description: siteError, outputs, runId, step: step.id },
        };
      }

      await logger.screenshot(page, `failure-${step.id}`);
      await browser.close();
      return final(
        failureResult(logger, runId, step.id, "locator_not_found", describeTarget(step.target), `No candidate resolved on ${page.url()}`)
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
      return final(failureResult(logger, runId, step.id, "timeout", `${step.action} to succeed`, detail));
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
    const siteError = await detectSiteError(page);
    if (siteError) {
      logger.log({ type: "run_end", status: "business_outcome", outcome: "SITE_ERROR" });
      await logger.screenshot(page, "site-error-checkpoint");
      return {
        kind: "paused",
        browser,
        page,
        logger,
        result: { status: "business_outcome", outcome: "SITE_ERROR", description: siteError, outputs, runId, step: "checkpoint" },
      };
    }

    await logger.screenshot(page, "checkpoint-failed");
    await browser.close();
    return final(
      failureResult(logger, runId, "checkpoint", "checkpoint_failed", artifact.checkpoint.description, `Not matched on ${page.url()}`)
    );
  }

  if (outcome.kind !== "success") {
    logger.log({ type: "run_end", status: "business_outcome", outcome: outcome.name, retryParam: outcome.retryParam });
    await logger.screenshot(page, "business-outcome-checkpoint");
    return {
      kind: "paused",
      browser,
      page,
      logger,
      result: {
        status: "business_outcome",
        outcome: outcome.name,
        description: outcome.description,
        outputs,
        runId,
        step: "checkpoint",
        retryParam: outcome.retryParam,
      },
    };
  }

  await browser.close();
  logger.log({ type: "run_end", status: "success", outputNames: Object.keys(outputs) });
  return final({ status: "success", outputs, runId });
}

function final(result: ReplayResult): RunOnceOutcome {
  return { kind: "final", result };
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

