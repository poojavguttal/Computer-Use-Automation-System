export interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
}

export interface ToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatReply {
  content: string;
  thinking?: string;
  toolCalls: ToolCall[];
}

export interface LLMClient {
  chat(messages: ChatMessage[], tools: ToolSchema[]): Promise<ChatReply>;
}

/** Local model via Ollama. Default client per the project's LLM choice
 * (fits the 16GB unified-memory budget); swap in a hosted client behind
 * this same interface if a local run can't complete reliably. */
export class OllamaClient implements LLMClient {
  constructor(
    private model = "qwen3-vl:8b",
    private baseUrl = "http://localhost:11434"
  ) {}

  async chat(messages: ChatMessage[], tools: ToolSchema[]): Promise<ChatReply> {
    const data = await this.postWithRetry(messages, tools);
    const message = data.message ?? {};
    let toolCalls: ToolCall[] = (message.tool_calls ?? []).map((tc: any) => ({
      name: tc.function.name,
      arguments:
        typeof tc.function.arguments === "string"
          ? JSON.parse(tc.function.arguments)
          : (tc.function.arguments ?? {}),
    }));

    // This model reliably writes its tool call(s) as plain JSON text in
    // `content` (one or more newline-separated {name, arguments} objects)
    // instead of using Ollama's structured tool_calls field. Not a
    // failure - just a different, consistent output shape to parse.
    if (toolCalls.length === 0 && message.content) {
      const parsed = parseInlineToolCalls(message.content);
      if (parsed.length > 0) toolCalls = parsed;
    }

    return { content: message.content ?? "", thinking: message.thinking, toolCalls };
  }

  /** Retries both HTTP error responses AND network-level failures (e.g. a
   * connection timeout while the model cold-loads into memory after being
   * idle) - a plain thrown fetch error is not an HTTP status, so it needs
   * its own catch, not just an `!res.ok` check. */
  private async postWithRetry(
    messages: ChatMessage[],
    tools: ToolSchema[],
    maxAttempts = 3
  ): Promise<any> {
    const body = JSON.stringify({
      model: this.model,
      messages,
      tools,
      stream: false,
      // Default context window is often too small once the system prompt
      // + tool schemas + a large page observation are combined, which
      // silently truncates output to nothing on bigger pages.
      options: { num_ctx: 16384 },
    });

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch(`${this.baseUrl}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        if (res.ok) return res.json();
        if (attempt === maxAttempts) {
          throw new Error(`Ollama request failed: ${res.status} ${await res.text()}`);
        }
        console.log(`  [ollama] ${res.status}, retrying (attempt ${attempt}/${maxAttempts})...`);
      } catch (err) {
        if (attempt === maxAttempts) throw err;
        const detail = err instanceof Error ? err.message : String(err);
        console.log(
          `  [ollama] request error "${detail}" - likely a cold model load, retrying (attempt ${attempt}/${maxAttempts})...`
        );
      }
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
    throw new Error("unreachable");
  }
}

/** Hosted fallback, used when local inference is too slow to finish a
 * discovery run within a reasonable time. Same LLMClient contract as
 * OllamaClient, so discover.ts doesn't change when swapping providers. */
export class GeminiClient implements LLMClient {
  private apiKey: string;

  constructor(
    private model = "gemini-3.6-flash",
    apiKey = process.env.GEMINI_API_KEY
  ) {
    if (!apiKey) throw new Error("GEMINI_API_KEY is not set");
    this.apiKey = apiKey;
  }

  async chat(messages: ChatMessage[], tools: ToolSchema[]): Promise<ChatReply> {
    const systemText = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const contents = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }));

    const body = {
      contents,
      ...(systemText && { systemInstruction: { parts: [{ text: systemText }] } }),
      ...(tools.length > 0 && {
        tools: [{ functionDeclarations: tools.map((t) => t.function) }],
      }),
    };

    const data = await this.postWithRetry(body);
    const parts: any[] = data.candidates?.[0]?.content?.parts ?? [];
    const toolCalls: ToolCall[] = parts
      .filter((p) => p.functionCall)
      .map((p) => ({ name: p.functionCall.name, arguments: p.functionCall.args ?? {} }));
    const content = parts
      .filter((p) => typeof p.text === "string")
      .map((p) => p.text)
      .join("");
    return { content, toolCalls };
  }

  /** Retries transient 429/5xx failures. On 429 (rate limit), honors the
   * server's own RetryInfo.retryDelay rather than guessing a backoff -
   * the free tier's per-minute quota needs the real wait time, not a
   * short exponential curve. */
  private async postWithRetry(body: unknown, maxAttempts = 6): Promise<any> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${this.apiKey}`;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) return res.json();

      const text = await res.text();
      const transient = res.status === 429 || res.status >= 500;
      if (!transient || attempt === maxAttempts) {
        throw new Error(`Gemini request failed: ${res.status} ${text}`);
      }

      const retryDelay = parseRetryDelaySeconds(text);
      const delayMs = retryDelay != null ? retryDelay * 1000 + 1000 : 1000 * 2 ** (attempt - 1);
      console.log(`  [gemini] ${res.status}, retrying in ${Math.round(delayMs / 1000)}s...`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
    throw new Error("unreachable");
  }
}

export type Provider = "ollama" | "gemini";

/** Explicit provider selection, not env-var inference - avoids silently
 * picking a provider just because a leftover key happens to be set. */
export function createLLMClient(provider: Provider): LLMClient {
  if (provider === "gemini") return new GeminiClient();
  return new OllamaClient();
}

/** Parses one or more newline-separated `{"name": ..., "arguments": {...}}`
 * JSON objects out of a model's plain-text content, as a fallback when it
 * didn't use the structured tool_calls field. Ignores lines that aren't
 * valid tool-call JSON rather than failing the whole parse. */
function parseInlineToolCalls(content: string): ToolCall[] {
  const calls: ToolCall[] = [];
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (typeof obj?.name === "string" && obj?.arguments && typeof obj.arguments === "object") {
        calls.push({ name: obj.name, arguments: obj.arguments });
      }
    } catch {
      // not a valid JSON line - skip it, not fatal
    }
  }
  return calls;
}

function parseRetryDelaySeconds(errorBodyText: string): number | null {
  try {
    const parsed = JSON.parse(errorBodyText);
    const detail = parsed?.error?.details?.find(
      (d: any) => d["@type"]?.includes("RetryInfo")
    );
    const match = /^(\d+)s$/.exec(detail?.retryDelay ?? "");
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}
