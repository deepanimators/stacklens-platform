import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { and, eq } from "drizzle-orm";
import { aiAnalysisResults, errorLogs, type LogFile } from "@shared/schema";
import { db } from "../database/db.js";
import { storage } from "../database/database-storage.js";

interface StaticErrorMapEntry {
  pattern: string[];
  severity: string;
  root_cause: string;
  resolution_steps: string[];
  code_example?: string;
  prevention_measures: string[];
}

type StaticErrorMap = Record<string, Record<string, StaticErrorMapEntry>>;

export interface StaticKnowledgeIngestResult {
  source: "static_error_map";
  processed: number;
  created: number;
  updated: number;
  ragRecordsCreated: number;
  ragRecordsExisting: number;
  skipped: number;
}

export class StaticKnowledgeIngestor {
  async ingestErrorMap(): Promise<StaticKnowledgeIngestResult> {
    const errorMap = this.loadErrorMap();
    const result: StaticKnowledgeIngestResult = {
      source: "static_error_map",
      processed: 0,
      created: 0,
      updated: 0,
      ragRecordsCreated: 0,
      ragRecordsExisting: 0,
      skipped: 0,
    };
    let ragLogFile: LogFile | null = null;

    for (const [category, errorTypes] of Object.entries(errorMap)) {
      for (const [errorType, entry] of Object.entries(errorTypes)) {
        result.processed++;

        const suggestedSolution = [
          `Root cause: ${entry.root_cause}`,
          `Resolution: ${entry.resolution_steps.join(" ")}`,
          entry.prevention_measures.length
            ? `Prevention: ${entry.prevention_measures.join(" ")}`
            : "",
        ].filter(Boolean).join("\n");

        const existing = await storage.findMatchingTrainingData({
          errorType,
          severity: entry.severity,
          suggestedSolution,
        });

        if (existing) {
          await storage.updateTrainingDataConfidence(existing.id, 0.02);
          result.updated++;
        } else {
          await storage.createTrainingData({
            errorType,
            severity: entry.severity,
            suggestedSolution,
            source: "static_error_map",
            isValidated: true,
            validatedBy: "system_static_knowledge_ingestor",
            validatedAt: new Date(),
            confidence: 0.82,
            features: {
              category,
              patterns: entry.pattern,
              rootCause: entry.root_cause,
              resolutionSteps: entry.resolution_steps,
              preventionMeasures: entry.prevention_measures,
              codeExample: entry.code_example,
            },
            originalData: {
              category,
              errorType,
              ...entry,
            },
          });
          result.created++;
        }

        if (!ragLogFile) {
          ragLogFile = await storage.createLogFile({
            filename: `static-error-map-${Date.now()}.json`,
            originalName: "error-map.json",
            fileType: "training_seed",
            fileSize: Buffer.byteLength(JSON.stringify(errorMap)),
            mimeType: "application/json",
            status: "completed",
            totalErrors: 0,
            criticalErrors: 0,
            highErrors: 0,
            mediumErrors: 0,
            lowErrors: 0,
          } as any);
        }

        const ragCreated = await this.ensureRagKnowledgeRecord({
          category,
          errorType,
          entry,
          fileId: ragLogFile.id,
        });

        if (ragCreated) {
          result.ragRecordsCreated++;
        } else {
          result.ragRecordsExisting++;
        }
      }
    }

    return result;
  }

  private loadErrorMap(): StaticErrorMap {
    const __filename = fileURLToPath(import.meta.url);
    const __dirname = dirname(__filename);
    const filePath = join(__dirname, "error-map.json");
    return JSON.parse(readFileSync(filePath, "utf-8")) as StaticErrorMap;
  }

  private async ensureRagKnowledgeRecord(input: {
    category: string;
    errorType: string;
    entry: StaticErrorMapEntry;
    fileId: number;
  }): Promise<boolean> {
    const message = `${input.errorType}: ${input.entry.pattern.join(" ")}`;
    const existing = await db
      .select({ id: errorLogs.id })
      .from(errorLogs)
      .where(
        and(
          eq(errorLogs.errorType, input.errorType),
          eq(errorLogs.message, message),
          eq(errorLogs.resolved, true)
        )
      )
      .limit(1);

    if (existing.length > 0) return false;

    const errorLog = await storage.createErrorLog({
      fileId: input.fileId,
      lineNumber: 1,
      timestamp: new Date(),
      severity: input.entry.severity,
      errorType: input.errorType,
      message,
      fullText: [
        `Category: ${input.category}`,
        `Patterns: ${input.entry.pattern.join(", ")}`,
        `Root cause: ${input.entry.root_cause}`,
        `Resolution: ${input.entry.resolution_steps.join(" ")}`,
      ].join("\n"),
      pattern: input.entry.pattern.join("|"),
      resolved: true,
      mlConfidence: 0,
    } as any);

    await db.insert(aiAnalysisResults).values({
      errorLogId: errorLog.id,
      rootCauseAnalysis: input.entry.root_cause,
      howCaused: `Validated static training seed for ${input.category}/${input.errorType}`,
      resolutionSteps: input.entry.resolution_steps,
      preventionMeasures: input.entry.prevention_measures,
      codeSnippet: input.entry.code_example ?? null,
      aiConfidenceScore: 0.82,
      relatedErrors: [],
      recommendedActions: input.entry.resolution_steps,
      documentation: "Imported from static error-map training seed",
      createdAt: new Date(),
    } as any);

    return true;
  }
}

export const staticKnowledgeIngestor = new StaticKnowledgeIngestor();
