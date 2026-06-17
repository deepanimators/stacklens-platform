import { and, desc, eq, like } from "drizzle-orm";
import { db } from "../../database/db.js";
import { storage } from "../../database/database-storage.js";
import { aiTrainingData, errorEmbeddings, externalSyncLog } from "@shared/postgres-schema";
import { makePair, TrainingPair } from "../../parsers/training-parser-types.js";
import { EnhancedMLTrainingService } from "../enhanced-ml-training.js";
import { SuggestionModelTrainingService } from "../suggestion-model-training.js";
import { createEmbeddingService, createVectorDatabase } from "../vector-database.js";

export type ExternalSyncSource = "jira" | "confluence" | "slack" | "pagerduty";

export interface ExternalTrainingInput {
  error: string;
  suggestion: string;
  errorType?: string;
  severity?: string;
  category?: string;
  confidence?: number;
  source: string;
  sourceId?: string;
  sourceUrl?: string;
  raw?: Record<string, any>;
}

export interface ExternalSyncResult {
  source: ExternalSyncSource;
  status: "completed" | "failed";
  recordsFetched: number;
  pairsExtracted: number;
  pairsSaved: number;
  duplicateCount: number;
  invalidCount: number;
  vectorIndexed: boolean;
  pgEmbeddingsStored?: number;
  predictionTraining?: any;
  suggestionTraining?: any;
  error?: string;
}

export class ExternalDataIngestor {
  async startLog(source: ExternalSyncSource, userId?: number) {
    const [log] = await db
      .insert(externalSyncLog)
      .values({
        source,
        userId,
        status: "running",
        startedAt: new Date(),
      } as any)
      .returning({ id: externalSyncLog.id });

    return log.id;
  }

  async completeLog(logId: number, result: ExternalSyncResult, metadata?: Record<string, any>) {
    await db
      .update(externalSyncLog)
      .set({
        status: result.status,
        recordsFetched: result.recordsFetched,
        pairsExtracted: result.pairsExtracted,
        pairsSaved: result.pairsSaved,
        vectorIndexed: result.vectorIndexed,
        errorMessage: result.error || null,
        metadata: metadata || null,
        completedAt: new Date(),
      } as any)
      .where(eq(externalSyncLog.id, logId));
  }

  async listLogs(userId?: number, limit = 25) {
    if (userId) {
      return db
        .select()
        .from(externalSyncLog)
        .where(eq(externalSyncLog.userId, userId))
        .orderBy(desc(externalSyncLog.startedAt))
        .limit(limit);
    }

    return db
      .select()
      .from(externalSyncLog)
      .orderBy(desc(externalSyncLog.startedAt))
      .limit(limit);
  }

  async ingestPairs(args: {
    source: ExternalSyncSource;
    inputs: ExternalTrainingInput[];
    recordsFetched: number;
    userId?: number;
    sourceFile?: string;
  }): Promise<ExternalSyncResult> {
    const existingKeys = await this.loadExistingKeys(args.source);
    const seen = new Set<string>();
    const pairs: TrainingPair[] = [];
    let duplicateCount = 0;

    for (const input of args.inputs) {
      const pair = makePair({
        error: input.error || "",
        suggestion: input.suggestion || "",
        errorType: input.errorType,
        severity: input.severity,
        category: input.category,
        confidence: input.confidence ?? 0.82,
        source: input.source,
        raw: {
          ...input.raw,
          sourceId: input.sourceId,
          sourceUrl: input.sourceUrl,
        },
      });

      const key = this.pairKey(pair);
      if (seen.has(key) || existingKeys.has(key)) {
        duplicateCount += 1;
        continue;
      }

      seen.add(key);
      pairs.push(pair);
    }

    const validPairs = pairs.filter((pair) => !pair.validationIssues?.length);
    const invalidCount = pairs.length - validPairs.length;

    for (const pair of validPairs) {
      await storage.createTrainingData({
        errorType: pair.errorType,
        severity: pair.severity,
        suggestedSolution: pair.suggestion,
        sourceFile: args.sourceFile || pair.source,
        contextBefore: pair.error,
        confidence: pair.confidence,
        source: `external_sync:${args.source}:${pair.source}`,
        isValidated: true,
        validatedBy: args.userId ? String(args.userId) : "external-sync",
        validatedAt: Date.now(),
        features: {
          category: pair.category,
          externalSource: args.source,
        },
        originalData: {
          error: pair.error,
          errorMessage: pair.error,
          suggestion: pair.suggestion,
          raw: pair.raw,
        },
      });
    }

    const pgEmbeddingsStored = await this.storePgEmbeddings(validPairs);
    const vectorIndexed = await this.indexPairs(validPairs);
    const [predictionTraining, suggestionTraining] = validPairs.length > 0
      ? await Promise.allSettled([
        this.trainPredictionModel(validPairs),
        this.trainSuggestionModel(validPairs),
      ])
      : [
        { status: "fulfilled", value: { success: true, skipped: true, reason: "No valid pairs" } },
        { status: "fulfilled", value: { success: true, skipped: true, reason: "No valid pairs" } },
      ] as PromiseSettledResult<any>[];

    return {
      source: args.source,
      status: "completed",
      recordsFetched: args.recordsFetched,
      pairsExtracted: args.inputs.length,
      pairsSaved: validPairs.length,
      duplicateCount,
      invalidCount,
      vectorIndexed,
      pgEmbeddingsStored,
      predictionTraining: predictionTraining.status === "fulfilled"
        ? predictionTraining.value
        : { success: false, error: predictionTraining.reason?.message || String(predictionTraining.reason) },
      suggestionTraining: suggestionTraining.status === "fulfilled"
        ? suggestionTraining.value
        : { success: false, error: suggestionTraining.reason?.message || String(suggestionTraining.reason) },
    };
  }

  private async loadExistingKeys(source: ExternalSyncSource): Promise<Set<string>> {
    const records = await db
      .select()
      .from(aiTrainingData)
      .where(and(
        like(aiTrainingData.source, `external_sync:${source}:%`),
        eq(aiTrainingData.isValidated, true)
      ))
      .limit(5000);

    const keys = new Set<string>();
    for (const record of records as any[]) {
      const raw = this.parseJson(record.originalData);
      const error = raw?.error || raw?.errorMessage || record.contextBefore || "";
      const suggestion = raw?.suggestion || record.suggestedSolution || "";
      if (error || suggestion) {
        keys.add(`${String(error).trim().toLowerCase()}::${String(suggestion).trim().toLowerCase()}`);
      }
    }
    return keys;
  }

  private pairKey(pair: TrainingPair): string {
    return `${pair.error.trim().toLowerCase()}::${pair.suggestion.trim().toLowerCase()}`;
  }

  private parseJson(value: unknown): any {
    if (!value) return null;
    if (typeof value !== "string") return value;
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }

  private async indexPairs(pairs: TrainingPair[]): Promise<boolean> {
    if (pairs.length === 0) return false;

    try {
      const vectorDb = createVectorDatabase();
      const initialized = await vectorDb.initialize();
      if (!initialized) return false;

      return await vectorDb.indexPatterns(pairs.map((pair) => ({
        id: pair.id,
        pattern: pair.error,
        errorType: pair.errorType,
        severity: pair.severity,
        solution: {
          resolutionSteps: pair.suggestion.split(/\n+|;\s*/).map((step) => step.trim()).filter(Boolean),
          successRate: pair.confidence,
          avgResolutionTime: "30 minutes",
        },
        frequency: 1,
        metadata: {
          source: pair.source,
          category: pair.category,
        },
      })));
    } catch (error) {
      console.warn("External sync vector indexing failed:", error);
      return false;
    }
  }

  private async storePgEmbeddings(pairs: TrainingPair[]): Promise<number> {
    if (pairs.length === 0) return 0;

    try {
      const embeddingService = createEmbeddingService();
      let stored = 0;

      for (const pair of pairs) {
        const embedding = await embeddingService.encode(`${pair.error}\n\n${pair.suggestion}`);
        await db.insert(errorEmbeddings).values({
          errorId: null,
          embedding: JSON.stringify({
            source: pair.source,
            errorType: pair.errorType,
            severity: pair.severity,
            vector: embedding,
          }),
          modelVersion: "BAAI/bge-base-en-v1.5",
          createdAt: new Date(),
        } as any);
        stored += 1;
      }

      return stored;
    } catch (error) {
      console.warn("External sync pg embedding storage failed:", error);
      return 0;
    }
  }

  private async trainPredictionModel(pairs: TrainingPair[]) {
    const service = new EnhancedMLTrainingService();
    return service.trainWithData(pairs.map((pair) => ({
      errorType: pair.errorType,
      severity: pair.severity,
      suggestedSolution: pair.suggestion,
      context: {
        sourceFile: pair.source,
        lineNumber: pair.rowNumber,
        contextBefore: pair.error,
      },
      features: {
        category: pair.category,
        errorLength: pair.error.length,
        suggestionLength: pair.suggestion.length,
      },
      confidence: pair.confidence,
    })));
  }

  private async trainSuggestionModel(pairs: TrainingPair[]) {
    const service = new SuggestionModelTrainingService();
    return service.trainFromPOSScenarios(
      pairs.map((pair) => ({
        errorDescription: pair.error,
        errorType: pair.errorType,
        severity: pair.severity,
        category: pair.category || pair.errorType,
        resolutionSteps: pair.suggestion.split(/\n+|;\s*/).map((step) => step.trim()).filter(Boolean),
        keywords: pair.error.split(/\W+/).filter((word) => word.length > 3).slice(0, 12),
        context: pair.error,
        source: "manual",
        confidence: pair.confidence,
        verified: true,
      })),
      { useGeminiAI: false, mergeWithExisting: true }
    );
  }
}

export const externalDataIngestor = new ExternalDataIngestor();
