import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { CapabilitySchema } from "../artifact/schema.js";
import { replay } from "./engine.js";

const artifactPath = process.argv[2];
const paramsArg = process.argv.find((a, i) => i >= 3 && a.startsWith("{"));

if (!artifactPath) {
  console.error(
    'Usage: tsx src/replay/runReplay.ts <artifact.json> [\'{"param":"value",...}\'] [--headed]\n' +
      "If the params JSON is omitted, you'll be prompted for each one interactively."
  );
  process.exit(1);
}

const raw = JSON.parse(readFileSync(artifactPath, "utf-8"));
const artifact = CapabilitySchema.parse(raw);
const headless = !process.argv.includes("--headed");

const params: Record<string, string> = paramsArg ? JSON.parse(paramsArg) : await promptForParams(artifact);

const result = await replay(artifact, params, { headless });
console.log(JSON.stringify(result, null, 2));

async function promptForParams(cap: typeof artifact): Promise<Record<string, string>> {
  console.log(`\n${cap.name}\n${cap.description}\n`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const collected: Record<string, string> = {};
  try {
    for (const p of cap.inputSchema) {
      const note = p.sensitive ? " (sensitive - not logged, but visible as you type here)" : "";
      const req = p.required ? "" : " (optional, press Enter to skip)";
      const answer = (await rl.question(`${p.name}${req}${note} - ${p.description}\n> `)).trim();
      if (answer || p.required) collected[p.name] = answer;
    }
  } finally {
    rl.close();
  }
  return collected;
}
