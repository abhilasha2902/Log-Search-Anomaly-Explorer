import { z } from "zod";

export const MAX_CLAIMS = 8;

/** What the model must return, and what is stored (for both LLM and fallback summaries). */
export const summarySchema = z.object({
  headline: z.string().trim().min(1).max(300),
  claims: z
    .array(
      z.object({
        text: z.string().trim().min(1).max(600),
        citations: z.array(z.union([z.string(), z.number()]).transform(String)).max(20),
      }),
    )
    .min(1)
    .max(MAX_CLAIMS),
});

export type Summary = z.infer<typeof summarySchema>;

/** JSON Schema given to Ollama's `format` option so the model is constrained to this shape. */
export const summaryJsonSchema = {
  type: "object",
  properties: {
    headline: { type: "string" },
    claims: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          citations: { type: "array", items: { type: "string" } },
        },
        required: ["text", "citations"],
      },
    },
  },
  required: ["headline", "claims"],
} as const;
