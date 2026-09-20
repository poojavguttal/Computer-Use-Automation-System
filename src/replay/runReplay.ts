import { readFileSync } from "node:fs";
import { CapabilitySchema } from "../artifact/schema.js";
import { replay } from "./engine.js";

const artifactPath = process.argv[2];
const paramsArg = process.argv[3];

if (!artifactPath || !paramsArg) {
  console.error(
    'Usage: tsx src/replay/runReplay.ts <artifact.json> \'{"param":"value",...}\' [--headed]'
  );
  process.exit(1);
}

const raw = JSON.parse(readFileSync(artifactPath, "utf-8"));
const artifact = CapabilitySchema.parse(raw);
const params: Record<string, string> = JSON.parse(paramsArg);
const headless = !process.argv.includes("--headed");

const result = await replay(artifact, params, { headless });
console.log(JSON.stringify(result, null, 2));
