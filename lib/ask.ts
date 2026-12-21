import type Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import { askJson as askClaudeJson } from "./claude";
import { askGeminiJson } from "./gemini";
import { geminiConfigured, isGeminiModel, modelFor, type Job } from "./models";

type Content = Anthropic.Beta.BetaContentBlockParam[];

// One JSON call, routed by models.json. Gemini jobs fall back to Claude when GEMINI_API_KEY is missing.
export async function askModelJson<S extends z.ZodType>(opts: {
  paperId: string;
  job: Job;
  step: string;
  schema: S;
  content: Content;
  effort: "low" | "medium" | "high";
  system?: string;
  onCost?: (usd: number) => void;
}): Promise<z.infer<S>> {
  const model = modelFor(opts.job);
  if (isGeminiModel(model) && geminiConfigured()) {
    return askGeminiJson({
      paperId: opts.paperId,
      model,
      step: opts.step,
      schema: opts.schema,
      content: opts.content,
      system: opts.system,
      onCost: opts.onCost,
    });
  }
  return askClaudeJson({ ...opts, model: isGeminiModel(model) ? modelFor("solve") : model });
}
