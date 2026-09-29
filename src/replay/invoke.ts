import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createLLMClient, type ChatMessage, type Provider, type ToolSchema } from "../agent/llmClient.js";
import { CapabilitySchema, type Capability } from "../artifact/schema.js";
import { createCliChannel } from "../ui/cliChannel.js";
import { getInputChannel, setInputChannel } from "../ui/inputChannel.js";
import { replay } from "./engine.js";

const ARTIFACTS_DIR = "artifacts";

export function loadCatalog(): Capability[] {
  return readdirSync(ARTIFACTS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => CapabilitySchema.parse(JSON.parse(readFileSync(join(ARTIFACTS_DIR, f), "utf-8"))));
}

const SELECT_TOOL: ToolSchema = {
  type: "function",
  function: {
    name: "select_capability",
    description:
      "Pick the single best matching capability for the user's request, and extract whatever NON-SENSITIVE " +
      "parameter values they gave you. Never invent values that weren't stated.",
    parameters: {
      type: "object",
      properties: {
        capabilityId: { type: "string", description: "id of the best matching capability from the catalog" },
        params: {
          type: "object",
          description: "extracted non-sensitive parameter values, keyed by exact param name",
        },
      },
      required: ["capabilityId", "params"],
    },
  },
};

/** One LLM call: picks the best-matching capability from the catalog and
 * extracts whatever non-sensitive parameter values the free-form query
 * actually stated. Sensitive fields are filtered out of the result even
 * if the model tried to extract them - they're never trusted from here. */
export async function matchCapability(
  query: string,
  catalog: Capability[],
  provider: Provider
): Promise<{ capability: Capability; extracted: Record<string, string> }> {
  const catalogText = catalog
    .map((c) => {
      const nonSensitive = c.inputSchema.filter((p) => !p.sensitive).map((p) => `${p.name} (${p.description})`);
      const sensitiveNames = c.inputSchema.filter((p) => p.sensitive).map((p) => p.name);
      return (
        `- id: ${c.id}\n  name: ${c.name}\n  description: ${c.description}\n` +
        `  extractable params: ${nonSensitive.join(", ") || "(none)"}\n` +
        (sensitiveNames.length ? `  sensitive params (never extract these, ask separately): ${sensitiveNames.join(", ")}\n` : "")
      );
    })
    .join("\n");

  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        "You are a capability router for an automation system. Given the user's request and the catalog below, " +
        "pick the single best matching capability and extract only the non-sensitive parameter values the user " +
        "actually stated. Leave out anything not mentioned - do not guess or invent values.\n\nCatalog:\n" +
        catalogText,
    },
    { role: "user", content: query },
  ];

  const llm = createLLMClient(provider);
  const reply = await llm.chat(messages, [SELECT_TOOL]);
  const call = reply.toolCalls.find((c) => c.name === "select_capability");
  if (!call) {
    throw new Error(`Could not match your request to a known capability. Model said: ${reply.content}`);
  }

  const capabilityId = String(call.arguments.capabilityId ?? "");
  const capability = catalog.find((c) => c.id === capabilityId);
  if (!capability) {
    throw new Error(`Model selected unknown capability id "${capabilityId}".`);
  }

  const rawParams = (call.arguments.params as Record<string, unknown>) ?? {};
  const sensitiveNames = new Set(capability.inputSchema.filter((p) => p.sensitive).map((p) => p.name));
  const extracted: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawParams)) {
    if (sensitiveNames.has(k)) continue; // never trust the LLM for sensitive fields, even if it tried
    if (typeof v === "string" && v) extracted[k] = v;
  }

  return { capability, extracted };
}

/** Asks directly (never via the LLM) for every sensitive param, and for
 * any required non-sensitive param the model didn't manage to extract -
 * all in a single form via InputChannel, not one field at a time. */
export async function collectRemainingParams(
  capability: Capability,
  alreadyExtracted: Record<string, string>
): Promise<Record<string, string>> {
  const missing = capability.inputSchema.filter((p) => p.sensitive || (p.required && !alreadyExtracted[p.name]));
  if (missing.length === 0) return alreadyExtracted;

  const collected = await getInputChannel().askForm(
    `Still need ${missing.length} value(s) for "${capability.name}" - these are asked directly, never sent to the model:`,
    missing.map((p) => ({ name: p.name, label: `${p.name} - ${p.description}`, sensitive: p.sensitive }))
  );
  return { ...alreadyExtracted, ...collected };
}

/** The agent-facing front door: one free-form request ("open an account
 * for John Doe...") -> the LLM picks the matching capability and extracts
 * whatever non-sensitive details it can -> anything still missing (and
 * every sensitive field, always) gets asked for directly, never through
 * the LLM -> replay executes deterministically, no LLM involved. */
async function main(): Promise<void> {
  setInputChannel(createCliChannel());

  const query = process.argv.slice(2).filter((a) => !a.startsWith("--")).join(" ");
  const provider: Provider = process.argv.includes("--gemini") ? "gemini" : "ollama";
  const headless = !process.argv.includes("--headed");

  if (!query) {
    console.error('Usage: tsx src/replay/invoke.ts "<your request>" [--gemini] [--headed]');
    process.exit(1);
  }

  const catalog = loadCatalog();
  console.log(`Matching your request against ${catalog.length} known capabilities...`);

  const { capability, extracted } = await matchCapability(query, catalog, provider);
  console.log(`\nMatched capability: ${capability.name} (${capability.id})`);
  console.log(`Extracted from your request: ${JSON.stringify(extracted, null, 2)}`);

  const params = await collectRemainingParams(capability, extracted);

  const result = await replay(capability, params, { headless });
  console.log("\n" + JSON.stringify(result, null, 2));
}

if (process.argv[1]?.endsWith("invoke.ts")) {
  await main();
}
