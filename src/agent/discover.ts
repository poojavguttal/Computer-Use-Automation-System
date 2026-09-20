import { createInterface } from "node:readline/promises";
import { chromium } from "playwright";
import { EvidenceLogger } from "../evidence/logger.js";
import { executeAction } from "./actions.js";
import { createLLMClient, type ChatMessage, type Provider } from "./llmClient.js";
import { observe } from "./perception.js";
import { systemPrompt, TOOLS } from "./prompts.js";

export interface DiscoverOptions {
  goal: string;
  startUrl: string;
  llmProvider: Provider;
  /** Real values, safe to show the model - e.g. name, address. */
  params?: Record<string, string>;
  /** Never sent to the model - only referenced by name via fillSecret(). */
  secrets?: Record<string, string>;
  maxSteps?: number;
  headless?: boolean;
}

export interface DiscoverResult {
  status: "finished" | "escalated" | "max_steps" | "failed";
  summary: string;
  outputs: Record<string, string>;
  runId: string;
}

async function askHuman(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`\n[HUMAN INPUT NEEDED] ${question}\n(answer to continue, or press enter to abort)\n> `);
  rl.close();
  return answer.trim();
}

/** The genuine LLM-driven observe -> decide -> act loop. No hardcoded
 * steps: every action is a decision the model made against the live
 * accessibility-tree observation for that turn. */
export async function discover(opts: DiscoverOptions): Promise<DiscoverResult> {
  const runId = `run-${Date.now()}`;
  const logger = new EvidenceLogger(runId, "discovery");
  const llm = createLLMClient(opts.llmProvider);
  const maxSteps = opts.maxSteps ?? 20;
  const params = opts.params ?? {};
  const secrets = opts.secrets ?? {};
  let consecutiveModelErrors = 0;

  const browser = await chromium.launch({
    headless: opts.headless ?? false,
    slowMo: opts.headless ? 0 : 150,
  });
  const page = await browser.newPage();
  await page.goto(opts.startUrl, { waitUntil: "networkidle" });

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt(opts.goal, params, Object.keys(secrets)) },
  ];
  const outputs: Record<string, string> = {};

  logger.log({
    type: "run_start",
    goal: opts.goal,
    startUrl: opts.startUrl,
    llmProvider: opts.llmProvider,
    paramNames: Object.keys(params),
    secretNames: Object.keys(secrets),
  });

  for (let step = 1; step <= maxSteps; step++) {
    console.log(`\n--- step ${step}/${maxSteps} ---`);
    const observation = await observe(page);
    console.log(`observed ${observation.elements.length} elements at ${observation.url}`);
    await logger.screenshot(page, `step-${step}`);
    logger.log({
      type: "observation",
      step,
      url: observation.url,
      title: observation.title,
      elements: observation.elements,
    });

    messages.push({
      role: "user",
      content: `Step ${step}. Current page: ${observation.url}\nTitle: ${observation.title}\n\nInteractive elements:\n${observation.text}`,
    });

    console.log("asking model for next action(s)...");
    let reply;
    try {
      reply = await llm.chat(messages, TOOLS);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      logger.log({ type: "run_end", status: "failed", step, detail });
      await logger.screenshot(page, "llm-request-failed");
      await browser.close();
      return { status: "failed", summary: `LLM request failed at step ${step}: ${detail}`, outputs, runId };
    }
    console.log(`model returned ${reply.toolCalls.length} tool call(s): ${reply.toolCalls.map((c) => c.name).join(", ")}`);
    if (reply.toolCalls.length === 0) {
      consecutiveModelErrors += 1;
      logger.log({ type: "model_error", step, detail: "No tool call returned", content: reply.content, consecutiveModelErrors });

      if (consecutiveModelErrors >= 3) {
        const reason = `Model failed to produce a valid tool call ${consecutiveModelErrors} times in a row at step ${step} - treating as a dead end rather than continuing to retry silently.`;
        logger.log({ type: "run_end", status: "failed", reason });
        await logger.screenshot(page, "stuck-no-tool-calls");
        await browser.close();
        return { status: "failed", summary: reason, outputs, runId };
      }

      // Deliberately not echoing reply.content back verbatim - whatever
      // shape it just produced (JSON text, a fake "Called: X -> OK"
      // narration, etc.) becomes another in-context example to imitate on
      // the next turn if we repeat it. A short neutral marker instead.
      messages.push({ role: "assistant", content: "(no tool call produced)" });
      messages.push({
        role: "user",
        content:
          "That produced no tool call - nothing was executed. You must respond by CALLING a tool " +
          "function, not by writing text (not JSON text, not a narration of what you did). " +
          "Call the actual tool function(s) now, batching at most 4 at a time.",
      });
      continue;
    }
    consecutiveModelErrors = 0;

    let done: DiscoverResult | null = null;
    const batchResults: string[] = [];

    for (const call of reply.toolCalls) {
      logger.log({ type: "decision", step, tool: call.name, args: call.arguments, why: reply.thinking });

      if (call.name === "finish") {
        const summary = String(call.arguments.summary ?? "");
        logger.log({ type: "run_end", status: "finished", summary });
        done = { status: "finished", summary, outputs, runId };
        break;
      }

      if (call.name === "escalate") {
        const reason = String(call.arguments.reason ?? "");
        logger.log({ type: "escalation_raised", step, reason });
        await logger.screenshot(page, `escalation-step-${step}`);
        console.log(`\n*** agent escalated: ${reason} ***`);

        const answer = await askHuman(`Agent is stuck: "${reason}"`);
        if (!answer) {
          logger.log({ type: "run_end", status: "escalated", reason });
          done = { status: "escalated", summary: reason, outputs, runId };
          break;
        }

        logger.log({ type: "escalation_resolved", step, humanAnswer: answer });
        batchResults.push(`escalate("${reason}") -> human answered: "${answer}". Continue using this guidance.`);
        continue;
      }

      const result = await executeAction(page, observation, call.name, call.arguments, secrets);
      logger.log({ type: "action_result", step, tool: call.name, ok: result.ok, detail: result.detail });

      if (call.name === "extract" && result.ok && result.value !== undefined) {
        outputs[String(call.arguments.name)] = result.value;
      }
      batchResults.push(
        `${call.name}(${JSON.stringify(call.arguments)}) -> ${result.ok ? "OK" : "FAILED"}: ${result.detail}`
      );

      // A failed action likely invalidated the rest of this batch (e.g. an
      // earlier click navigated away, so later refs in the same batch no
      // longer resolve) - stop and let the next turn re-observe fresh.
      if (!result.ok) break;
    }

    if (done) {
      await browser.close();
      return done;
    }

    // Deliberately no synthetic "assistant" recap here - pushing our own
    // "Called: X -> OK: Y" summary as if the model said it teaches it (by
    // repeated in-context example) to imitate that narrative shape instead
    // of producing real tool calls on later turns.
    if (batchResults.length > 0) {
      messages.push({ role: "user", content: `Tool results:\n${batchResults.join("\n")}` });
    }

    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  }

  logger.log({ type: "run_end", status: "max_steps" });
  await logger.screenshot(page, "max-steps-reached");
  await browser.close();
  return { status: "max_steps", summary: "Max steps reached without finishing", outputs, runId };
}
