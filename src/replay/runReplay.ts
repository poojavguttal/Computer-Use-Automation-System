import { readFileSync } from "node:fs";
import { CapabilitySchema } from "../artifact/schema.js";
import { createCliChannel } from "../ui/cliChannel.js";
import { getInputChannel, setInputChannel } from "../ui/inputChannel.js";
import { replay } from "./engine.js";

setInputChannel(createCliChannel());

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

const params: Record<string, string> = paramsArg
  ? JSON.parse(paramsArg)
  : await getInputChannel().askForm(
      `${artifact.name}\n${artifact.description}`,
      artifact.inputSchema.map((p) => ({ name: p.name, label: `${p.name} - ${p.description}`, sensitive: p.sensitive }))
    );

const result = await replay(artifact, params, { headless });
console.log(JSON.stringify(result, null, 2));
