import type { PoolClient } from "pg";
import type { Severity } from "./rules.js";

/**
 * Which channels an incident notification goes to, and how each channel is configured.
 * Routing is by severity, optionally per store (plan §6 phase 2: "routed by store and severity").
 * Override with STACKLENS_ALERT_ROUTING, for example:
 *   {"default": {"critical": ["in_app","slack","pagerduty","jira"]}, "stores": {"1234": {"warning": ["in_app"]}}}
 */

export type Channel = "in_app" | "slack" | "pagerduty" | "jira";
export type NotificationType = "opened" | "resolved" | "escalated" | "escalation_update" | "approval_requested";

type SeverityRouting = Partial<Record<Severity, Channel[]>>;

const DEFAULT_ROUTING: Record<Severity, Channel[]> = {
  critical: ["in_app", "slack", "pagerduty", "jira"],
  high: ["in_app", "slack", "pagerduty"],
  warning: ["in_app", "slack"],
  info: ["in_app"],
};

function parseOverride(): { default?: SeverityRouting; stores?: Record<string, SeverityRouting> } {
  const raw = process.env.STACKLENS_ALERT_ROUTING;
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    console.warn("⚠️ [Alerts] STACKLENS_ALERT_ROUTING is not valid JSON; using defaults");
    return {};
  }
}

export function channelsFor(severity: Severity, storeNumber: string | null, type: NotificationType): Channel[] {
  const override = parseOverride();
  const storeRouting = storeNumber ? override.stores?.[storeNumber] : undefined;
  const channels = storeRouting?.[severity] ?? override.default?.[severity] ?? DEFAULT_ROUTING[severity] ?? ["in_app"];
  switch (type) {
    // Jira tickets are opened, not closed, by StackLens; the ticket owner closes them.
    case "resolved":
      return channels.filter((c) => c !== "jira");
    // Escalation always pages and opens a ticket (plan §5 rule 13).
    case "escalated":
      return Array.from(new Set<Channel>(["in_app", ...channels, "pagerduty", "jira"]));
    case "escalation_update":
      return Array.from(new Set<Channel>(["in_app", ...channels, "pagerduty"])).filter((c) => c !== "jira");
    // Approval requests go to the in-app inbox and Slack (plan §5 rule 7).
    case "approval_requested":
      return ["in_app", "slack"];
  }
  return channels;
}

export interface ChannelConfig {
  slack?: { webhookUrl?: string; botToken?: string; channel?: string };
  pagerduty?: { routingKey: string; eventsUrl: string };
  jira?: { host: string; projectKey: string; email: string; apiToken: string; issueType: string };
}

type Queryable = Pick<PoolClient, "query">;

/** System-level config: environment variables first, otherwise the first active saved config. */
export async function loadChannelConfig(db: Queryable): Promise<ChannelConfig> {
  const cfg: ChannelConfig = {};

  const slackWebhook = process.env.SLACK_WEBHOOK_URL;
  const slackBot = process.env.SLACK_BOT_TOKEN;
  if (slackWebhook || slackBot) {
    cfg.slack = { webhookUrl: slackWebhook, botToken: slackBot, channel: process.env.SLACK_DEFAULT_CHANNEL };
  } else {
    const r = await db.query(
      `SELECT slack_webhook_url, slack_bot_token, default_channel FROM slack_integration_config
        WHERE is_active AND (slack_webhook_url IS NOT NULL OR slack_bot_token IS NOT NULL) ORDER BY id LIMIT 1`,
    ).catch(() => ({ rows: [] as any[] }));
    if (r.rows[0]) {
      cfg.slack = { webhookUrl: r.rows[0].slack_webhook_url ?? undefined, botToken: r.rows[0].slack_bot_token ?? undefined, channel: r.rows[0].default_channel ?? undefined };
    }
  }

  const pdEventsUrl = (region?: string | null) =>
    process.env.PAGERDUTY_EVENTS_URL ||
    (region?.toUpperCase() === "EU" ? "https://events.eu.pagerduty.com/v2/enqueue" : "https://events.pagerduty.com/v2/enqueue");
  const pdKey = process.env.PAGERDUTY_ROUTING_KEY || process.env.PAGERDUTY_INTEGRATION_KEY;
  if (pdKey) {
    cfg.pagerduty = { routingKey: pdKey, eventsUrl: pdEventsUrl(process.env.PAGERDUTY_REGION) };
  } else {
    const r = await db.query(
      `SELECT routing_key, region FROM pagerduty_integration_config WHERE is_active AND routing_key IS NOT NULL ORDER BY id LIMIT 1`,
    ).catch(() => ({ rows: [] as any[] }));
    if (r.rows[0]) cfg.pagerduty = { routingKey: r.rows[0].routing_key, eventsUrl: pdEventsUrl(r.rows[0].region) };
  }

  const jiraHost = process.env.JIRA_HOST || (process.env.JIRA_DOMAIN ? `https://${process.env.JIRA_DOMAIN}` : "");
  const issueType = process.env.JIRA_ISSUE_TYPE || "Task";
  if (jiraHost && process.env.JIRA_PROJECT_KEY && process.env.JIRA_API_TOKEN) {
    cfg.jira = {
      host: jiraHost.replace(/\/+$/, ""),
      projectKey: process.env.JIRA_PROJECT_KEY,
      email: process.env.JIRA_USER_EMAIL || process.env.JIRA_EMAIL || "",
      apiToken: process.env.JIRA_API_TOKEN,
      issueType,
    };
  } else {
    const r = await db.query(
      `SELECT jira_host, jira_project_key, jira_user_email, jira_api_token FROM jira_integration_config
        WHERE is_active AND jira_host IS NOT NULL AND jira_api_token IS NOT NULL ORDER BY id LIMIT 1`,
    ).catch(() => ({ rows: [] as any[] }));
    if (r.rows[0]) {
      cfg.jira = {
        host: String(r.rows[0].jira_host).replace(/\/+$/, ""),
        projectKey: r.rows[0].jira_project_key,
        email: r.rows[0].jira_user_email,
        apiToken: r.rows[0].jira_api_token,
        issueType,
      };
    }
  }
  return cfg;
}

export function isConfigured(cfg: ChannelConfig, channel: Channel): boolean {
  if (channel === "in_app") return true;
  return !!cfg[channel];
}
