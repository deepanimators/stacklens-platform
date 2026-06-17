import { storage } from "../database/database-storage.js";
import { ExcelTrainingParser } from "../parsers/excel-training-parser.js";
import { CSVTrainingParser } from "../parsers/csv-training-parser.js";
import { TextTrainingParser } from "../parsers/text-training-parser.js";
import { DocxTrainingParser } from "../parsers/docx-training-parser.js";
import { PDFTrainingParser } from "../parsers/pdf-training-parser.js";
import {
  ColumnMapping,
  TrainingPair,
  TrainingParseResult,
  extractPairsFromRows,
  makePair,
} from "../parsers/training-parser-types.js";
import { EnhancedMLTrainingService } from "./enhanced-ml-training.js";
import { SuggestionModelTrainingService } from "./suggestion-model-training.js";
import { createVectorDatabase } from "./vector-database.js";

interface UploadSession {
  sessionId: string;
  fileName: string;
  mimeType: string;
  createdAt: number;
  parseResult: TrainingParseResult;
  pairs: TrainingPair[];
  confirmed: boolean;
}

interface ConfirmResult {
  sessionId: string;
  savedCount: number;
  invalidCount: number;
  duplicateCount: number;
  vectorIndexed: boolean;
  predictionTraining?: any;
  suggestionTraining?: any;
}

class TrainingIngestor {
  private sessions = new Map<string, UploadSession>();
  private excelParser = new ExcelTrainingParser();
  private csvParser = new CSVTrainingParser();
  private textParser = new TextTrainingParser();
  private docxParser = new DocxTrainingParser();
  private pdfParser = new PDFTrainingParser();

  async upload(file: Express.Multer.File): Promise<UploadSession> {
    const sessionId = `training_upload_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const ext = this.getExtension(file.originalname);
    const parseResult = await this.parseFile(file.buffer, file.originalname, ext);
    const pairs = parseResult.pairs || [];

    const session: UploadSession = {
      sessionId,
      fileName: file.originalname,
      mimeType: file.mimetype,
      createdAt: Date.now(),
      parseResult,
      pairs,
      confirmed: false,
    };

    this.sessions.set(sessionId, session);
    return session;
  }

  mapColumns(sessionId: string, mapping: ColumnMapping): UploadSession {
    const session = this.getSession(sessionId);
    if (session.parseResult.kind !== "structured") {
      throw new Error("Column mapping is only available for structured files");
    }

    const pairs = extractPairsFromRows(
      session.parseResult.rows,
      session.parseResult.headers,
      mapping,
      session.fileName
    );

    session.pairs = this.deduplicatePairs(pairs);
    session.parseResult.pairs = session.pairs;
    this.sessions.set(sessionId, session);
    return session;
  }

  async confirm(sessionId: string, pairsOverride?: TrainingPair[], userId?: number): Promise<ConfirmResult> {
    const session = this.getSession(sessionId);
    const incomingPairs = pairsOverride?.length
      ? pairsOverride.map((pair) => makePair({
        error: pair.error,
        suggestion: pair.suggestion,
        errorType: pair.errorType,
        severity: pair.severity,
        category: pair.category,
        confidence: pair.confidence,
        source: pair.source || session.fileName,
        rowNumber: pair.rowNumber,
        raw: pair.raw,
      }))
      : session.pairs;
    const pairs = this.deduplicatePairs(incomingPairs);
    const validPairs = pairs.filter((pair) => !pair.validationIssues?.length);
    const invalidCount = pairs.length - validPairs.length;
    const duplicateCount = (pairsOverride?.length ? pairsOverride.length : session.pairs.length) - pairs.length;

    if (validPairs.length === 0) {
      throw new Error("No valid training pairs to confirm. Review the extracted errors and suggestions first.");
    }

    for (const pair of validPairs) {
      await storage.createTrainingData({
        errorType: pair.errorType,
        severity: pair.severity,
        suggestedSolution: pair.suggestion,
        sourceFile: session.fileName,
        lineNumber: pair.rowNumber,
        contextBefore: pair.error,
        confidence: pair.confidence,
        source: `manual_upload:${pair.source}`,
        isValidated: true,
        validatedBy: userId ? String(userId) : "training-upload",
        validatedAt: Date.now(),
        features: {
          category: pair.category,
          sourceSessionId: sessionId,
          uploadedFileName: session.fileName,
        },
        originalData: {
          error: pair.error,
          errorMessage: pair.error,
          suggestion: pair.suggestion,
          raw: pair.raw,
        },
      });
    }

    const vectorIndexed = await this.indexPairs(validPairs);
    const [predictionTraining, suggestionTraining] = await Promise.allSettled([
      this.trainPredictionModel(validPairs),
      this.trainSuggestionModel(validPairs),
    ]);

    session.confirmed = true;
    session.pairs = validPairs;

    return {
      sessionId,
      savedCount: validPairs.length,
      invalidCount,
      duplicateCount,
      vectorIndexed,
      predictionTraining: predictionTraining.status === "fulfilled"
        ? predictionTraining.value
        : { success: false, error: predictionTraining.reason?.message || String(predictionTraining.reason) },
      suggestionTraining: suggestionTraining.status === "fulfilled"
        ? suggestionTraining.value
        : { success: false, error: suggestionTraining.reason?.message || String(suggestionTraining.reason) },
    };
  }

  getSession(sessionId: string): UploadSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error("Training upload session not found");
    return session;
  }

  serializeSession(session: UploadSession) {
    const structured = session.parseResult.kind === "structured" ? session.parseResult : undefined;
    const unstructured = session.parseResult.kind === "unstructured" ? session.parseResult : undefined;

    return {
      sessionId: session.sessionId,
      fileName: session.fileName,
      kind: session.parseResult.kind,
      headers: structured?.headers || [],
      previewRows: structured?.previewRows || [],
      suggestedMapping: structured?.suggestedMapping || null,
      rawTextPreview: unstructured?.rawText.slice(0, 5000) || null,
      pairs: session.pairs,
      stats: this.calculateStats(session.pairs),
      requiresMapping: session.parseResult.kind === "structured" && session.pairs.length === 0,
    };
  }

  private async parseFile(buffer: Buffer, fileName: string, ext: string): Promise<TrainingParseResult> {
    if ([".xlsx", ".xls"].includes(ext)) return this.excelParser.parse(buffer, fileName);
    if (ext === ".csv") return this.csvParser.parse(buffer, fileName);
    if (ext === ".docx") return this.docxParser.parse(buffer, fileName);
    if (ext === ".pdf") return this.pdfParser.parse(buffer, fileName);
    if (ext === ".txt" || ext === ".log" || ext === ".json") return this.textParser.parse(buffer, fileName);
    throw new Error("Unsupported training upload file type");
  }

  private getExtension(fileName: string): string {
    const dotIndex = fileName.lastIndexOf(".");
    return dotIndex >= 0 ? fileName.slice(dotIndex).toLowerCase() : "";
  }

  private deduplicatePairs(pairs: TrainingPair[]): TrainingPair[] {
    const seen = new Set<string>();
    const deduped: TrainingPair[] = [];

    for (const pair of pairs) {
      const key = `${pair.error.trim().toLowerCase()}::${pair.suggestion.trim().toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(pair);
      }
    }

    return deduped;
  }

  private calculateStats(pairs: TrainingPair[]) {
    return {
      total: pairs.length,
      valid: pairs.filter((pair) => !pair.validationIssues?.length).length,
      invalid: pairs.filter((pair) => pair.validationIssues?.length).length,
      severities: pairs.reduce<Record<string, number>>((acc, pair) => {
        acc[pair.severity] = (acc[pair.severity] || 0) + 1;
        return acc;
      }, {}),
      errorTypes: pairs.reduce<Record<string, number>>((acc, pair) => {
        acc[pair.errorType] = (acc[pair.errorType] || 0) + 1;
        return acc;
      }, {}),
    };
  }

  private async indexPairs(pairs: TrainingPair[]): Promise<boolean> {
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
      console.warn("Vector indexing failed for training upload:", error);
      return false;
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

export const trainingIngestor = new TrainingIngestor();
