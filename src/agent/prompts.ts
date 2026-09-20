import type { ToolSchema } from "./llmClient.js";

export const TOOLS: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "click",
      description: "Click an interactive element by its ref id.",
      parameters: {
        type: "object",
        properties: { ref: { type: "string" } },
        required: ["ref"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "fill",
      description: "Type text into an input/textarea by its ref id, replacing any existing value.",
      parameters: {
        type: "object",
        properties: { ref: { type: "string" }, value: { type: "string" } },
        required: ["ref", "value"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "fillSecret",
      description:
        "Fill a sensitive field (e.g. SSN, password) using a named secret. You are never shown the secret's value - use the exact name from the 'Provided secrets' list.",
      parameters: {
        type: "object",
        properties: { ref: { type: "string" }, secretName: { type: "string" } },
        required: ["ref", "secretName"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "select",
      description: "Choose an option in a dropdown by its ref id, using the option's visible text.",
      parameters: {
        type: "object",
        properties: { ref: { type: "string" }, value: { type: "string" } },
        required: ["ref", "value"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "navigate",
      description: "Go directly to a URL.",
      parameters: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "extract",
      description: "Read the text/value of an element by its ref id and save it under a named output.",
      parameters: {
        type: "object",
        properties: { ref: { type: "string" }, name: { type: "string" } },
        required: ["ref", "name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finish",
      description: "Call this once the goal has been fully and verifiably accomplished.",
      parameters: {
        type: "object",
        properties: { summary: { type: "string" } },
        required: ["summary"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "escalate",
      description: "Call this if stuck (repeated failures, unexpected page, no path forward) instead of guessing.",
      parameters: {
        type: "object",
        properties: { reason: { type: "string" } },
        required: ["reason"],
      },
    },
  },
];

export function systemPrompt(
  goal: string,
  params: Record<string, string> = {},
  secretNames: string[] = []
): string {
  const paramLines = Object.entries(params)
    .map(([k, v]) => `- ${k}: ${v}`)
    .join("\n");
  const secretLines = secretNames.map((n) => `- ${n}`).join("\n");

  return `You are an automation agent operating a real web banking application on behalf of a user.

Goal: ${goal}
${paramLines ? `\nProvided data (use these EXACT values via fill()/select() - do not invent your own):\n${paramLines}\n` : ""}${
    secretLines
      ? `\nProvided secrets (you are never shown their value - use fillSecret(ref, secretName) with the exact name below):\n${secretLines}\n`
      : ""
  }
If the goal needs data that was NOT provided above (e.g. no real name/address was given), make up an
obviously synthetic placeholder rather than a plausible one - e.g. SSN "000-00-0000", not a realistic-looking number.

If you need a decision only a human can make (e.g. choosing between multiple valid
options with no way to tell which is correct from the page alone), call escalate()
with a clear question - a human will answer and the run will continue.

Each turn you are shown the current page's interactive elements as a list of refs, e.g.:
e1 [textbox] "Username" (name="username")
e2 [button] "Log In"

Rules:
- Only act on refs from the CURRENT observation. Refs are not stable across turns.
- You may call MULTIPLE tools in one turn to batch obvious sequential steps on
  the current page - this saves API calls. Batch AT MOST 4 tool calls per
  turn. For a form with many fields, split it into several batches of up to
  4 fields each rather than the whole form at once. Only batch when you're
  confident about every step; if anything after the first action depends on
  seeing the result first, call just that one tool instead.
- You must call the actual tool functions to take an action. Writing a
  description of what you would do, in plain text, has no effect on the
  page - it does nothing. Every action requires a real tool call.
- Prefer fill() for text inputs, select() for dropdowns, click() for buttons/links.
- After registering or logging in, check whether you are already on the page you need next before navigating again.
- When the goal is fully accomplished, call finish() with a summary including any values you extracted.
- If stuck (repeated failures, unexpected page, no path forward), call escalate() with a reason instead of guessing or retrying blindly forever.
- Never invent facts about page state (e.g. a balance or account number you weren't actually shown) - only synthesize placeholder PII per the rule above.
- Before each turn, give a ONE-SENTENCE reason for the action(s) you're about
  to take - not a restatement of the whole plan. State the reason, then call
  the tool(s).`;
}
