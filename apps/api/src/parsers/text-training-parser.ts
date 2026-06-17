import { GoogleGenerativeAI } from "@google/generative-ai";
import { getGeminiKey } from "../utils/get-api-credential.js";
import { TrainingPair, UnstructuredParseResult, makePair } from "./training-parser-types.js";

export class TextTrainingParser {
  async parse(buffer: Buffer, fileName: string): Promise<UnstructuredParseResult> {
    const rawText = buffer.toString("utf8").trim();
    const structuredPairs = this.parseStructuredText(rawText, fileName);
    const pairs = structuredPairs.length > 0
      ? structuredPairs
      : await this.extractWithGemini(rawText, fileName);

    return {
      kind: "unstructured",
      rawText,
      pairs,
    };
  }

  parseText(rawText: string, source: string): Promise<UnstructuredParseResult> {
    return this.parse(Buffer.from(rawText, "utf8"), source);
  }

  private parseStructuredText(rawText: string, source: string): TrainingPair[] {
    const jsonPairs = this.tryParseJson(rawText, source);
    if (jsonPairs.length > 0) return jsonPairs;

    const tillsterPairs = this.parseTillsterCommonErrorSections(rawText, source);
    if (tillsterPairs.length > 0) return tillsterPairs;

    const blocks = rawText.split(/\n\s*\n/);
    const pairs: TrainingPair[] = [];

    for (const [index, block] of blocks.entries()) {
      const error = this.matchField(block, /(?:error|issue|problem|failure|exception)\s*[:=-]\s*(.+)/i);
      const suggestion = this.matchField(block, /(?:suggestion|solution|fix|resolution|remediation)\s*[:=-]\s*(.+)/i);
      const errorType = this.matchField(block, /(?:type|category)\s*[:=-]\s*(.+)/i);
      const severity = this.matchField(block, /(?:severity|priority|level)\s*[:=-]\s*(.+)/i);

      if (error && suggestion) {
        pairs.push(makePair({
          error,
          suggestion,
          errorType,
          severity,
          source,
          rowNumber: index + 1,
          confidence: 0.8,
          raw: { block },
        }));
      }
    }

    return pairs;
  }

  private parseTillsterCommonErrorSections(rawText: string, source: string): TrainingPair[] {
    if (!/Definition of this error:/i.test(rawText) || !/Possible Root Cause:/i.test(rawText)) {
      return [];
    }

    const lines = rawText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const starts: number[] = [];

    lines.forEach((line, index) => {
      if (/^Error\s+\d+\s*:/i.test(line)
        || /^Transaction Log\s*-\s*Error Message\s*:/i.test(line)
        || /^Error Message\s*:/i.test(line)) {
        starts.push(index);
      }
    });

    const pairs: TrainingPair[] = [];
    for (let i = 0; i < starts.length; i += 1) {
      const start = starts[i];
      const end = starts[i + 1] ?? lines.length;
      const section = lines.slice(start, end);
      const error = this.extractTillsterError(section);
      const definition = this.collectTillsterSection(section, /^Definition of this error:/i, [
        /^Possible Root Cause:/i,
        /^Troubleshooting (?:To Perform|Steps):/i,
      ]);
      const rootCause = this.collectTillsterSection(section, /^Possible Root Cause:/i, [
        /^Troubleshooting (?:To Perform|Steps):/i,
      ]);
      const troubleshooting = this.collectTillsterSection(section, /^Troubleshooting (?:To Perform|Steps):/i, []);

      if (!error || !troubleshooting) continue;

      const suggestion = [
        definition ? `Definition: ${definition}` : "",
        rootCause ? `Root cause: ${rootCause}` : "",
        `Troubleshooting: ${troubleshooting}`,
      ].filter(Boolean).join("\n");

      pairs.push(makePair({
        error,
        suggestion,
        errorType: this.inferTillsterType(error),
        severity: this.inferTillsterSeverity(error),
        category: this.inferTillsterType(error),
        source,
        rowNumber: start + 1,
        confidence: 0.92,
        raw: { section: section.join("\n") },
      }));
    }

    return pairs;
  }

  private extractTillsterError(section: string[]): string | undefined {
    const first = section[0] || "";
    const explicit = first.match(/^Error\s+\d+\s*:\s*(.+)$/i) || first.match(/^Error Message\s*:\s*(.+)$/i);
    if (explicit?.[1]) return explicit[1].trim();

    for (const line of section) {
      const xmlError = line.match(/<Error[^>]*>(.+?)<\/Error>/i);
      if (xmlError?.[1]) return xmlError[1].trim();
      if (/INVALID ORDER VALUE MEAL/i.test(line)) return "INVALID ORDER VALUE MEAL - NOT ENOUGH ITEMS";
    }

    return undefined;
  }

  private collectTillsterSection(section: string[], heading: RegExp, stopHeadings: RegExp[]): string {
    const start = section.findIndex((line) => heading.test(line));
    if (start < 0) return "";

    const collected: string[] = [];
    for (const line of section.slice(start + 1)) {
      if (stopHeadings.some((stop) => stop.test(line))) break;
      if (/^Log File\s/i.test(line) || this.looksLikeLogLine(line) || /^<Errors?>/i.test(line) || /^<\/Errors?>/i.test(line)) {
        continue;
      }
      collected.push(line);
    }

    return collected.join(" ").replace(/\s+/g, " ").trim();
  }

  private looksLikeLogLine(line: string): boolean {
    return /^\d{4}-\d{2}-\d{2}\/\d{2}:\d{2}:\d{2}\.\d+\//.test(line);
  }

  private inferTillsterType(error: string): string {
    const lower = error.toLowerCase();
    if (/printer|openport/.test(lower)) return "Printer Device";
    if (/card_authorization_failed|card|payment|acct/.test(lower)) return "Payment Authorization";
    if (/403|forbidden|auth|token/.test(lower)) return "POS Authentication";
    if (/invalid order value meal|meal|combo|plu/.test(lower)) return "POS Menu Configuration";
    if (/checkemployeeref|employee/.test(lower)) return "POS Employee Configuration";
    if (/connection refused|simphony/.test(lower)) return "POS Connectivity";
    return "POS Application";
  }

  private inferTillsterSeverity(error: string): string {
    const lower = error.toLowerCase();
    if (/connection refused|403|checkemployeeref|invalid order value meal/.test(lower)) return "high";
    if (/card_authorization_failed|printer|openport/.test(lower)) return "medium";
    return "medium";
  }

  private tryParseJson(rawText: string, source: string): TrainingPair[] {
    const parseCandidate = (value: string) => {
      try {
        return JSON.parse(value);
      } catch {
        return null;
      }
    };

    const parsed = parseCandidate(rawText);
    const records = this.normalizeJsonRecords(parsed)
      || rawText.split(/\r?\n/)
        .map(parseCandidate)
        .flatMap((record) => this.normalizeJsonRecords(record) || [])
        .filter(Boolean);

    return records
      .map((record: any, index: number) => makePair({
        error: record.error || record.errorDescription || record.message || "",
        suggestion: record.suggestion || record.suggestedFix || record.solution || record.resolution || "",
        errorType: record.errorType || record.type || record.category,
        severity: record.severity,
        category: record.category,
        source,
        rowNumber: index + 1,
        confidence: 0.85,
        raw: record,
      }))
      .filter((pair) => pair.error || pair.suggestion);
  }

  private normalizeJsonRecords(parsed: any): any[] | null {
    if (!parsed) return null;
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed.pairs)) return parsed.pairs;
    if (Array.isArray(parsed.records)) return parsed.records;
    if (Array.isArray(parsed.trainingData)) return parsed.trainingData;
    if (parsed.error || parsed.errorDescription || parsed.message || parsed.suggestion || parsed.solution) {
      return [parsed];
    }
    return null;
  }

  private async extractWithGemini(rawText: string, source: string): Promise<TrainingPair[]> {
    const apiKey = await getGeminiKey();
    if (!apiKey) return [];

    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });
    const prompt = `Extract error descriptions and their solutions from this text as strict JSON only.
Return an array of objects with these keys: error, suggestion, errorType, severity.
Use severity as one of critical, high, medium, low. If unsure use medium.

Text:
${rawText.slice(0, 24000)}`;

    try {
      const result = await model.generateContent(prompt);
      const text = result.response.text().replace(/```json|```/g, "").trim();
      const records = JSON.parse(text);
      if (!Array.isArray(records)) return [];

      return records
        .map((record: any, index: number) => makePair({
          error: record.error || "",
          suggestion: record.suggestion || "",
          errorType: record.errorType,
          severity: record.severity,
          source,
          rowNumber: index + 1,
          confidence: 0.75,
          raw: record,
        }))
        .filter((pair) => pair.error || pair.suggestion);
    } catch (error) {
      console.warn("Gemini training extraction failed:", error);
      return [];
    }
  }

  private matchField(text: string, pattern: RegExp): string | undefined {
    const match = text.match(pattern);
    return match?.[1]?.trim();
  }
}
