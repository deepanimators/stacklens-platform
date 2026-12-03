import Anthropic from "@anthropic-ai/sdk";
import { LLMProvider, AISuggestion } from "./types";

/** The model this provider uses unless STACKLENS_ANTHROPIC_MODEL names another. */
export const ANTHROPIC_MODEL = process.env.STACKLENS_ANTHROPIC_MODEL || "claude-opus-5-5";

export class AnthropicProvider implements LLMProvider {
    name = "anthropic";
    private client: Anthropic | null = null;

    constructor(apiKey: string) {
        if (apiKey) {
            this.client = new Anthropic({ apiKey, timeout: 60_000, maxRetries: 1 });
        }
    }

    isConfigured(): boolean {
        return !!this.client;
    }

    async generateSuggestion(prompt: string): Promise<AISuggestion> {
        if (!this.client) {
            throw new Error("Anthropic provider not configured");
        }

        // Claude Opus 5.5 always thinks; effort sets how much. Thinking counts toward max_tokens,
        // so leave room for it. The model's text answer is the JSON the callers parse.
        // fallbacks "default": if the model declines on a safety category, the API re-runs the
        // request on a fallback model it picks for that category, inside the same call.
        const message = await this.client.beta.messages.create({
            model: ANTHROPIC_MODEL,
            max_tokens: 16000,
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            output_config: { effort: "medium" },
            messages: [{ role: "user", content: prompt }],
        } as unknown as Anthropic.Beta.MessageCreateParamsNonStreaming);

        if (message.stop_reason === "refusal") {
            throw new Error("Anthropic declined the request (refusal)");
        }
        // Thinking blocks come first; the answer is in the text blocks.
        const text = message.content
            .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
            .map((b) => b.text)
            .join("");
        if (!text) {
            throw new Error(`Anthropic returned no text (stop reason ${message.stop_reason})`);
        }
        return this.parseResponse(text);
    }

    private parseResponse(text: string): AISuggestion {
        try {
            const jsonMatch = text.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
                return JSON.parse(jsonMatch[0]);
            }
            throw new Error("No JSON found in response");
        } catch (error) {
            console.warn("Failed to parse Anthropic response as JSON:", error);
            return {
                rootCause: "Could not parse AI response",
                resolutionSteps: [],
                preventionMeasures: [],
                confidence: 0
            };
        }
    }
}
