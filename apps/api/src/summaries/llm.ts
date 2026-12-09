import { z } from "zod";
import { summaryJsonSchema } from "./schema.js";

/** Anything that can turn (system, user) prompts into a JSON string. Faked in tests. */
export interface LlmClient {
  readonly model: string;
  complete(system: string, user: string): Promise<string>;
}

const configSchema = z.object({
  enabled: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  url: z.string().url().default("http://localhost:11434"),
  model: z.string().min(1).default("llama3.2:3b"),
  timeoutMs: z.coerce.number().int().positive().default(60_000),
});
export type LlmConfig = z.infer<typeof configSchema>;

export function loadLlmConfig(env: Record<string, string | undefined> = process.env): LlmConfig {
  return configSchema.parse({
    enabled: env.SUMMARY_LLM_ENABLED || undefined,
    url: env.OLLAMA_URL || undefined,
    model: env.OLLAMA_MODEL || undefined,
    timeoutMs: env.OLLAMA_TIMEOUT_MS || undefined,
  });
}

const ollamaResponse = z.object({ message: z.object({ content: z.string() }) });

/**
 * Ollama's local HTTP API (/api/chat). `format` is a JSON Schema, which makes Ollama constrain the
 * model's output to that shape; temperature 0 makes answers as repeatable as the model allows.
 * Nothing leaves the machine: Ollama runs the model locally.
 */
export class OllamaClient implements LlmClient {
  readonly model: string;

  constructor(
    private readonly config: Pick<LlmConfig, "url" | "model" | "timeoutMs">,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    this.model = config.model;
  }

  async complete(system: string, user: string): Promise<string> {
    const response = await this.fetchFn(new URL("/api/chat", this.config.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: this.config.model,
        stream: false,
        format: summaryJsonSchema,
        options: { temperature: 0 },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });
    if (!response.ok) throw new Error(`ollama returned HTTP ${response.status}`);
    return ollamaResponse.parse(await response.json()).message.content;
  }
}

export function createLlmClient(config: LlmConfig = loadLlmConfig()): LlmClient | null {
  return config.enabled ? new OllamaClient(config) : null;
}
