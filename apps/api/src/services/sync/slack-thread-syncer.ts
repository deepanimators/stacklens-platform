import axios from "axios";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { eq } from "drizzle-orm";
import { db } from "../../database/db.js";
import { slackIntegrationConfig } from "@shared/postgres-schema";
import { getGeminiKey } from "../../utils/get-api-credential.js";
import {
  externalDataIngestor,
  ExternalSyncResult,
  ExternalTrainingInput,
} from "./external-data-ingestor.js";

interface SlackContext {
  botToken: string;
  channel: string;
}

export class SlackThreadSyncer {
  async syncIncidentThreads(userId: number, limit = 100): Promise<ExternalSyncResult> {
    const logId = await externalDataIngestor.startLog("slack", userId);

    try {
      const context = await this.getContext(userId);
      const channelId = await this.resolveChannelId(context);
      const messages = await this.fetchHistory(context.botToken, channelId, limit);
      const incidentMessages = messages.filter((message: any) => this.isIncidentSeed(message));
      const inputs: ExternalTrainingInput[] = [];

      for (const message of incidentMessages) {
        const threadTs = message.thread_ts || message.ts;
        const replies = await this.fetchReplies(context.botToken, channelId, threadTs);
        const threadText = replies.map((reply: any) => reply.text).filter(Boolean).join("\n");
        const extracted = await this.extractPair(threadText);
        if (!extracted) continue;

        inputs.push({
          error: extracted.error,
          suggestion: extracted.suggestion,
          errorType: extracted.errorType || "Slack Incident Thread",
          severity: extracted.severity || "medium",
          category: "slack",
          confidence: extracted.confidence || 0.74,
          source: `slack:${channelId}:${threadTs}`,
          sourceId: threadTs,
          raw: {
            channel: channelId,
            threadTs,
            messageCount: replies.length,
          },
        });
      }

      const result = await externalDataIngestor.ingestPairs({
        source: "slack",
        inputs,
        recordsFetched: incidentMessages.length,
        userId,
        sourceFile: `slack:${channelId}`,
      });

      await externalDataIngestor.completeLog(logId, result, {
        channel: channelId,
        limit,
      });
      return result;
    } catch (error) {
      const result = this.failed(error);
      await externalDataIngestor.completeLog(logId, result);
      return result;
    }
  }

  private async getContext(userId: number): Promise<SlackContext> {
    const [config] = await db
      .select()
      .from(slackIntegrationConfig)
      .where(eq(slackIntegrationConfig.userId, userId))
      .limit(1);

    const botToken = config?.slackBotToken || process.env.SLACK_BOT_TOKEN || "";
    const channel = config?.defaultChannel || process.env.SLACK_INCIDENT_CHANNEL || process.env.SLACK_DEFAULT_CHANNEL || "";

    if (!botToken || !channel) {
      throw new Error("Slack sync requires a bot token and default incident channel.");
    }

    return { botToken, channel };
  }

  private async resolveChannelId(context: SlackContext): Promise<string> {
    if (!context.channel.startsWith("#")) return context.channel;
    const channelName = context.channel.slice(1);

    try {
      const response = await axios.get("https://slack.com/api/conversations.list", {
        headers: { Authorization: `Bearer ${context.botToken}` },
        params: {
          types: "public_channel,private_channel",
          limit: 1000,
        },
      });

      const match = (response.data?.channels || []).find((channel: any) => channel.name === channelName);
      return match?.id || context.channel;
    } catch {
      return context.channel;
    }
  }

  private async fetchHistory(botToken: string, channel: string, limit: number): Promise<any[]> {
    const response = await axios.get("https://slack.com/api/conversations.history", {
      headers: { Authorization: `Bearer ${botToken}` },
      params: {
        channel,
        limit,
      },
    });

    if (!response.data?.ok) {
      throw new Error(response.data?.error || "Slack conversations.history failed");
    }

    return response.data.messages || [];
  }

  private async fetchReplies(botToken: string, channel: string, threadTs: string): Promise<any[]> {
    const response = await axios.get("https://slack.com/api/conversations.replies", {
      headers: { Authorization: `Bearer ${botToken}` },
      params: {
        channel,
        ts: threadTs,
        limit: 100,
      },
    });

    if (!response.data?.ok) {
      return [];
    }

    return response.data.messages || [];
  }

  private isIncidentSeed(message: any): boolean {
    const text = String(message.text || "");
    return !!(message.thread_ts || message.reply_count) &&
      /(stacklens|incident|alert|critical|error|outage|resolved|resolution)/i.test(text);
  }

  private async extractPair(threadText: string): Promise<{
    error: string;
    suggestion: string;
    errorType?: string;
    severity?: string;
    confidence?: number;
  } | null> {
    if (threadText.trim().length < 40) return null;

    const geminiPair = await this.extractWithGemini(threadText);
    if (geminiPair) return geminiPair;

    const lines = threadText.split(/\n+/).map((line) => line.trim()).filter(Boolean);
    const firstError = lines.find((line) => /(error|alert|incident|failed|timeout|critical)/i.test(line)) || lines[0];
    const resolutionLines = lines.filter((line) =>
      /(resolved|fixed|restart|rollback|deployed|patched|mitigated|workaround|root cause|solution)/i.test(line)
    );
    const suggestion = resolutionLines.length > 0 ? resolutionLines.join("\n") : lines.slice(-3).join("\n");

    if (!firstError || !suggestion) return null;

    return {
      error: firstError,
      suggestion,
      errorType: "Slack Incident Thread",
      severity: /critical|sev1|p0/i.test(threadText) ? "critical" : "medium",
      confidence: resolutionLines.length > 0 ? 0.7 : 0.55,
    };
  }

  private async extractWithGemini(threadText: string): Promise<any | null> {
    const apiKey = await getGeminiKey();
    if (!apiKey) return null;

    try {
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });
      const prompt = `Extract one incident training pair from this Slack thread as strict JSON only.
Use keys: error, suggestion, errorType, severity, confidence.
Severity must be one of critical, high, medium, low.

Thread:
${threadText.slice(0, 18000)}`;

      const result = await model.generateContent(prompt);
      const text = result.response.text().replace(/```json|```/g, "").trim();
      const parsed = JSON.parse(text);
      if (!parsed?.error || !parsed?.suggestion) return null;
      return {
        error: String(parsed.error),
        suggestion: String(parsed.suggestion),
        errorType: parsed.errorType,
        severity: parsed.severity,
        confidence: parsed.confidence || 0.76,
      };
    } catch (error) {
      console.warn("Slack Gemini extraction failed:", error);
      return null;
    }
  }

  private failed(error: unknown): ExternalSyncResult {
    return {
      source: "slack",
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

export const slackThreadSyncer = new SlackThreadSyncer();
