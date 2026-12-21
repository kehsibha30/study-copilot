import models from "../models.json";

// Which AI model does which job. Edit models.json to change one (takes effect on the next start or deploy).
// It is bundled into the app, not read from disk, so it cannot go missing on the hosted version.
export type Job =
  | "read"
  | "solve"
  | "solve_cross"
  | "solve_figure"
  | "analyse"
  | "lesson"
  | "verify"
  | "doubt"
  | "recheck"
  | "escalate";

export type Provider = "anthropic" | "google";

const DEFAULT = "claude-sonnet-5-5";
const CLAUDE = new Set(["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5"]);
const GEMINI = new Set([
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-3-flash-preview",
  "gemini-3.1-pro-preview",
  "gemini-3.8-flash-lite",
]);

export function isGeminiModel(model: string): boolean {
  return model.startsWith("gemini-") || GEMINI.has(model);
}

export function isClaudeModel(model: string): boolean {
  return CLAUDE.has(model) || model.startsWith("claude-");
}

export function geminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY);
}

export function providerOf(model: string): Provider {
  return isGeminiModel(model) ? "google" : "anthropic";
}

export function modelFor(job: Job): string {
  const m = (models as Record<string, unknown>)[job];
  if (typeof m === "string" && (isClaudeModel(m) || isGeminiModel(m))) {
    if (isGeminiModel(m) && !geminiConfigured()) {
      const fallback = job === "solve_cross" ? modelFor("solve") : DEFAULT;
      console.error(`[models] ${m} needs GEMINI_API_KEY; using ${fallback} for "${job}"`);
      return fallback;
    }
    return m;
  }
  console.error(`[models] models.json has no usable model for "${job}"; using ${DEFAULT}`);
  return DEFAULT;
}

export function configuredModel(job: Job): string | null {
  const m = (models as Record<string, unknown>)[job];
  return typeof m === "string" ? m : null;
}

export function crossFamilyReady(): boolean {
  const cross = configuredModel("solve_cross");
  return Boolean(cross && isGeminiModel(cross) && geminiConfigured());
}
