import axios, { AxiosInstance } from "axios";
import { eq } from "drizzle-orm";
import { db } from "../../database/db.js";
import { pagerdutyIntegrationConfig } from "@shared/postgres-schema";
import {
  externalDataIngestor,
  ExternalSyncResult,
  ExternalTrainingInput,
} from "./external-data-ingestor.js";

interface PagerDutyContext {
  client: AxiosInstance;
  userEmail?: string;
}

export class PagerDutyIncidentSyncer {
  async syncResolvedIncidents(userId: number, limit = 100): Promise<ExternalSyncResult> {
    const logId = await externalDataIngestor.startLog("pagerduty", userId);

    try {
      const context = await this.getContext(userId);
      const incidents = await this.fetchResolvedIncidents(context, limit);
      const inputs: ExternalTrainingInput[] = [];

      for (const incident of incidents) {
        const notes = await this.fetchNotes(context, incident.id);
        const noteText = notes.map((note: any) => note.content).filter(Boolean).join("\n");
        const suggestion = [
          incident.resolve_reason,
          incident.resolution,
          noteText,
        ].filter(Boolean).join("\n\n").trim();

        if (!incident.title || !suggestion) continue;

        inputs.push({
          error: [
            incident.title,
            incident.description,
            incident.service?.summary ? `Service: ${incident.service.summary}` : "",
          ].filter(Boolean).join("\n\n"),
          suggestion,
          errorType: incident.service?.summary || "PagerDuty Incident",
          severity: this.mapUrgency(incident.urgency),
          category: "pagerduty",
          confidence: notes.length > 0 ? 0.84 : 0.68,
          source: `pagerduty:${incident.id}`,
          sourceId: incident.id,
          sourceUrl: incident.html_url,
          raw: {
            incidentNumber: incident.incident_number,
            status: incident.status,
            urgency: incident.urgency,
            resolvedAt: incident.resolved_at,
            service: incident.service?.summary,
          },
        });
      }

      const result = await externalDataIngestor.ingestPairs({
        source: "pagerduty",
        inputs,
        recordsFetched: incidents.length,
        userId,
        sourceFile: "pagerduty:resolved-incidents",
      });

      await externalDataIngestor.completeLog(logId, result, { limit });
      return result;
    } catch (error) {
      const result = this.failed(error);
      await externalDataIngestor.completeLog(logId, result);
      return result;
    }
  }

  private async getContext(userId: number): Promise<PagerDutyContext> {
    const [config] = await db
      .select()
      .from(pagerdutyIntegrationConfig)
      .where(eq(pagerdutyIntegrationConfig.userId, userId))
      .limit(1);

    const apiKey = (config as any)?.restApiKey || process.env.PAGERDUTY_REST_API_KEY || process.env.PAGERDUTY_API_KEY || "";
    if (!apiKey) {
      throw new Error("PagerDuty incident sync requires a REST API key.");
    }

    const userEmail = process.env.PAGERDUTY_FROM_EMAIL || process.env.ADMIN_EMAIL;

    return {
      userEmail,
      client: axios.create({
        baseURL: "https://api.pagerduty.com",
        headers: {
          Accept: "application/vnd.pagerduty+json;version=2",
          Authorization: `Token token=${apiKey}`,
          ...(userEmail ? { From: userEmail } : {}),
        },
      }),
    };
  }

  private async fetchResolvedIncidents(context: PagerDutyContext, limit: number): Promise<any[]> {
    const response = await context.client.get("/incidents", {
      params: {
        "statuses[]": "resolved",
        limit,
        sort_by: "resolved_at:desc",
      },
    });

    return response.data?.incidents || [];
  }

  private async fetchNotes(context: PagerDutyContext, incidentId: string): Promise<any[]> {
    try {
      const response = await context.client.get(`/incidents/${incidentId}/notes`, {
        params: { limit: 100 },
      });
      return response.data?.notes || [];
    } catch (error) {
      console.warn(`PagerDuty notes fetch failed for incident ${incidentId}:`, error);
      return [];
    }
  }

  private mapUrgency(urgency?: string): string {
    const value = (urgency || "").toLowerCase();
    if (value === "high") return "high";
    if (value === "low") return "low";
    return "medium";
  }

  private failed(error: unknown): ExternalSyncResult {
    return {
      source: "pagerduty",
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

export const pagerDutyIncidentSyncer = new PagerDutyIncidentSyncer();
