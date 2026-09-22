import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CapabilitySchema } from "./src/artifact/schema.js";

// Re-import the internal matchCapability logic by duplicating the minimal call here
// since it's not exported - instead, let's just exercise it via the module's
// public behavior indirectly isn't possible without exporting. Quick inline test:
import { createLLMClient } from "./src/agent/llmClient.js";

const catalog = readdirSync("artifacts")
  .filter((f) => f.endsWith(".json"))
  .map((f) => CapabilitySchema.parse(JSON.parse(readFileSync(join("artifacts", f), "utf-8"))));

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

const query = "Register a new customer named Jane Doe living at 123 Main St, Beverly Hills, CA 90210, phone 555-123-4567, username janedoe99";

const llm = createLLMClient("ollama");
const reply = await llm.chat(
  [
    {
      role: "system",
      content:
        "You are a capability router for an automation system. Given the user's request and the catalog below, " +
        "pick the single best matching capability and extract only the non-sensitive parameter values the user " +
        "actually stated. Leave out anything not mentioned - do not guess or invent values.\n\nCatalog:\n" +
        catalogText,
    },
    { role: "user", content: query },
  ],
  [
    {
      type: "function",
      function: {
        name: "select_capability",
        description: "Pick the best matching capability and extract non-sensitive params.",
        parameters: {
          type: "object",
          properties: {
            capabilityId: { type: "string" },
            params: { type: "object" },
          },
          required: ["capabilityId", "params"],
        },
      },
    },
  ]
);

console.log("Tool calls:", JSON.stringify(reply.toolCalls, null, 2));
console.log("Content:", reply.content);
