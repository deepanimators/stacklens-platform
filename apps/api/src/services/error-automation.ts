/**
 * Error Automation Service
 * Makes intelligent decisions about error handling based on severity and ML confidence
 * Orchestrates Jira ticket creation and database logging
 */

import { EventEmitter } from "events";
import { ParsedError } from "./log-parser";
import { jiraService } from "./jira-integration";
import { pagerDutyService } from "./pagerduty-integration";
import { aiService } from "./ai-service";
import { db } from "../database/db.js";
import { automationLogs, realtimeAiAnalysis } from "@shared/postgres-schema";

export interface AutomationDecision {
    shouldCreate: boolean;
    reason: string;
    severity: string;
    mlConfidence: number;
    threshold: number;
}

export interface AutomationStatistics {
    enabled: boolean;
    totalProcessed: number;
    ticketsCreated: number;
    ticketsUpdated: number;
    skipped: number;
    failed: number;
    lastAction?: string;
}

export interface AutomationLogRecord {
    errorId?: number;
    decision: "create" | "update" | "skip";
    reason: string;
    severity: string;
    mlConfidence: number;
    threshold: number;
    jiraTicketKey?: string;
    success: boolean;
}

export class ErrorAutomationService extends EventEmitter {
    private enabled: boolean = true;
    private statistics: AutomationStatistics = {
        enabled: true,
        totalProcessed: 0,
        ticketsCreated: 0,
        ticketsUpdated: 0,
        skipped: 0,
        failed: 0,
    };

    // Decision thresholds for ML confidence scores
    private thresholds = {
        CRITICAL: 0.0, // Always create for CRITICAL errors
        HIGH: 0.75, // Create if 75% confidence or higher
        MEDIUM: 0.9, // Create if 90% confidence or higher
        LOW: 1.0, // Skip for LOW severity (threshold unattainable)
    };

    constructor() {
        super();
    }

    /**
     * Make decision on whether to create a Jira ticket
     */
    makeDecision(error: ParsedError, mlConfidence: number = 0.85): AutomationDecision {
        const severity = this.normalizeSeverity(error.severity);
        const threshold = this.thresholds[severity as keyof typeof this.thresholds] || 0.85;

        const shouldCreate = mlConfidence >= threshold;

        return {
            shouldCreate,
            reason: this.generateReason(severity, mlConfidence, threshold),
            severity,
            mlConfidence,
            threshold,
        };
    }

    /**
     * Execute full automation workflow
     */
    async executeAutomation(
        error: ParsedError,
        mlConfidence: number = 0.85,
        storeNumber?: string,
        kioskNumber?: string,
        userId?: number
    ): Promise<{ success: boolean; ticketKey?: string; action: string; message: string }> {
        if (!this.enabled) {
            const action: AutomationLogRecord = {
                decision: "skip",
                reason: "Automation service disabled",
                severity: error.severity,
                mlConfidence,
                threshold: 0,
                success: true,
            };
            this.statistics.skipped++;
            this.emit("automation-skipped", action);
            return { success: true, action: "SKIPPED", message: "Automation disabled" };
        }

        try {
            // Make decision
            const decision = this.makeDecision(error, mlConfidence);
            this.statistics.totalProcessed++;

            if (!decision.shouldCreate) {
                const action: AutomationLogRecord = {
                    decision: "skip",
                    reason: decision.reason,
                    severity: error.severity,
                    mlConfidence,
                    threshold: decision.threshold,
                    success: true,
                };
                this.statistics.skipped++;
                await this.logToDatabase(action); // Log to database
                console.log(
                    `[ErrorAutomationService] Error automation skipped: ${decision.reason}`
                );
                return {
                    success: true,
                    action: "SKIPPED",
                    message: decision.reason,
                };
            }

            // Check for existing ticket
            const existing = await jiraService.findExistingTicket(error.errorType, storeNumber, userId);

            if (existing) {
                // Update existing ticket
                try {
                    await jiraService.updateTicket(existing.ticketKey, {
                        errorType: error.errorType,
                        severity: error.severity,
                        message: error.message,
                        storeNumber,
                        kioskNumber,
                        mlConfidence,
                        errorDetails: { lineNumber: error.lineNumber, timestamp: error.timestamp },
                    }, userId);

                    const action: AutomationLogRecord = {
                        decision: "update",
                        reason: `Updated existing ticket for duplicate error`,
                        severity: error.severity,
                        mlConfidence,
                        threshold: decision.threshold,
                        jiraTicketKey: existing.ticketKey,
                        success: true,
                    };
                    this.statistics.ticketsUpdated++;
                    console.log(
                        `[ErrorAutomationService] Updated existing ticket: ${existing.ticketKey}`
                    );
                    this.emit("ticket-updated", action);

                    return {
                        success: true,
                        ticketKey: existing.ticketKey,
                        action: "UPDATED",
                        message: `Updated existing ticket ${existing.ticketKey}`,
                    };
                } catch (updateError) {
                    console.error("[ErrorAutomationService] Failed to update ticket:", updateError);
                    // Continue to create new ticket if update fails
                }
            }

            // Create new ticket
            try {
                // 🔥 ADDED: Background AI Analysis if not provided
                let backgroundAiAnalysis = decision.shouldCreate ? (error as any).errorDetails?.aiAnalysis : undefined;

                if (!backgroundAiAnalysis && decision.shouldCreate && (decision.severity === 'CRITICAL' || decision.severity === 'HIGH')) {
                    try {
                        console.log(`🤖 [ErrorAutomation] Generating background AI analysis for ${error.errorType}...`);
                        const startTime = Date.now();
                        const suggestion = await aiService.generateSuggestion(error.message, error.errorType, error.severity);
                        const responseTimeMs = Date.now() - startTime;

                        backgroundAiAnalysis = {
                            rootCause: suggestion.rootCause,
                            resolutionSteps: suggestion.resolutionSteps,
                            preventionMeasures: suggestion.preventionMeasures,
                            confidence: suggestion.confidence,
                            responseTimeMs
                        };

                        // Store in persistent table so frontend can see it
                        await db.insert(realtimeAiAnalysis).values({
                            alertIds: error.id?.toString() || "0",
                            analysis: backgroundAiAnalysis,
                            aiProvider: "Gemini", // Default for background
                            responseTimeMs,
                            isFallback: false,
                            createdAt: new Date()
                        } as any);

                        console.log(`✅ [ErrorAutomation] Background AI analysis complete`);
                    } catch (aiError) {
                        console.error("⚠️ [ErrorAutomation] Background AI analysis failed:", aiError);
                    }
                }

                const ticketResponse = await jiraService.createTicket({
                    errorType: error.errorType,
                    severity: error.severity,
                    message: error.message,
                    storeNumber,
                    kioskNumber,
                    mlConfidence,
                    errorDetails: { lineNumber: error.lineNumber, timestamp: error.timestamp },
                    // Use background AI analysis if we just generated it
                    aiAnalysis: backgroundAiAnalysis || undefined,
                }, userId);

                const action: AutomationLogRecord = {
                    decision: "create",
                    reason: `Created ticket due to ${decision.severity} error with ${(mlConfidence * 100).toFixed(0)}% confidence`,
                    severity: error.severity,
                    mlConfidence,
                    threshold: decision.threshold,
                    jiraTicketKey: ticketResponse.key,
                    success: true,
                };
                this.statistics.ticketsCreated++;
                console.log(`[ErrorAutomationService] Created ticket: ${ticketResponse.key}`);
                this.emit("ticket-created", action);

                return {
                    success: true,
                    ticketKey: ticketResponse.key,
                    action: "CREATED",
                    message: `Created Jira ticket ${ticketResponse.key}`,
                };
            } catch (createError) {
                const action: AutomationLogRecord = {
                    decision: "create",
                    reason: `Failed to create ticket: ${createError instanceof Error ? createError.message : "Unknown error"}`,
                    severity: error.severity,
                    mlConfidence,
                    threshold: decision.threshold,
                    success: false,
                };
                this.statistics.failed++;
                console.error("[ErrorAutomationService] Failed to create ticket:", createError);
                this.emit("automation-failed", action);

                return {
                    success: false,
                    action: "FAILED",
                    message: `Failed to create Jira ticket: ${createError instanceof Error ? createError.message : "Unknown error"}`,
                };
            }
        } catch (error) {
            console.error("[ErrorAutomationService] Automation workflow error:", error);
            this.statistics.failed++;
            return {
                success: false,
                action: "FAILED",
                message: `Automation service error: ${error instanceof Error ? error.message : "Unknown error"}`,
            };
        }
    }

    async resolvePagerDutyIncident(dedupKey: string, userId?: number): Promise<boolean> {
        if (!dedupKey) return false;

        try {
            await pagerDutyService.resolveIncident(dedupKey, userId);
            this.emit("pagerduty-resolved", { dedupKey, success: true });
            return true;
        } catch (error) {
            console.error("[ErrorAutomationService] Failed to resolve PagerDuty incident:", error);
            this.emit("pagerduty-resolve-failed", { dedupKey, success: false, error });
            return false;
        }
    }

    /**
     * Log automation decision to database
     */
    private async logToDatabase(log: AutomationLogRecord): Promise<void> {
        try {
            await db.insert(automationLogs).values({
                errorId: log.errorId,
                decision: log.decision,
                reason: log.reason,
                severity: log.severity,
                mlConfidence: log.mlConfidence,
                threshold: log.threshold,
                jiraTicketKey: log.jiraTicketKey,
                success: log.success,
                executedAt: new Date(),
            });
        } catch (error) {
            console.error("[ErrorAutomationService] Failed to log to database:", error);
            // Don't throw - logging failure shouldn't break automation
        }
    }

    /**
     * Enable/disable automation
     */
    setEnabled(enabled: boolean): void {
        this.enabled = enabled;
        this.statistics.enabled = enabled;
        console.log(
            `[ErrorAutomationService] Automation ${enabled ? "enabled" : "disabled"}`
        );
    }

    /**
     * Get automation statistics
     */
    getStatistics(): AutomationStatistics {
        return { ...this.statistics };
    }

    /**
     * Reset statistics
     */
    resetStatistics(): void {
        this.statistics = {
            enabled: this.enabled,
            totalProcessed: 0,
            ticketsCreated: 0,
            ticketsUpdated: 0,
            skipped: 0,
            failed: 0,
        };
    }

    /**
     * Normalize severity to standard levels
     */
    private normalizeSeverity(severity: string): string {
        if (!severity) return "LOW";
        const normalizedSeverity = severity.toUpperCase();

        if (["CRITICAL", "FATAL", "EMERGENCY"].includes(normalizedSeverity)) {
            return "CRITICAL";
        }
        if (["ERROR", "SEVERE", "HIGH"].includes(normalizedSeverity)) {
            return "HIGH";
        }
        if (["WARNING", "WARN", "MEDIUM"].includes(normalizedSeverity)) {
            return "MEDIUM";
        }

        return "LOW";
    }

    /**
     * Generate human-readable reason for decision
     */
    private generateReason(severity: string, mlConfidence: number, threshold: number): string {
        if (severity === "CRITICAL") {
            return "CRITICAL severity always creates ticket";
        }

        if (mlConfidence >= threshold) {
            return `${severity} severity with ${(mlConfidence * 100).toFixed(1)}% confidence (threshold: ${(threshold * 100).toFixed(0)}%)`;
        }

        return `${severity} severity with ${(mlConfidence * 100).toFixed(1)}% confidence below threshold of ${(threshold * 100).toFixed(0)}%`;
    }

    /**
     * Create a comprehensive ticket for an entire file analysis
     * Combines all errors from a file into a single ticket with summary
     */
    async createFileTicket(
        fileName: string,
        totalErrors: number,
        errorsBySeverity: { critical: number; high: number; medium: number; low: number },
        errorSummary: string[],
        storeNumber?: string,
        kioskNumber?: string,
        avgMLConfidence: number = 0.85,
        userId?: number
    ): Promise<{ success: boolean; ticketKey?: string; message: string }> {
        if (!this.enabled) {
            return {
                success: true,
                message: "Automation disabled - ticket not created",
            };
        }

        try {
            // Only create ticket if there are errors and high confidence
            if (totalErrors === 0) {
                return {
                    success: true,
                    message: "No errors detected - ticket not needed",
                };
            }

            // Determine severity based on error distribution
            let fileSeverity = "LOW";
            if (errorsBySeverity.critical > 0) {
                fileSeverity = "CRITICAL";
            } else if (errorsBySeverity.high > 0) {
                fileSeverity = "HIGH";
            } else if (errorsBySeverity.medium > 0) {
                fileSeverity = "MEDIUM";
            }

            // Build comprehensive description
            const description = `
## File Analysis Report

**File:** ${fileName}
**Total Errors Found:** ${totalErrors}

### Error Breakdown
- **Critical:** ${errorsBySeverity.critical}
- **High:** ${errorsBySeverity.high}
- **Medium:** ${errorsBySeverity.medium}
- **Low:** ${errorsBySeverity.low}

### Location
- **Store:** ${storeNumber || "N/A"}
- **Kiosk:** ${kioskNumber || "N/A"}

### Top Errors
${errorSummary.slice(0, 10).map((err, i) => `${i + 1}. ${err}`).join("\n")}

### Analysis Confidence
${(avgMLConfidence * 100).toFixed(1)}%

### Recommended Actions
1. Review the uploaded file analysis results
2. Prioritize critical errors for immediate resolution
3. Track resolution progress in this ticket
4. Update ticket when errors are fixed in subsequent uploads
`.trim();

            // Create ticket in Jira
            const ticketResponse = await jiraService.createTicket({
                title: `[FILE] ${fileName} - ${totalErrors} Errors Detected`,
                description,
                errorType: "FileAnalysisReport",
                severity: fileSeverity,
                message: `Comprehensive analysis of ${fileName} with ${totalErrors} total errors`,
                storeNumber,
                kioskNumber,
                mlConfidence: avgMLConfidence,
                errorDetails: {
                    totalErrors,
                    errorsBySeverity,
                    fileName,
                },
            }, userId);

            console.log(`[FileAutomation] Created file ticket: ${ticketResponse.key} for ${fileName}`);

            this.statistics.ticketsCreated++;
            return {
                success: true,
                ticketKey: ticketResponse.key,
                message: `Created comprehensive ticket ${ticketResponse.key} for ${fileName}`,
            };
        } catch (error) {
            console.error("[FileAutomation] Failed to create file ticket:", error);
            this.statistics.failed++;
            return {
                success: false,
                message: `Failed to create Jira ticket: ${error instanceof Error ? error.message : "Unknown error"}`,
            };
        }
    }
}

// Export singleton
export const errorAutomation = new ErrorAutomationService();
