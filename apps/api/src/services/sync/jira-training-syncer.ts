import axios, { AxiosInstance } from "axios";
import { eq } from "drizzle-orm";
import { db } from "../../database/db.js";
import { jiraIntegrationConfig } from "@shared/postgres-schema";
import {
  externalDataIngestor,
  ExternalSyncResult,
  ExternalTrainingInput,
} from "./external-data-ingestor.js";

interface JiraClientContext {
  client: AxiosInstance;
  host: string;
  projectKey: string;
}

export class JiraTrainingSyncer {
  async syncResolvedIssues(userId: number, maxResults = 100): Promise<ExternalSyncResult> {
    const logId = await externalDataIngestor.startLog("jira", userId);

    try {
      const context = await this.getClient(userId);
      const issues = await this.fetchResolvedIssues(context, maxResults);
      const pairs = this.extractPairs(issues, context.host);
      const result = await externalDataIngestor.ingestPairs({
        source: "jira",
        inputs: pairs,
        recordsFetched: issues.length,
        userId,
        sourceFile: `${context.host}/browse/${context.projectKey}`,
      });

      await externalDataIngestor.completeLog(logId, result, {
        projectKey: context.projectKey,
        maxResults,
      });
      return result;
    } catch (error) {
      const result = this.failed(error);
      await externalDataIngestor.completeLog(logId, result);
      return result;
    }
  }

  private async getClient(userId: number): Promise<JiraClientContext> {
    const [config] = await db
      .select()
      .from(jiraIntegrationConfig)
      .where(eq(jiraIntegrationConfig.userId, userId))
      .limit(1);

    const host = this.normalizeHost(config?.jiraHost || process.env.JIRA_HOST || (process.env.JIRA_DOMAIN ? `https://${process.env.JIRA_DOMAIN}` : ""));
    const projectKey = config?.jiraProjectKey || process.env.JIRA_PROJECT_KEY || "";
    const userEmail = config?.jiraUserEmail || process.env.JIRA_USER_EMAIL || process.env.JIRA_EMAIL || "";
    const apiToken = config?.jiraApiToken || process.env.JIRA_API_TOKEN || "";

    if (!host || !projectKey || !userEmail || !apiToken) {
      throw new Error("Jira sync requires host, project key, user email, and API token.");
    }

    return {
      host,
      projectKey,
      client: axios.create({
        baseURL: `${host}/rest/api/3`,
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

  private async fetchResolvedIssues(context: JiraClientContext, maxResults: number): Promise<any[]> {
    const jql = `project = "${context.projectKey}" AND statusCategory = Done ORDER BY updated DESC`;
    try {
      const response = await context.client.get("/search/jql", {
        params: {
          jql,
          maxResults,
          fields: "summary,description,comment,labels,priority,status,resolution,updated",
        },
      });

      return response.data?.issues || [];
    } catch (error: any) {
      const status = error?.response?.status;
      const detail = error?.response?.data?.errorMessages?.join("; ") ||
        error?.response?.data?.message ||
        error?.message ||
        "Jira issue search failed";

      throw new Error(`Jira resolved issue search failed${status ? ` (${status})` : ""}: ${detail}`);
    }
  }

  private normalizeHost(host: string): string {
    return host.trim().replace(/\/+$/, "");
  }

  private extractPairs(issues: any[], host: string): ExternalTrainingInput[] {
    const pairs: ExternalTrainingInput[] = [];

    for (const issue of issues) {
      const fields = issue.fields || {};
      const summary = fields.summary || "";
      const description = this.extractText(fields.description);
      const comments = (fields.comment?.comments || []).map((comment: any) => ({
        id: comment.id,
        body: this.extractText(comment.body),
        created: comment.created,
        author: comment.author?.displayName,
      })).filter((comment: any) => comment.body);

      const resolutionComments = comments.filter((comment: any) =>
        /(fix|fixed|resolve|resolved|resolution|workaround|mitigat|restart|deploy|rollback|patch|upgrade|update)/i.test(comment.body)
      );
      const selectedComments = resolutionComments.length > 0 ? resolutionComments : comments.slice(-2);
      const suggestion = selectedComments.map((comment: any) => comment.body).join("\n\n").trim();

      if (!summary || !suggestion) continue;

      pairs.push({
        error: [summary, description].filter(Boolean).join("\n\n"),
        suggestion,
        errorType: (fields.labels || [])[0] || fields.status?.name || "Jira Resolved Issue",
        severity: this.mapPriority(fields.priority?.name),
        category: "jira",
        confidence: resolutionComments.length > 0 ? 0.88 : 0.72,
        source: `jira:${issue.key}`,
        sourceId: issue.key,
        sourceUrl: `${host}/browse/${issue.key}`,
        raw: {
          key: issue.key,
          status: fields.status?.name,
          resolution: fields.resolution?.name,
          labels: fields.labels || [],
          updated: fields.updated,
        },
      });
    }

    return pairs;
  }

  private extractText(node: any): string {
    if (!node) return "";
    if (typeof node === "string") return node;
    if (Array.isArray(node)) return node.map((child) => this.extractText(child)).filter(Boolean).join(" ");
    if (typeof node === "object") {
      const text = typeof node.text === "string" ? node.text : "";
      const children = Array.isArray(node.content)
        ? node.content.map((child: any) => this.extractText(child)).filter(Boolean).join(" ")
        : "";
      return [text, children].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    }
    return "";
  }

  private mapPriority(priority?: string): string {
    const value = (priority || "").toLowerCase();
    if (/highest|critical|blocker/.test(value)) return "critical";
    if (/high|major/.test(value)) return "high";
    if (/low|minor|trivial/.test(value)) return "low";
    return "medium";
  }

  private failed(error: unknown): ExternalSyncResult {
    return {
      source: "jira",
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

export const jiraTrainingSyncer = new JiraTrainingSyncer();
