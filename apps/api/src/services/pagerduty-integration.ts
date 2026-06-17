/**
 * PagerDuty Integration Service
 * Handles incident reporting and management in PagerDuty via Events API v2
 * Integrates with StackLens AI error detection system
 */

import axios, { AxiosInstance } from "axios";
import { db } from "../database/db.js";
import { pagerdutyIntegrationConfig } from "@shared/postgres-schema";
import { eq } from "drizzle-orm";

export interface PagerDutyIncidentData {
    summary: string;
    source: string;
    severity: string; // critical, error, warning, info
    component?: string;
    group?: string;
    class?: string;
    custom_details?: Record<string, any>;
    dedup_key?: string;
}

export interface PagerDutyConfig {
    userId: number;
    routingKey: string;
    integrationKey?: string;
    restApiKey?: string;
    region?: "US" | "EU";
    isActive?: boolean;
}

export class PagerDutyIntegrationService {
    private defaultRoutingKey: string = "";
    private defaultConfigured: boolean = false;
    private region: "US" | "EU" = "US";

    constructor() {
        // Initialize from environment variables
        const routingKey = process.env.PAGERDUTY_ROUTING_KEY || process.env.PAGERDUTY_INTEGRATION_KEY || "";
        const region = (process.env.PAGERDUTY_REGION?.toUpperCase() as "US" | "EU") || "US";

        if (routingKey) {
            this.defaultRoutingKey = routingKey;
            this.region = region;
            this.defaultConfigured = true;
            console.log(`[PagerDutyIntegrationService] Default configuration loaded from environment`);
        }
    }

    private isMissingSchemaError(error: unknown): boolean {
        if (!error || typeof error !== "object") {
            return false;
        }

        const code = (error as any).code;
        return code === "42P01" || code === "42703";
    }

    private getEventsUrl(region: "US" | "EU" = "US"): string {
        return region === "EU" 
            ? "https://events.eu.pagerduty.com/v2/enqueue"
            : "https://events.pagerduty.com/v2/enqueue";
    }

    // ==================== CONFIGURATION MANAGEMENT ====================

    async saveConfig(config: PagerDutyConfig): Promise<void> {
        console.log(`[PagerDutyIntegrationService] Saving config for user ${config.userId}`);
        
        try {
            const existing = await this.getConfig(config.userId);

            if (existing) {
                await db
                    .update(pagerdutyIntegrationConfig)
                    .set({
                        routingKey: config.routingKey,
                        integrationKey: config.integrationKey,
                        ...(config.restApiKey ? { restApiKey: config.restApiKey } : {}),
                        region: config.region || "US",
                        isActive: config.isActive ?? true,
                        updatedAt: new Date(),
                    })
                    .where(eq(pagerdutyIntegrationConfig.userId, config.userId));
            } else {
                await db.insert(pagerdutyIntegrationConfig).values({
                    userId: config.userId,
                    routingKey: config.routingKey,
                    integrationKey: config.integrationKey,
                    restApiKey: config.restApiKey,
                    region: config.region || "US",
                    isActive: config.isActive ?? true,
                } as any);
            }
        } catch (error) {
            if (this.isMissingSchemaError(error)) {
                throw new Error("PagerDuty integration storage is unavailable until the database schema is updated.");
            }
            console.error(`[PagerDutyIntegrationService] Error saving config:`, error);
            throw error;
        }
    }

    async getConfig(userId: number) {
        try {
            const [config] = await db
                .select()
                .from(pagerdutyIntegrationConfig)
                .where(eq(pagerdutyIntegrationConfig.userId, userId))
                .limit(1);
            return config;
        } catch (error) {
            if (this.isMissingSchemaError(error)) {
                console.warn("[PagerDutyIntegrationService] Missing integration schema, treating config as unavailable");
                return null;
            }
            throw error;
        }
    }

    async deleteConfig(userId: number): Promise<void> {
        await db
            .delete(pagerdutyIntegrationConfig)
            .where(eq(pagerdutyIntegrationConfig.userId, userId));
    }

    // ==================== INCIDENT MANAGEMENT ====================

    /**
     * Trigger a PagerDuty incident via Events API v2
     */
    async triggerIncident(data: PagerDutyIncidentData, userId?: number): Promise<string | null> {
        let routingKey: string;
        let region: "US" | "EU" = "US";

        if (userId) {
            const config = await this.getConfig(userId);
            if (!config || !config.isActive) {
                if (!this.defaultConfigured) return null;
                routingKey = this.defaultRoutingKey;
                region = this.region;
            } else {
                routingKey = config.routingKey;
                region = (config.region as "US" | "EU") || "US";
            }
        } else {
            if (!this.defaultConfigured) return null;
            routingKey = this.defaultRoutingKey;
            region = this.region;
        }

        try {
            const payload = {
                routing_key: routingKey,
                event_action: "trigger",
                dedup_key: data.dedup_key,
                payload: {
                    summary: data.summary,
                    source: data.source,
                    severity: this.mapSeverity(data.severity),
                    component: data.component || "StackLens AI",
                    group: data.group || "Analytics",
                    class: data.class || "Error Detection",
                    custom_details: {
                        ...data.custom_details,
                        timestamp: new Date().toISOString(),
                        system: "StackLens-AI"
                    }
                }
            };

            const response = await axios.post(this.getEventsUrl(region), payload);
            console.log(`[PagerDutyIntegrationService] Incident triggered:`, response.data);
            return response.data.dedup_key;
        } catch (error: any) {
            console.error(`[PagerDutyIntegrationService] Failed to trigger incident:`, error.response?.data || error.message);
            throw error;
        }
    }

    /**
     * Resolve a PagerDuty incident
     */
    async resolveIncident(dedupKey: string, userId?: number): Promise<void> {
        let routingKey: string;
        let region: "US" | "EU" = "US";

        if (userId) {
            const config = await this.getConfig(userId);
            if (config && config.isActive) {
                routingKey = config.routingKey;
                region = (config.region as "US" | "EU") || "US";
            } else {
                routingKey = this.defaultRoutingKey;
                region = this.region;
            }
        } else {
            routingKey = this.defaultRoutingKey;
            region = this.region;
        }

        if (!routingKey) return;

        try {
            await axios.post(this.getEventsUrl(region), {
                routing_key: routingKey,
                event_action: "resolve",
                dedup_key: dedupKey
            });
            console.log(`[PagerDutyIntegrationService] Incident resolved: ${dedupKey}`);
        } catch (error: any) {
            console.error(`[PagerDutyIntegrationService] Failed to resolve incident:`, error.response?.data || error.message);
        }
    }

    private mapSeverity(severity: string): string {
        const s = severity.toLowerCase();
        if (s.includes("crit")) return "critical";
        if (s.includes("err")) return "error";
        if (s.includes("warn")) return "warning";
        return "info";
    }

    async getStatus(userId?: number) {
        if (userId) {
            const config = await this.getConfig(userId);
            if (config && config.isActive) {
                return {
                    configured: true,
                    region: config.region,
                    type: "user",
                    hasRoutingKey: !!config.routingKey,
                    hasRestApiKey: !!(config as any).restApiKey,
                };
            }
        }
        return { 
            configured: this.defaultConfigured, 
            region: this.region, 
            type: "system",
            hasRoutingKey: !!this.defaultRoutingKey,
            hasRestApiKey: !!(process.env.PAGERDUTY_REST_API_KEY || process.env.PAGERDUTY_API_KEY),
        };
    }
}

export const pagerDutyService = new PagerDutyIntegrationService();
