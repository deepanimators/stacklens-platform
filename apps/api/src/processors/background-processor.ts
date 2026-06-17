import { storage } from "../database/database-storage.js";
import { LogParser } from "../services/log-parser.js";
import { MLService } from "../services/ml-service.js";
import { modelTrainer } from "../services/model-trainer.js";
import { aiService } from "../services/ai-service.js";
import { errorAutomation } from "../services/error-automation.js";
import path from "path";
import fs from "fs";

interface AnalysisJob {
  id: string;
  fileId: number;
  userId: number;
  status: "pending" | "processing" | "completed" | "failed";
  progress: number;
  currentStep: string;
  startTime: Date;
}

class BackgroundJobProcessor {
  private jobs: Map<string, AnalysisJob> = new Map();
  private mlService = new MLService();

  constructor() {
    // Clean up stuck jobs on startup
    this.cleanupStuckJobsOnStartup();
  }

  private async cleanupStuckJobsOnStartup() {
    try {
      await storage.cleanupStuckAnalysisJobs();
    } catch (error) {
      console.error("Error during startup job cleanup:", error);
    }
  }

  async startFileAnalysis(fileId: number, userId: number): Promise<string> {
    // Check if analysis is already completed in database
    const existingAnalysis = await storage.getAnalysisHistoryByFileId(fileId);
    if (existingAnalysis && existingAnalysis.status === "completed") {
      const existingErrors = await storage.getErrorLogsByFile(fileId);
      if (existingErrors.length > 0) {
        console.log(`Analysis already completed for file ${fileId}`);
        return `analysis_${fileId}_completed`;
      }

      console.warn(
        `Analysis ${existingAnalysis.id} for file ${fileId} is marked completed but has no persisted error logs. Re-running analysis.`
      );
    }

    // Check if there's already an active job for this file
    const existingJob = Array.from(this.jobs.values()).find(
      (job) =>
        job.fileId === fileId &&
        (job.status === "pending" || job.status === "processing")
    );

    if (existingJob) {
      console.log(
        `Analysis job already exists for file ${fileId}: ${existingJob.id}`
      );
      return existingJob.id;
    }

    const jobId = `analysis_${fileId}_${Date.now()}`;

    const job: AnalysisJob = {
      id: jobId,
      fileId,
      userId,
      status: "pending",
      progress: 0,
      currentStep: "Initializing analysis",
      startTime: new Date(),
    };

    this.jobs.set(jobId, job);

    // Start the analysis in the background (with error handling)
    setTimeout(() => {
      this.processAnalysisJob(job).catch((error) => {
        console.error(`Unhandled error in analysis job ${jobId}:`, error);
        // Error is already logged and handled in the processAnalysisJob catch block
        // This catch is just to prevent unhandled promise rejection from crashing the server
      });
    }, 100);

    return jobId;
  }

  async getJobStatus(jobId: string): Promise<AnalysisJob | null> {
    return this.jobs.get(jobId) || null;
  }

  private async updateJobStatus(
    jobId: string,
    status: AnalysisJob["status"],
    progress: number,
    currentStep: string
  ) {
    const job = this.jobs.get(jobId);
    if (job) {
      job.status = status;
      job.progress = progress;
      job.currentStep = currentStep;

      // Update database with progress
      try {
        const analysisHistory = await storage.getAnalysisHistoryByFileId(
          job.fileId
        );
        if (analysisHistory) {
          // Use any cast to bypass lint issues with Partial<InsertAnalysisHistory>
          // as the schema might have been updated but the types in @shared/schema might be stale
          await storage.updateAnalysisHistory(analysisHistory.id, {
            progress,
            currentStep,
            status,
          } as any);
        }
      } catch (error) {
        console.error("Failed to update analysis history:", error);
      }
    }
  }

  private async processAnalysisJob(job: AnalysisJob): Promise<void> {
    try {
      await this.updateJobStatus(job.id, "processing", 5, "Loading file data");

      // 🔔 Notify: analysis started
      try {
        const logFileForNotif = await storage.getLogFile(job.fileId);
        await storage.createNotification({
          userId: job.userId,
          type: "info",
          title: "Analysis In Progress",
          message: `Analyzing ${logFileForNotif?.originalName || "file"}…`,
          isRead: false,
          createdAt: new Date(),
        } as any);
      } catch (notifErr) {
        console.warn("[Notifications] Failed to create start notification:", notifErr);
      }

      // Get file info
      const logFile = await storage.getLogFile(job.fileId);
      if (!logFile) {
        throw new Error("File not found");
      }

      // Update log file status to processing
      await storage.updateLogFile(job.fileId, { status: "processing" } as any);

      await this.updateJobStatus(
        job.id,
        "processing",
        10,
        "Reading file content"
      );

      // Read file content with size validation and streaming for large files
      const UPLOAD_DIR = process.env.NODE_ENV === 'test' ? 'test-uploads/' : 'uploads/';

      // Try to use stored filePath first, fallback to constructing from filename
      let filePath = logFile.filePath || path.join(UPLOAD_DIR, logFile.filename);

      if (!fs.existsSync(filePath)) {
        // If constructed path doesn't exist, log error with helpful diagnostics
        const diagnostics = {
          attemptedPath: filePath,
          storedFilePath: logFile.filePath,
          filename: logFile.filename,
          uploadDir: UPLOAD_DIR,
          fallbackPath: path.join(UPLOAD_DIR, logFile.filename),
          directoryContents: fs.existsSync(UPLOAD_DIR) ? fs.readdirSync(UPLOAD_DIR).slice(0, 5) : 'directory not found'
        };
        throw new Error(`File not found on disk. Attempted path: ${filePath}. Original filename: ${logFile.originalName}. Diagnostics: ${JSON.stringify(diagnostics)}`);
      }

      // File size validation (limit to 50MB for performance)
      const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB
      const fileStats = fs.statSync(filePath);

      if (fileStats.size > MAX_FILE_SIZE) {
        console.log(`⚠️ Large file detected: ${(fileStats.size / 1024 / 1024).toFixed(2)}MB`);
        await this.updateJobStatus(
          job.id,
          "processing",
          15,
          `Processing large file (${(fileStats.size / 1024 / 1024).toFixed(2)}MB)`
        );
      }

      // Use streaming for large files, direct read for smaller ones
      console.log(`📖 Reading file: ${filePath}`);
      let fileContent: string;
      if (fileStats.size > 10 * 1024 * 1024) { // 10MB threshold for streaming
        console.log(`📂 Using streaming for large file: ${logFile.originalName}`);
        fileContent = await this.readFileWithStreaming(filePath);
      } else {
        console.log(`📂 Using direct read for file: ${logFile.originalName}`);
        fileContent = fs.readFileSync(filePath, "utf8");
      }
      console.log(`📄 Successfully read ${fileContent.length} characters from ${logFile.originalName}`);

      await this.updateJobStatus(
        job.id,
        "processing",
        20,
        "Loading error patterns"
      );

      // Get error patterns
      const errorPatterns = await storage.getActiveErrorPatterns();
      const parser = new LogParser(errorPatterns);

      await this.updateJobStatus(job.id, "processing", 30, "Parsing log file");

      // Parse the log file
      console.log(`🔍 Parsing log file: ${logFile.originalName} (${logFile.id})`);
      const parsedErrors = parser.parseLogFile(
        fileContent,
        logFile.originalName
      );
      console.log(`✅ Parsed ${parsedErrors.length} potential errors from ${logFile.originalName}`);

      if (parsedErrors.length === 0) {
        console.warn(`⚠️ No errors detected in ${logFile.originalName}. Preview of first 500 chars: ${fileContent.substring(0, 500)}`);
      }

      console.log(`📊 File: ${logFile.originalName}`);
      console.log(`📊 Total file lines: ${fileContent.split('\n').length}`);
      console.log(`📊 Error patterns loaded: ${errorPatterns.length}`);
      console.log(`📊 Parsed errors found: ${parsedErrors.length}`);
      if (parsedErrors.length > 0) {
        console.log(`📊 First error: ${parsedErrors[0].message}`);
      }

      await this.updateJobStatus(
        job.id,
        "processing",
        50,
        "Storing error logs"
      );

      // Store parsed errors in batches for significantly better performance
      const errorLogs = [];
      const batchSize = 100;
      for (let i = 0; i < parsedErrors.length; i += batchSize) {
        const batch = parsedErrors.slice(i, i + batchSize);

        const logsToInsert = batch.map(error => ({
          fileId: job.fileId,
          storeNumber: logFile.storeNumber || null,
          kioskNumber: logFile.kioskNumber || null,
          lineNumber: error.lineNumber,
          timestamp: error.timestamp,
          severity: error.severity,
          errorType: error.errorType,
          message: error.message,
          fullText: error.fullText,
          pattern: error.pattern,
          resolved: false,
        }));

        try {
          const insertedLogs = await storage.createErrorLogsBatch(logsToInsert);
          errorLogs.push(...insertedLogs);
        } catch (batchError) {
          console.error(`Error inserting batch ${i / batchSize}:`, batchError);
          // Fallback to individual inserts if batch fails
          for (const log of logsToInsert) {
            try {
              const inserted = await storage.createErrorLog(log);
              errorLogs.push(inserted);
            } catch (singleError) {
              console.error("Single error insert failed:", singleError);
            }
          }
        }

        // Update progress during batch processing
        const batchProgress = 50 + Math.floor((i / parsedErrors.length) * 30);
        await this.updateJobStatus(
          job.id,
          "processing",
          batchProgress,
          `Storing error logs (${Math.min(i + batchSize, parsedErrors.length)}/${parsedErrors.length})`
        );
      }

      await this.updateJobStatus(
        job.id,
        "processing",
        70,
        "Finalizing analysis results"
      );

      // Update log file status and error counts
      console.log(`[Background] Processing complete for file ${job.fileId}. errorLogs.length: ${errorLogs.length}`);

      if (parsedErrors.length > 0 && errorLogs.length === 0) {
        throw new Error(
          `Parsed ${parsedErrors.length} errors but failed to persist any error logs for file ${job.fileId}.`
        );
      }

      if (errorLogs.length > 0 && errorLogs.length < parsedErrors.length) {
        console.warn(
          `[Background] Persisted ${errorLogs.length}/${parsedErrors.length} parsed errors for file ${job.fileId}.`
        );
      }

      // FALLBACK: If errorLogs is empty but we parsed errors, the database insert returned nothing
      // We should use the counts from parsedErrors to ensure the UI shows the correct results
      const sourceOfCounts = errorLogs.length > 0 ? errorLogs : parsedErrors;

      const counts = {
        total: sourceOfCounts.length,
        critical: sourceOfCounts.filter((e) => (e.severity || "").toLowerCase() === "critical").length,
        high: sourceOfCounts.filter((e) => (e.severity || "").toLowerCase() === "high").length,
        medium: sourceOfCounts.filter((e) => (e.severity || "").toLowerCase() === "medium").length,
        low: sourceOfCounts.filter((e) => (e.severity || "").toLowerCase() === "low").length,
      };

      console.log(`[Background] Final counts for file ${job.fileId}:`, counts);

      await storage.updateLogFile(job.fileId, {
        status: "completed",
        totalErrors: counts.total,
        criticalErrors: counts.critical,
        highErrors: counts.high,
        mediumErrors: counts.medium,
        lowErrors: counts.low,
      } as any);

      // Calculate processing time
      const processingTime = (Date.now() - job.startTime.getTime()) / 1000;

      // Create/update analysis history IMMEDIATELY
      try {
        const existingAnalysis = await storage.getAnalysisHistoryByFileId(job.fileId);
        const analysisData = {
          fileId: job.fileId,
          userId: job.userId,
          filename: logFile.originalName,
          fileType: logFile.fileType,
          fileSize: logFile.fileSize,
          uploadTimestamp: logFile.uploadTimestamp || new Date(),
          analysisTimestamp: new Date(),
          status: "completed",
          progress: 100,
          currentStep: "Analysis completed successfully",
          totalErrors: counts.total,
          criticalErrors: counts.critical,
          highErrors: counts.high,
          mediumErrors: counts.medium,
          lowErrors: counts.low,
          processingTime,
          modelAccuracy: this.mlService.getModelStatus().accuracy,
        };

        if (existingAnalysis) {
          await storage.updateAnalysisHistory(existingAnalysis.id, analysisData);
        } else {
          await storage.createAnalysisHistory(analysisData);
        }
      } catch (dbError) {
        console.error(`❌ [BackgroundProcessor] Failed to update analysis history:`, dbError);
      }

      await this.updateJobStatus(
        job.id,
        "completed",
        100,
        "Analysis completed successfully"
      );

      // 🔔 Notify: analysis complete
      try {
        const critCount = counts.critical;
        const totalCount = counts.total;
        const severityNote = critCount > 0 ? ` (${critCount} critical)` : "";
        await storage.createNotification({
          userId: job.userId,
          type: "success",
          title: "Analysis Complete",
          message: `${logFile.originalName} — ${totalCount} error${totalCount !== 1 ? "s" : ""} found${severityNote}`,
          isRead: false,
          createdAt: new Date(),
          metadata: JSON.stringify({ fileId: job.fileId, totalErrors: totalCount, criticalErrors: critCount }),
        } as any);
      } catch (notifErr) {
        console.warn("[Notifications] Failed to create completion notification:", notifErr);
      }

      // --- Background Tasks (Non-blocking) ---

      // Start heavy tasks in background
      (async () => {
        try {
          // 1. ML Training
          console.log(`[Background] Starting ML training with ${errorLogs.length} logs`);
          const errorLogsWithConfidence = errorLogs.map((error) => ({
            ...error,
            mlConfidence: 0,
            createdAt: error.createdAt || new Date(),
          }));
          await this.mlService.trainModel(errorLogsWithConfidence);
          console.log(`[Background] ML training completed`);

          // 2. Jira Ticket Creation
          if (errorLogs.length > 0) {
            console.log(`[Background] Creating Jira ticket for ${logFile.originalName}`);
            const uniqueErrors = Array.from(
              new Map(errorLogs.map((e) => [e.message, e])).values()
            ).slice(0, 10);

            const errorSummary = uniqueErrors.map(
              (e) => `${e.errorType} (${e.severity}): ${e.message}`
            );

            await errorAutomation.createFileTicket(
              logFile.originalName,
              errorLogs.length,
              {
                critical: counts.critical,
                high: counts.high,
                medium: counts.medium,
                low: counts.low,
              },
              errorSummary,
              logFile.storeNumber || undefined,
              logFile.kioskNumber || undefined,
              0.85,
              job.userId
            );
            console.log(`[Background] Jira ticket background processing completed`);
          }

          // 3. Trigger automatic model retraining if enough new data
          if (errorLogs.length >= 5) { // Reduced threshold for better responsiveness during testing/initial phase
            console.log(`[Background] Triggering automatic model retraining (${errorLogs.length} errors)...`);
            await modelTrainer.trainFromDatabase("SuggestionModel", 1);
            console.log("[Background] Automatic retraining completed");
          } else {
            console.log(`[Background] Skipping retraining (${errorLogs.length} errors < 5)`);
          }

          console.log("[Background] All background tasks completed");
        } catch (err) {
          console.error("❌ Error in background tasks:", err);
        }
      })();
    } catch (error) {
      console.error(`❌ Analysis job failed for file ${job.fileId}:`, error);

      try {
        await storage.updateLogFile(job.fileId, {
          status: "failed",
          errorMessage: error instanceof Error ? error.message : "Unknown error",
        } as any);

        // Also update analysis history if it exists
        const existingAnalysis = await storage.getAnalysisHistoryByFileId(job.fileId);
        if (existingAnalysis) {
          await storage.updateAnalysisHistory(existingAnalysis.id, {
            status: "failed",
            currentStep: "Analysis failed",
            errorMessage: error instanceof Error ? error.message : "Analysis failed unexpectedly",
            progress: 0,
            analysisTimestamp: new Date(),
          } as any);
        }
      } catch (dbError) {
        console.error("Failed to update failure status in database:", dbError);
      }

      // Mark job as failed in memory as well
      await this.updateJobStatus(
        job.id,
        "failed",
        job.progress,
        error instanceof Error ? error.message : "Unknown error"
      );

      // 🔔 Notify: analysis failed
      try {
        const failedFile = await storage.getLogFile(job.fileId);
        await storage.createNotification({
          userId: job.userId,
          type: "error",
          title: "Analysis Failed",
          message: `${failedFile?.originalName || "File"} could not be processed. Please retry.`,
          isRead: false,
          createdAt: new Date(),
        } as any);
      } catch (notifErr) {
        console.warn("[Notifications] Failed to create failure notification:", notifErr);
      }
    } finally {
      // Clean up job after completion (keep for 1 hour for status queries)
      setTimeout(() => {
        this.jobs.delete(job.id);
      }, 60 * 60 * 1000);
    }
  }

  // Get all active jobs (for monitoring)
  getAllJobs(): AnalysisJob[] {
    return Array.from(this.jobs.values());
  }

  // Clean up old completed jobs
  cleanupOldJobs(): void {
    const now = Date.now();
    const maxAge = 4 * 60 * 60 * 1000; // 4 hours

    const jobEntries = Array.from(this.jobs.entries());
    for (const [jobId, job] of jobEntries) {
      if (now - job.startTime.getTime() > maxAge) {
        this.jobs.delete(jobId);
      }
    }
  }

  // Fix stuck processing jobs in database
  async fixStuckJobs(): Promise<void> {
    try {
      console.log("🔧 Checking for stuck processing jobs...");

      // Find analysis records that have been "processing" for more than 30 minutes
      const stuckThreshold = Date.now() - 30 * 60 * 1000; // 30 minutes ago

      const now = Date.now();
      const stuckJobThreshold = 30 * 60 * 1000; // 30 minutes

      const jobEntries = Array.from(this.jobs.entries());
      for (const [jobId, job] of jobEntries) {
        if (
          (job.status === "processing" || job.status === "pending") &&
          now - job.startTime.getTime() > stuckJobThreshold
        ) {
          console.log(`🚨 Found stuck in-memory job: ${jobId} for file ${job.fileId}`);

          // Mark as failed and update database
          await this.updateJobStatus(
            jobId,
            "failed",
            job.progress,
            "Job timed out - please retry"
          );

          // Clean up the job
          this.jobs.delete(jobId);
        }
      }

      // Now check database for stuck jobs (not present in memory)
      const stuckThresholdDate = new Date(stuckThreshold);
      const stuckInDb = await storage.getStuckAnalysisJobs(stuckThresholdDate);

      console.log(`🔍 Found ${stuckInDb.length} potentially stuck jobs in database`);

      for (const record of stuckInDb) {
        console.log(`🚨 Marking stuck database job as failed: ${record.id} for file ${record.fileId}`);
        await storage.updateAnalysisHistory(record.id, {
          status: 'failed',
          currentStep: 'Job timed out',
          errorMessage: 'Analysis stuck - please retrigger',
          progress: 0,
          analysisTimestamp: new Date(),
        } as any);

        if (record.fileId) {
          await storage.updateLogFile(record.fileId, {
            status: 'failed',
            errorMessage: 'Analysis timed out'
          } as any);
        }
      }
    } catch (error) {
      console.error("Error fixing stuck jobs:", error);
    }
  }

  private async readFileWithStreaming(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: string[] = [];
      const readStream = fs.createReadStream(filePath, {
        encoding: 'utf8',
        highWaterMark: 64 * 1024 // 64KB chunks for better memory management
      });

      readStream.on('data', (chunk) => {
        chunks.push(chunk as string);
      });

      readStream.on('end', () => {
        resolve(chunks.join(''));
      });

      readStream.on('error', (error) => {
        console.error('Error reading file with streaming:', error);
        reject(error);
      });
    });
  }
}

// Export singleton instance
export const backgroundJobProcessor = new BackgroundJobProcessor();

// Clean up old jobs every hour and fix stuck jobs every 10 minutes
setInterval(() => {
  backgroundJobProcessor.cleanupOldJobs();
}, 60 * 60 * 1000);

setInterval(() => {
  backgroundJobProcessor.fixStuckJobs();
}, 10 * 60 * 1000); // Check for stuck jobs every 10 minutes
