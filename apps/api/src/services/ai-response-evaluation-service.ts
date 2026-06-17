import crypto from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../database/db.js";
import { aiResponseEvaluations, type ErrorLog } from "@shared/schema";
import type { SuggestionResult } from "./suggestor.js";

export interface ResponseEvaluationMetrics {
  requestId: string;
  source: SuggestionResult["source"];
  confidence: number;
  retrievalSimilarity: number | null;
  tokenPrecision: number | null;
  tokenRecall: number | null;
  tokenF1: number | null;
  labelPrecision: number | null;
  labelRecall: number | null;
  labelF1: number | null;
  semanticSimilarity: number | null;
  evaluationStatus: "evaluated_against_training_match" | "pending_feedback";
  matchedReferenceIds: number[];
}

interface RecordSuggestionEvaluationInput {
  error: ErrorLog;
  suggestion: SuggestionResult;
  latencyMs: number;
  requestId?: string;
  metadata?: Record<string, unknown>;
}

interface FeedbackEvaluationInput {
  suggestionId?: string;
  feedbackId: number;
  wasHelpful: boolean;
  userRating?: number;
  feedbackNotes?: string;
  suggestedSolution?: string;
}

export class AiResponseEvaluationService {
  async recordSuggestionEvaluation(input: RecordSuggestionEvaluationInput): Promise<ResponseEvaluationMetrics> {
    const requestId = input.requestId ?? crypto.randomUUID();
    const inputText = [input.error.message, input.error.fullText].filter(Boolean).join("\n");
    const referenceText = this.getReferenceText(input.suggestion);
    const matchedReferenceIds = this.getMatchedReferenceIds(input.suggestion);
    const retrievalSimilarity = this.getRetrievalSimilarity(input.suggestion);
    const responseText = this.suggestionToText(input.suggestion);
    const tokenMetrics = referenceText ? this.calculateTokenMetrics(responseText, referenceText) : null;
    const labelMetrics = referenceText ? this.calculateLabelMetrics(input.error, input.suggestion) : null;
    const evaluationStatus = referenceText
      ? "evaluated_against_training_match"
      : "pending_feedback";

    const metrics: ResponseEvaluationMetrics = {
      requestId,
      source: input.suggestion.source,
      confidence: this.clamp(input.suggestion.confidence),
      retrievalSimilarity,
      tokenPrecision: tokenMetrics?.precision ?? null,
      tokenRecall: tokenMetrics?.recall ?? null,
      tokenF1: tokenMetrics?.f1 ?? null,
      labelPrecision: labelMetrics?.precision ?? null,
      labelRecall: labelMetrics?.recall ?? null,
      labelF1: labelMetrics?.f1 ?? null,
      semanticSimilarity: tokenMetrics?.f1 ?? null,
      evaluationStatus,
      matchedReferenceIds,
    };

    try {
      await db.insert(aiResponseEvaluations).values({
        requestId,
        errorId: input.error.id,
        responseType: "suggestion",
        sourceUsed: input.suggestion.source,
        inputHash: this.hash(inputText),
        inputText,
        responseJson: input.suggestion as unknown as Record<string, unknown>,
        matchedReferenceIds,
        referenceText,
        retrievalSimilarity,
        confidence: metrics.confidence,
        latencyMs: Math.max(0, Math.round(input.latencyMs)),
        tokenPrecision: metrics.tokenPrecision,
        tokenRecall: metrics.tokenRecall,
        tokenF1: metrics.tokenF1,
        labelPrecision: metrics.labelPrecision,
        labelRecall: metrics.labelRecall,
        labelF1: metrics.labelF1,
        semanticSimilarity: metrics.semanticSimilarity,
        evaluationStatus,
        metadata: input.metadata ?? {},
        createdAt: new Date(),
        updatedAt: new Date(),
      }).onConflictDoUpdate({
        target: aiResponseEvaluations.requestId,
        set: {
          sourceUsed: input.suggestion.source,
          responseJson: input.suggestion as unknown as Record<string, unknown>,
          matchedReferenceIds,
          referenceText,
          retrievalSimilarity,
          confidence: metrics.confidence,
          latencyMs: Math.max(0, Math.round(input.latencyMs)),
          tokenPrecision: metrics.tokenPrecision,
          tokenRecall: metrics.tokenRecall,
          tokenF1: metrics.tokenF1,
          labelPrecision: metrics.labelPrecision,
          labelRecall: metrics.labelRecall,
          labelF1: metrics.labelF1,
          semanticSimilarity: metrics.semanticSimilarity,
          evaluationStatus,
          metadata: input.metadata ?? {},
          updatedAt: new Date(),
        },
      });
    } catch (error) {
      console.error("Failed to record AI response evaluation:", error);
    }

    return metrics;
  }

  async attachFeedback(input: FeedbackEvaluationInput): Promise<void> {
    if (!input.suggestionId) return;

    const updateData: Record<string, unknown> = {
      feedbackId: input.feedbackId,
      updatedAt: new Date(),
      metadata: {
        feedback: {
          wasHelpful: input.wasHelpful,
          userRating: input.userRating ?? null,
          feedbackNotes: input.feedbackNotes ?? null,
        },
      },
    };

    if (input.suggestedSolution?.trim()) {
      const existing = await db
        .select()
        .from(aiResponseEvaluations)
        .where(eq(aiResponseEvaluations.requestId, input.suggestionId))
        .limit(1);

      const responseText = existing[0]?.responseJson
        ? this.responseJsonToText(existing[0].responseJson)
        : "";
      const tokenMetrics = responseText
        ? this.calculateTokenMetrics(responseText, input.suggestedSolution)
        : null;

      updateData.referenceText = input.suggestedSolution;
      updateData.tokenPrecision = tokenMetrics?.precision ?? null;
      updateData.tokenRecall = tokenMetrics?.recall ?? null;
      updateData.tokenF1 = tokenMetrics?.f1 ?? null;
      updateData.semanticSimilarity = tokenMetrics?.f1 ?? null;
      updateData.evaluationStatus = "evaluated_against_feedback";
    }

    try {
      await db
        .update(aiResponseEvaluations)
        .set(updateData)
        .where(eq(aiResponseEvaluations.requestId, input.suggestionId));
    } catch (error) {
      console.error("Failed to attach feedback to AI response evaluation:", error);
    }
  }

  private getReferenceText(suggestion: SuggestionResult): string | null {
    const firstResolvedCase = suggestion.historicalIncidents?.find((incident) => incident.summary?.trim());
    return firstResolvedCase?.summary?.trim() || null;
  }

  private getMatchedReferenceIds(suggestion: SuggestionResult): number[] {
    return suggestion.historicalIncidents
      ?.map((incident) => incident.id)
      .filter((id): id is number => typeof id === "number") ?? [];
  }

  private getRetrievalSimilarity(suggestion: SuggestionResult): number | null {
    const similarities = suggestion.historicalIncidents
      ?.map((incident) => incident.similarity)
      .filter((value): value is number => typeof value === "number");
    if (!similarities?.length) return null;
    return this.clamp(Math.max(...similarities));
  }

  private suggestionToText(suggestion: SuggestionResult): string {
    return [
      suggestion.rootCause,
      suggestion.howCaused,
      ...suggestion.resolutionSteps,
      ...suggestion.preventionMeasures,
    ].filter(Boolean).join("\n");
  }

  private responseJsonToText(responseJson: unknown): string {
    if (!responseJson || typeof responseJson !== "object") return "";
    const response = responseJson as Partial<SuggestionResult>;
    return [
      response.rootCause,
      response.howCaused,
      ...(Array.isArray(response.resolutionSteps) ? response.resolutionSteps : []),
      ...(Array.isArray(response.preventionMeasures) ? response.preventionMeasures : []),
    ].filter(Boolean).join("\n");
  }

  private calculateTokenMetrics(actual: string, expected: string): { precision: number; recall: number; f1: number } {
    const actualTokens = this.tokenize(actual);
    const expectedTokens = this.tokenize(expected);
    if (actualTokens.length === 0 || expectedTokens.length === 0) {
      return { precision: 0, recall: 0, f1: 0 };
    }

    const expectedCounts = new Map<string, number>();
    for (const token of expectedTokens) {
      expectedCounts.set(token, (expectedCounts.get(token) ?? 0) + 1);
    }

    let truePositive = 0;
    for (const token of actualTokens) {
      const remaining = expectedCounts.get(token) ?? 0;
      if (remaining > 0) {
        truePositive++;
        expectedCounts.set(token, remaining - 1);
      }
    }

    const precision = truePositive / actualTokens.length;
    const recall = truePositive / expectedTokens.length;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

    return {
      precision: this.round(precision),
      recall: this.round(recall),
      f1: this.round(f1),
    };
  }

  private calculateLabelMetrics(error: ErrorLog, suggestion: SuggestionResult): { precision: number; recall: number; f1: number } {
    const expected = new Set([
      error.errorType?.toLowerCase(),
      error.severity?.toLowerCase(),
    ].filter(Boolean));
    const actual = new Set([
      ...suggestion.relatedPatterns.map((pattern) => pattern.toLowerCase()),
      suggestion.priority?.toLowerCase(),
    ].filter(Boolean));

    if (expected.size === 0 || actual.size === 0) {
      return { precision: 0, recall: 0, f1: 0 };
    }

    let truePositive = 0;
    for (const label of actual) {
      if (expected.has(label)) truePositive++;
    }

    const precision = truePositive / actual.size;
    const recall = truePositive / expected.size;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

    return {
      precision: this.round(precision),
      recall: this.round(recall),
      f1: this.round(f1),
    };
  }

  private tokenize(value: string): string[] {
    return value
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((token) => token.length > 2);
  }

  private hash(value: string): string {
    return crypto.createHash("sha256").update(value).digest("hex");
  }

  private clamp(value: number | null | undefined): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(0, Number(value)));
  }

  private round(value: number): number {
    return Math.round(value * 10000) / 10000;
  }
}

export const aiResponseEvaluationService = new AiResponseEvaluationService();
