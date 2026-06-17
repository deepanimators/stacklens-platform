import axios, { AxiosInstance } from "axios";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { eq } from "drizzle-orm";
import { db } from "../../database/db.js";
import { confluenceIntegrationConfig } from "@shared/postgres-schema";
import { getGeminiKey } from "../../utils/get-api-credential.js";
import {
  externalDataIngestor,
  ExternalSyncResult,
  ExternalTrainingInput,
} from "./external-data-ingestor.js";

interface ConfluenceClientContext {
  client: AxiosInstance;
  host: string;
  spaceKey: string;
}

export class ConfluenceKbSyncer {
  async syncKnowledgeBase(userId: number, limit = 100): Promise<ExternalSyncResult> {
    const logId = await externalDataIngestor.startLog("confluence", userId);

    try {
      const context = await this.getClient(userId);
      const pages = await this.fetchPages(context, limit);
      const inputs: ExternalTrainingInput[] = [];

      for (const page of pages) {
        const content = await this.fetchPageContent(context, page.id);
        const cleanText = this.stripMarkup(content);
        const extractedPairs = await this.extractTrainingPairs(page, cleanText, context);

        if (extractedPairs.length > 0) {
          inputs.push(...extractedPairs);
          continue;
        }

        const chunks = this.chunkText(cleanText);
        chunks.forEach((chunk, index) => inputs.push(this.makeKnowledgeChunkInput(page, chunk, index, context)));
      }

      const result = await externalDataIngestor.ingestPairs({
        source: "confluence",
        inputs,
        recordsFetched: pages.length,
        userId,
        sourceFile: `${context.host}/wiki/spaces/${context.spaceKey}`,
      });

      await externalDataIngestor.completeLog(logId, result, {
        spaceKey: context.spaceKey,
        pageLimit: limit,
      });
      return result;
    } catch (error) {
      const result = this.failed(error);
      await externalDataIngestor.completeLog(logId, result);
      return result;
    }
  }

  private async getClient(userId: number): Promise<ConfluenceClientContext> {
    const [config] = await db
      .select()
      .from(confluenceIntegrationConfig)
      .where(eq(confluenceIntegrationConfig.userId, userId))
      .limit(1);

    const host = this.normalizeHost(config?.confluenceHost || process.env.CONFLUENCE_HOST || "");
    const spaceKey = config?.confluenceSpaceKey || process.env.CONFLUENCE_SPACE_KEY || "";
    const userEmail = config?.confluenceUserEmail || process.env.CONFLUENCE_USER_EMAIL || "";
    const apiToken = config?.confluenceApiToken || process.env.CONFLUENCE_API_TOKEN || "";

    if (!host || !spaceKey || !userEmail || !apiToken) {
      throw new Error("Confluence sync requires host, space key, user email, and API token.");
    }

    return {
      host,
      spaceKey,
      client: axios.create({
        baseURL: `${host}/wiki/rest/api`,
        auth: {
          username: userEmail,
          password: apiToken,
        },
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
      }),
    };
  }

  private async fetchPages(context: ConfluenceClientContext, limit: number): Promise<any[]> {
    const pages: any[] = [];
    let start = 0;
    const pageSize = Math.min(50, limit);

    while (pages.length < limit) {
      const response = await context.client.get("/content/search", {
        params: {
          cql: `space = "${context.spaceKey}" AND type = page`,
          limit: pageSize,
          start,
        },
      });

      const results = response.data?.results || [];
      pages.push(...results);
      if (results.length < pageSize) break;
      start += results.length;
    }

    return pages.slice(0, limit);
  }

  private async fetchPageContent(context: ConfluenceClientContext, pageId: string): Promise<string> {
    const response = await context.client.get(`/content/${pageId}`, {
      params: { expand: "body.storage" },
    });
    return response.data?.body?.storage?.value || "";
  }

  private stripMarkup(value: string): string {
    return value
      .replace(/<ac:structured-macro[\s\S]*?<\/ac:structured-macro>/g, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, "\"")
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, " ")
      .trim();
  }

  private chunkText(text: string, wordsPerChunk = 350): string[] {
    const words = text.split(/\s+/).filter(Boolean);
    const chunks: string[] = [];

    for (let index = 0; index < words.length; index += wordsPerChunk) {
      const chunk = words.slice(index, index + wordsPerChunk).join(" ").trim();
      if (chunk.length >= 80) chunks.push(chunk);
    }

    return chunks;
  }

  private makeKnowledgeChunkInput(
    page: any,
    chunk: string,
    index: number,
    context: ConfluenceClientContext
  ): ExternalTrainingInput {
    return {
      error: `${page.title}\n\n${chunk.slice(0, 700)}`,
      suggestion: chunk,
      errorType: "Confluence Knowledge Base",
      severity: "medium",
      category: "confluence",
      confidence: 0.62,
      source: `confluence:${page.id}:chunk:${index + 1}`,
      sourceId: page.id,
      sourceUrl: `${context.host}/wiki${page._links?.webui || ""}`,
      raw: {
        kind: "knowledge_chunk",
        pageId: page.id,
        title: page.title,
        chunkIndex: index + 1,
        spaceKey: context.spaceKey,
      },
    };
  }

  private async extractTrainingPairs(
    page: any,
    cleanText: string,
    context: ConfluenceClientContext
  ): Promise<ExternalTrainingInput[]> {
    if (cleanText.length < 80) return [];

    const aiPairs = await this.extractPairsWithGemini(page.title, cleanText);
    const pairs = aiPairs.length > 0 ? aiPairs : this.extractPairsHeuristically(page.title, cleanText);

    return pairs
      .filter((pair) => pair.error?.trim() && pair.suggestion?.trim())
      .slice(0, 12)
      .map((pair, index) => ({
        error: pair.error.trim(),
        suggestion: pair.suggestion.trim(),
        errorType: pair.errorType || "Confluence Runbook",
        severity: pair.severity || "medium",
        category: "confluence",
        confidence: pair.confidence || (aiPairs.length > 0 ? 0.82 : 0.68),
        source: `confluence:${page.id}:pair:${index + 1}`,
        sourceId: page.id,
        sourceUrl: `${context.host}/wiki${page._links?.webui || ""}`,
        raw: {
          kind: "runbook_pair",
          pageId: page.id,
          title: page.title,
          pairIndex: index + 1,
          spaceKey: context.spaceKey,
        },
      }));
  }

  private async extractPairsWithGemini(title: string, cleanText: string): Promise<Array<{
    error: string;
    suggestion: string;
    errorType?: string;
    severity?: string;
    confidence?: number;
  }>> {
    const apiKey = await getGeminiKey();
    if (!apiKey) return [];

    try {
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });
      const prompt = `Extract StackLens training pairs from this Confluence page.
Return strict JSON only as an array of objects with keys:
error, suggestion, errorType, severity, confidence.

Rules:
- error must describe the symptom, log message, alert, incident, or failure condition.
- suggestion must contain the resolution, workaround, or runbook steps.
- Use severity only from critical, high, medium, low.
- Return [] if the page has no clear error-to-resolution content.
- Do not invent details not present in the page.

Title: ${title}

Page text:
${cleanText.slice(0, 18000)}`;

      const result = await model.generateContent(prompt);
      const text = result.response.text().replace(/```json|```/g, "").trim();
      const parsed = JSON.parse(text);
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      console.warn("Confluence Gemini training-pair extraction failed:", error);
      return [];
    }
  }

  private extractPairsHeuristically(title: string, cleanText: string): Array<{
    error: string;
    suggestion: string;
    errorType?: string;
    severity?: string;
    confidence?: number;
  }> {
    const pairs: Array<{
      error: string;
      suggestion: string;
      errorType?: string;
      severity?: string;
      confidence?: number;
    }> = [];

    const sections = cleanText
      .split(/(?=\b(?:error|symptom|issue|problem|failure|alert|resolution|fix|solution|workaround|steps|runbook)\b[:\s-])/i)
      .map((section) => section.trim())
      .filter((section) => section.length > 30);

    for (let index = 0; index < sections.length - 1; index++) {
      const current = sections[index];
      const next = sections[index + 1];
      const looksLikeError = /^(error|symptom|issue|problem|failure|alert)\b/i.test(current);
      const looksLikeFix = /^(resolution|fix|solution|workaround|steps|runbook)\b/i.test(next);
      if (!looksLikeError || !looksLikeFix) continue;

      pairs.push({
        error: `${title}\n\n${current}`.slice(0, 2000),
        suggestion: next.slice(0, 3000),
        errorType: this.inferType(title, current),
        severity: this.inferSeverity(`${current}\n${next}`),
        confidence: 0.68,
      });
    }

    if (pairs.length === 0 && /(error|failed|failure|exception|timeout|disconnected|not responding)/i.test(cleanText) &&
      /(resolution|fix|solution|workaround|restart|replace|clear|verify|check)/i.test(cleanText)) {
      const chunks = this.chunkText(cleanText, 220);
      if (chunks.length > 0) {
        pairs.push({
          error: `${title}\n\n${chunks[0].slice(0, 1200)}`,
          suggestion: chunks.slice(1, 3).join("\n\n") || chunks[0],
          errorType: this.inferType(title, cleanText),
          severity: this.inferSeverity(cleanText),
          confidence: 0.58,
        });
      }
    }

    return pairs;
  }

  private inferType(title: string, text: string): string {
    const value = `${title} ${text}`.toLowerCase();
    if (/printer|scanner|terminal|device|hardware|openport/.test(value)) return "Hardware Error";
    if (/payment|transaction|card|pos/.test(value)) return "Payment/POS";
    if (/network|socket|timeout|dns|connect/.test(value)) return "Network/API";
    if (/browser|application|not responding|crash/.test(value)) return "Application";
    return "Confluence Runbook";
  }

  private inferSeverity(text: string): string {
    const value = text.toLowerCase();
    if (/critical|sev1|p0|outage|down|revenue/.test(value)) return "critical";
    if (/high|major|significant|unavailable/.test(value)) return "high";
    if (/low|minor|informational/.test(value)) return "low";
    return "medium";
  }

  private normalizeHost(host: string): string {
    return host.trim().replace(/\/+$/, "");
  }

  private failed(error: unknown): ExternalSyncResult {
    return {
      source: "confluence",
      status: "failed",
      recordsFetched: 0,
      pairsExtracted: 0,
      pairsSaved: 0,
      duplicateCount: 0,
      invalidCount: 0,
      vectorIndexed: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export const confluenceKbSyncer = new ConfluenceKbSyncer();
