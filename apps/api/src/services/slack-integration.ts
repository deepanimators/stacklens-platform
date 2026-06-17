/**
 * Slack Integration Service
 * Handles notification posting and context retrieval from Slack
 */

import axios, { AxiosInstance } from "axios";
import { db } from "../database/db.js";
import { slackIntegrationConfig } from "@shared/postgres-schema";
import { eq } from "drizzle-orm";

export interface SlackConfig {
    userId: number;
    webhookUrl?: string;
    botToken?: string;
    workspaceId?: string;
    defaultChannel?: string;
    isActive?: boolean;
}

export interface SlackPostMessage {
    channel: string;
    text: string;
    blocks?: any[];
}

export interface SlackHistoryMessage {
    type?: string;
    user?: string;
    text?: string;
    ts: string;
    thread_ts?: string;
    reply_count?: number;
    [key: string]: any;
}

export class SlackIntegrationService {
    private defaultWebhookUrl: string = "";
    private defaultBotToken: string = "";

    constructor() {
        this.defaultWebhookUrl = process.env.SLACK_WEBHOOK_URL || "";
        this.defaultBotToken = process.env.SLACK_BOT_TOKEN || "";
        
        if (this.defaultWebhookUrl || this.defaultBotToken) {
            console.log(`[SlackIntegrationService] Default configuration loaded`);
        }
    }

    private isMissingSchemaError(error: unknown): boolean {
        if (!error || typeof error !== "object") {
            return false;
        }

        const code = (error as any).code;
        return code === "42P01" || code === "42703";
    }

    async saveConfig(config: SlackConfig): Promise<void> {
        try {
            const existing = await this.getConfig(config.userId);
            if (existing) {
                const updateData: any = {
                    slackWorkspaceId: config.workspaceId,
                    defaultChannel: config.defaultChannel,
                    isActive: config.isActive ?? true,
                    updatedAt: new Date(),
                };

                if (config.webhookUrl) updateData.slackWebhookUrl = config.webhookUrl;
                if (config.botToken) updateData.slackBotToken = config.botToken;

                await db.update(slackIntegrationConfig)
                    .set(updateData)
                    .where(eq(slackIntegrationConfig.userId, config.userId));
            } else {
                await db.insert(slackIntegrationConfig).values({
                    userId: config.userId,
                    slackWebhookUrl: config.webhookUrl || "",
                    slackBotToken: config.botToken || "",
                    slackWorkspaceId: config.workspaceId,
                    defaultChannel: config.defaultChannel,
                    isActive: config.isActive ?? true,
                });
            }
        } catch (error) {
            if (this.isMissingSchemaError(error)) {
                throw new Error("Slack integration storage is unavailable until the database schema is updated.");
            }
            throw error;
        }
    }

    async getConfig(userId: number) {
        try {
            const [config] = await db.select().from(slackIntegrationConfig)
                .where(eq(slackIntegrationConfig.userId, userId)).limit(1);
            return config;
        } catch (error) {
            if (this.isMissingSchemaError(error)) {
                console.warn("[SlackIntegrationService] Missing integration schema, treating config as unavailable");
                return null;
            }
            throw error;
        }
    }

    async deleteConfig(userId: number): Promise<void> {
        await db
            .delete(slackIntegrationConfig)
            .where(eq(slackIntegrationConfig.userId, userId));
    }

    async fetchChannelHistory(channelId: string, limit = 100, userId?: number): Promise<SlackHistoryMessage[]> {
        if (!channelId) {
            throw new Error("Slack channel ID is required");
        }

        const botToken = await this.getBotToken(userId);
        if (!botToken) {
            throw new Error("Slack bot token is required to read channel history");
        }

        const response = await axios.get("https://slack.com/api/conversations.history", {
            headers: { Authorization: `Bearer ${botToken}` },
            params: {
                channel: channelId,
                limit: Math.min(Math.max(limit, 1), 200),
            },
        });

        if (!response.data?.ok) {
            throw new Error(response.data?.error || "Slack conversations.history failed");
        }

        return response.data.messages || [];
    }

    async postMessage(data: SlackPostMessage, userId?: number): Promise<boolean> {
        let webhookUrl: string | undefined;
        let botToken: string | undefined;
        let targetChannel = data.channel;

        if (userId) {
            const config = await this.getConfig(userId);
            if (config && config.isActive) {
                webhookUrl = config.slackWebhookUrl || undefined;
                botToken = config.slackBotToken || undefined;
                targetChannel = data.channel || config.defaultChannel || "";
            }
        } else {
            webhookUrl = this.defaultWebhookUrl || undefined;
            botToken = this.defaultBotToken || undefined;
        }

        try {
            if (webhookUrl) {
                // Incoming Webhook (simple)
                await axios.post(webhookUrl, {
                    text: data.text,
                    blocks: data.blocks
                });
                return true;
            } else if (botToken) {
                // Web API (chat.postMessage)
                await axios.post("https://slack.com/api/chat.postMessage", {
                    channel: targetChannel,
                    text: data.text,
                    blocks: data.blocks
                }, {
                    headers: {
                        "Authorization": `Bearer ${botToken}`,
                        "Content-Type": "application/json"
                    }
                });
                return true;
            }
            throw new Error("Slack not configured (no webhook or bot token)");
        } catch (error) {
            console.error("[SlackIntegrationService] Post failed:", error);
            return false;
        }
    }

    async notifyError(details: { 
        severity: string; 
        message: string; 
        errorType: string;
        link?: string;
    }, userId?: number): Promise<boolean> {
        const color = details.severity === 'critical' ? '#E11D48' : '#F59E0B';
        const blocks = [
            {
                type: "section",
                text: {
                    type: "mrkdwn",
                    text: `*${details.severity.toUpperCase()} Alert: ${details.errorType}*`
                }
            },
            {
                type: "section",
                text: {
                    type: "mrkdwn",
                    text: `> ${details.message}`
                }
            }
        ];

        if (details.link) {
            blocks.push({
                type: "actions",
                elements: [
                    {
                        type: "button",
                        text: {
                            type: "plain_text",
                            text: "View in StackLens"
                        },
                        url: details.link
                    }
                ] as any
            });
        }

        return this.postMessage({
            channel: "", // Fallback to default
            text: `StackLens Alert: ${details.errorType}`,
            blocks
        }, userId);
    }

    private async getBotToken(userId?: number): Promise<string | undefined> {
        if (userId) {
            const config = await this.getConfig(userId);
            if (config && config.isActive && config.slackBotToken) {
                return config.slackBotToken;
            }
        }

        return this.defaultBotToken || undefined;
    }

    /**
     * Get Slack status/configuration
     */
    async getStatus(userId?: number): Promise<{
        configured: boolean;
        webhookUrl?: string;
        botToken?: string;
        workspaceId?: string;
        defaultChannel?: string;
        message: string;
    }> {
        if (userId) {
            const config = await this.getConfig(userId);
            if (config && config.isActive) {
                return {
                    configured: true,
                    webhookUrl: config.slackWebhookUrl ? '••••••••' : undefined,
                    botToken: config.slackBotToken ? '••••••••' : undefined,
                    workspaceId: config.slackWorkspaceId || undefined,
                    defaultChannel: config.defaultChannel || undefined,
                    message: "User-specific Slack integration is configured and ready",
                };
            }
        }

        const isDefaultConfigured = !!(this.defaultWebhookUrl || this.defaultBotToken);
        return {
            configured: isDefaultConfigured,
            webhookUrl: this.defaultWebhookUrl ? '••••••••' : undefined,
            botToken: this.defaultBotToken ? '••••••••' : undefined,
            message: isDefaultConfigured
                ? "Default Slack integration is configured and ready"
                : "No Slack configuration found.",
        };
    }
}

export const slackService = new SlackIntegrationService();
