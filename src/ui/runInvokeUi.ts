import "dotenv/config";
import { exec } from "node:child_process";
import { collectRemainingParams, loadCatalog, matchCapability } from "../replay/invoke.js";
import { replay } from "../replay/engine.js";
import { getInputChannel } from "./inputChannel.js";
import { createOperatorServer } from "./server.js";

const PORT = Number(process.env.OPERATOR_CONSOLE_PORT ?? 3939);
const provider = process.argv.includes("--gemini") ? ("gemini" as const) : ("ollama" as const);
const headless = false; // per the design: the ParaBank automation always opens in its own real, visible window

const server = createOperatorServer(async (query) => {
  const channel = getInputChannel();
  try {
    channel.notify(`Matching your request against ${loadCatalog().length} known capabilities...`);
    const catalog = loadCatalog();
    const { capability, extracted } = await matchCapability(query, catalog, provider);

    channel.notify(`Matched: ${capability.name} (${capability.id})`, "success");
    if (Object.keys(extracted).length > 0) {
      channel.notify(`Extracted from your request: ${JSON.stringify(extracted)}`);
    }

    const params = await collectRemainingParams(capability, extracted);
    channel.notify("Starting replay - a separate Chrome window will open for the live ParaBank automation...");

    const result = await replay(capability, params, { headless });

    if (result.status === "success") {
      channel.notify(`Success. Outputs: ${JSON.stringify(result.outputs)}`, "success");
    } else if (result.status === "business_outcome") {
      channel.notify(`Finished with outcome "${result.outcome}": ${result.description}`, "info");
    } else {
      channel.notify(`Failed at step ${result.step} (${result.failureType}): ${result.observed}`, "error");
    }
  } catch (err) {
    channel.notify(`Error: ${err instanceof Error ? err.message : String(err)}`, "error");
  }
});

server.start(PORT).then((port) => {
  const url = `http://localhost:${port}`;
  console.log(`Operator console running at ${url}`);
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  exec(`${opener} ${url}`);
});
