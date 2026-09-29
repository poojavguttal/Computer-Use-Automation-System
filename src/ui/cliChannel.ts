import { createInterface } from "node:readline/promises";
import type { AskOptions, AskResult, FormField, InputChannel } from "./inputChannel.js";

/** Plain-terminal implementation of InputChannel - what every entry point
 * used before the web UI existed, now just one implementation of the
 * shared interface. */
export function createCliChannel(): InputChannel {
  return {
    notify(message) {
      console.log(`\n${message}`);
    },

    async ask(options: AskOptions): Promise<AskResult> {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const choiceLines = (options.choices ?? []).map((c) => `- Type "${c.id}" to ${c.label}`).join("\n");
        const textLine = options.textInput
          ? `- Or type a value for "${options.textInput.label}" ${options.textInput.sensitive ? "(sensitive)" : ""}`
          : "";
        const answer = (
          await rl.question(`\n[INPUT NEEDED] ${options.prompt}\n${choiceLines}\n${textLine}\n> `)
        ).trim();
        const matchedChoice = options.choices?.find((c) => c.id.toLowerCase() === answer.toLowerCase());
        if (matchedChoice) return { choice: matchedChoice.id };
        if (options.textInput && answer) return { text: answer };
        return {};
      } catch {
        return {};
      } finally {
        rl.close();
      }
    },

    async askForm(prompt: string, fields: FormField[]): Promise<Record<string, string>> {
      console.log(`\n${prompt}`);
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const result: Record<string, string> = {};
      try {
        for (const f of fields) {
          const note = f.sensitive ? " (sensitive)" : "";
          const answer = (await rl.question(`${f.label}${note}\n> `)).trim();
          if (answer) result[f.name] = answer;
        }
      } catch {
        // stdin closed - return whatever was collected so far
      } finally {
        rl.close();
      }
      return result;
    },
  };
}
