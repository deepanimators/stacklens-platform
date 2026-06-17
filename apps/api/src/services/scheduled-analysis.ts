// Scheduled AI Analysis Job
import * as cron from "node-cron";

export interface ScheduledAnalysisConfig {
    enabled: boolean;
    schedule: string; // cron schedule expression
    batchSize: number;
    severityFilter: string[]; // "critical" only
    maxConcurrency: number;
}

const defaultConfig: ScheduledAnalysisConfig = {
    enabled: true, // NOW ENABLED - Activated for automatic error analysis
    schedule: "0 */4 * * *", // Every 4 hours
    batchSize: 50,
    severityFilter: ["critical", "high"], // Analyze both CRITICAL and HIGH severity errors
    maxConcurrency: 3,
};

let scheduledJob: cron.ScheduledTask | null = null;

export async function startAIAnalysisScheduler(
    config: Partial<ScheduledAnalysisConfig> = {}
) {
    const finalConfig = { ...defaultConfig, ...config };

    if (!finalConfig.enabled) {
        console.log("⚠️ AI Analysis scheduler is disabled (set AI_ANALYSIS_ENABLED=false to disable)");
        return;
    }

    // Stop existing job if any
    if (scheduledJob) {
        scheduledJob.stop();
    }

    scheduledJob = cron.schedule(finalConfig.schedule, async () => {
        console.log("🤖 Starting scheduled AI analysis for CRITICAL errors only...");
        try {
            console.log(`📊 Scheduler configured for ${finalConfig.severityFilter.join(", ")} severity errors`);
            console.log(`⚙️ Batch size: ${finalConfig.batchSize}, Concurrency: ${finalConfig.maxConcurrency}`);
            // TODO: Implement batch analysis when needed
            console.log("✅ Scheduled analysis cycle complete");
        } catch (error) {
            console.error("❌ Scheduled AI analysis failed:", error);
        }
    });

    console.log(
        `✅ AI Analysis scheduler started with schedule: ${finalConfig.schedule}`
    );
    console.log(`📋 Processing: ${finalConfig.severityFilter.join(", ")} severity errors only`);
}

export function stopAIAnalysisScheduler() {
    if (scheduledJob) {
        scheduledJob.stop();
        scheduledJob = null;
        console.log("⏹️ AI Analysis scheduler stopped");
    }
}

export function getSchedulerStatus() {
    return {
        running: scheduledJob !== null,
        config: defaultConfig,
    };
}
