/**
 * Confluence Integration Service
 * Handles runbook search and retrieval from Confluence Cloud
 */

import axios, { AxiosInstance } from "axios";
import { db } from "../database/db.js";
import { confluenceIntegrationConfig } from "@shared/postgres-schema";
import { eq } from "drizzle-orm";

export interface ConfluenceConfig {
    userId: number;
    host: string;
    spaceKey: string;
    userEmail: string;
    apiToken: string;
    isActive?: boolean;
}

export interface ConfluenceSearchResult {
    id: string;
    title: string;
    url: string;
    excerpt?: string;
    content?: string;
}

export class ConfluenceIntegrationService {
    private defaultClient?: AxiosInstance;
    private defaultConfigured: boolean = false;
    private defaultHost: string = "";

    constructor() {
        const host = process.env.CONFLUENCE_HOST || "";
        const userEmail = process.env.CONFLUENCE_USER_EMAIL || "";
        const apiToken = process.env.CONFLUENCE_API_TOKEN || "";

        if (host && userEmail && apiToken) {
            this.defaultHost = host;
            this.defaultConfigured = true;
            this.defaultClient = axios.create({
                baseURL: `${host}/wiki/rest/api`,
                auth: {
                    username: userEmail,
                    password: apiToken,
                },
                headers: {
                    "Content-Type": "application/json",
                    Accept: "application/json",
                },
            });
            console.log(`[ConfluenceIntegrationService] Default configuration loaded`);
        }
    }

    private isMissingSchemaError(error: unknown): boolean {
        if (!error || typeof error !== "object") {
            return false;
        }

        const code = (error as any).code;
        return code === "42P01" || code === "42703";
    }

    async saveConfig(config: ConfluenceConfig): Promise<void> {
        try {
            const existing = await this.getConfig(config.userId);
            if (existing) {
                const updateData: any = {
                    confluenceHost: config.host,
                    confluenceSpaceKey: config.spaceKey,
                    confluenceUserEmail: config.userEmail,
                    isActive: config.isActive ?? true,
                    updatedAt: new Date(),
                };

                if (config.apiToken) {
                    updateData.confluenceApiToken = config.apiToken;
                }

                await db.update(confluenceIntegrationConfig)
                    .set(updateData)
                    .where(eq(confluenceIntegrationConfig.userId, config.userId));
            } else {
                await db.insert(confluenceIntegrationConfig).values({
                    userId: config.userId,
                    confluenceHost: config.host,
                    confluenceSpaceKey: config.spaceKey,
                    confluenceUserEmail: config.userEmail,
                    confluenceApiToken: config.apiToken || "",
                    isActive: config.isActive ?? true,
                });
            }
        } catch (error) {
            if (this.isMissingSchemaError(error)) {
                throw new Error("Confluence integration storage is unavailable until the database schema is updated.");
            }
            throw error;
        }
    }

    async getConfig(userId: number) {
        try {
            const [config] = await db.select().from(confluenceIntegrationConfig)
                .where(eq(confluenceIntegrationConfig.userId, userId)).limit(1);
            return config;
        } catch (error) {
            if (this.isMissingSchemaError(error)) {
                console.warn("[ConfluenceIntegrationService] Missing integration schema, treating config as unavailable");
                return null;
            }
            throw error;
        }
    }

    async deleteConfig(userId: number): Promise<void> {
        await db
            .delete(confluenceIntegrationConfig)
            .where(eq(confluenceIntegrationConfig.userId, userId));
    }

    private async getClientForUser(userId: number): Promise<{ client: AxiosInstance; spaceKey: string; host: string } | null> {
        const config = await this.getConfig(userId);
        if (!config || !config.isActive) return null;

        const client = axios.create({
            baseURL: `${config.confluenceHost}/wiki/rest/api`,
            auth: {
                username: config.confluenceUserEmail,
                password: config.confluenceApiToken,
            },
            headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
            },
        });

        return { client, spaceKey: config.confluenceSpaceKey, host: config.confluenceHost };
    }

    async searchRunbooks(query: string, userId?: number): Promise<ConfluenceSearchResult[]> {
        let client: AxiosInstance;
        let spaceKey: string;
        let host: string;

        if (userId) {
            const userClient = await this.getClientForUser(userId);
            if (!userClient) throw new Error("Confluence not configured");
            client = userClient.client;
            spaceKey = userClient.spaceKey;
            host = userClient.host;
        } else {
            if (!this.defaultClient) throw new Error("Confluence not configured");
            client = this.defaultClient;
            spaceKey = process.env.CONFLUENCE_SPACE_KEY || "";
            host = this.defaultHost;
        }

        try {
            // CQL: search by text and space
            const cql = `text ~ "${query}" ${spaceKey ? `AND space = "${spaceKey}"` : ""}`;
            const response = await client.get("/content/search", { params: { cql, limit: 5 } });

            return response.data.results.map((item: any) => ({
                id: item.id,
                title: item.title,
                url: `${host}/wiki${item._links.webui}`,
                excerpt: item.excerpt || ""
            }));
        } catch (error: any) {
            if (error.response?.status === 403) {
                console.warn("[ConfluenceIntegrationService] Search failed: Unauthorized (403). Check your CONFLUENCE_API_TOKEN.");
            } else {
                console.error("[ConfluenceIntegrationService] Search failed:", error.message || error);
            }
            return [];
        }
    }

    async getPageContent(pageId: string, userId?: number): Promise<string> {
        let client: AxiosInstance;
        if (userId) {
            const userClient = await this.getClientForUser(userId);
            if (!userClient) throw new Error("Confluence not configured");
            client = userClient.client;
        } else {
            if (!this.defaultClient) throw new Error("Confluence not configured");
            client = this.defaultClient;
        }

        try {
            const response = await client.get(`/content/${pageId}`, { params: { expand: "body.storage" } });
            return response.data.body?.storage?.value || "";
        } catch (error: any) {
            if (error.response?.status === 403) {
                console.warn("[ConfluenceIntegrationService] Get page failed: Unauthorized (403). Check your CONFLUENCE_API_TOKEN.");
            } else {
                console.error("[ConfluenceIntegrationService] Get page failed:", error.message || error);
            }
            return "";
        }
    }

    /**
     * Get Confluence status/configuration
     */
    async getStatus(userId?: number): Promise<{
        configured: boolean;
        host?: string;
        spaceKey?: string;
        userEmail?: string;
        message: string;
    }> {
        if (userId) {
            const userConfig = await this.getConfig(userId);
            if (userConfig && userConfig.isActive) {
                return {
                    configured: true,
                    host: userConfig.confluenceHost,
                    spaceKey: userConfig.confluenceSpaceKey,
                    userEmail: userConfig.confluenceUserEmail,
                    message: "User-specific Confluence integration is configured and ready",
                };
            }
        }

        return {
            configured: this.defaultConfigured,
            host: this.defaultConfigured ? this.defaultHost : undefined,
            spaceKey: this.defaultConfigured ? (process.env.CONFLUENCE_SPACE_KEY || "") : undefined,
            userEmail: this.defaultConfigured ? (process.env.CONFLUENCE_USER_EMAIL || "") : undefined,
            message: this.defaultConfigured
                ? "Default Confluence integration is configured and ready"
                : "No Confluence configuration found.",
        };
    }
}

export const confluenceService = new ConfluenceIntegrationService();
