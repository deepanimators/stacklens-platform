/**
 * Log Watcher Service
 * Monitors external log files (like demo-pos-app logs) and detects errors in real-time
 * Integrates with LogParser for error pattern detection
 */

import { EventEmitter } from "events";
import * as fs from "fs";
import * as path from "path";
import { LogParser, type ParsedError } from "./log-parser";

export interface WatcherStatus {
    isWatching: boolean;
    watchedFiles: string[];
    totalErrors: number;
    lastUpdate?: string;
    fileStats: Record<
        string,
        {
            path: string;
            lastLineCount: number;
            errorCount: number;
        }
    >;
}

/** Number of newline-terminated lines in a file (0 if it can't be read). */
function completeLineCount(filePath: string): number {
    try {
        return fs.readFileSync(filePath, "utf-8").split("\n").length - 1;
    } catch {
        return 0;
    }
}

export class LogWatcherService extends EventEmitter {
    private watcher: any = null;
    private watchedFiles: Map<string, number> = new Map(); // filename -> line count
    private totalErrors: number = 0;
    private logParser: LogParser;
    private isWatching: boolean = false;
    private fileStats: Map<
        string,
        {
            path: string;
            lastLineCount: number;
            errorCount: number;
        }
    > = new Map();

    constructor() {
        super();
        const now = new Date();
        this.logParser = new LogParser([
            {
                id: 1,
                pattern: "missing_price",
                regex: "Pricing error|MISSING_PRICE|no pricing information",
                severity: "CRITICAL",
                errorType: "MISSING_PRICE_ERROR",
                description: "Product pricing information is missing",
                isActive: true,
                createdAt: now,
                category: "ecommerce",
                suggestedFix: "Update product pricing information",
                occurrenceCount: 0,
                successRate: 0.95,
                avgResolutionTime: "15 minutes",
            },
            {
                id: 2,
                pattern: "product_not_found",
                regex: "Product not found|product.*not found",
                severity: "ERROR",
                errorType: "PRODUCT_NOT_FOUND",
                description: "Referenced product could not be found",
                isActive: true,
                createdAt: now,
                category: "ecommerce",
                suggestedFix: "Verify product ID exists in inventory",
                occurrenceCount: 0,
                successRate: 0.9,
                avgResolutionTime: "10 minutes",
            },
        ]);
    }

    /**
     * Start watching log files
     */
    async start(filePaths: string[]): Promise<void> {
        if (this.isWatching) {
            console.warn("[LogWatcherService] Already watching files");
            return;
        }

        try {
            // 🔥 FIX: Convert directories to file paths
            // If paths are directories, watch for .log files in them
            const actualFilePaths: string[] = [];
            const existingFiles: string[] = [];

            for (const filePath of filePaths) {
                if (fs.existsSync(filePath)) {
                    const stats = fs.statSync(filePath);
                    if (stats.isDirectory()) {
                        // Watch all .log files in this directory
                        actualFilePaths.push(path.join(filePath, "*.log"));
                        for (const name of fs.readdirSync(filePath)) {
                            if (name.endsWith(".log")) existingFiles.push(path.join(filePath, name));
                        }
                    } else {
                        actualFilePaths.push(filePath);
                        existingFiles.push(filePath);
                    }
                }
            }

            // Start every existing file at its current end, so its history isn't reported again as
            // new errors (files found through the directory glob used to start at line 0).
            for (const filePath of existingFiles) {
                const lineCount = completeLineCount(filePath);
                this.watchedFiles.set(filePath, lineCount);
                this.fileStats.set(filePath, {
                    path: filePath,
                    lastLineCount: lineCount,
                    errorCount: 0,
                });
            }

            // Import chokidar dynamically to avoid production crashes if missing
            let chokidar;
            try {
                chokidar = await import("chokidar");
            } catch (err) {
                console.error("[LogWatcherService] Error: chokidar not found. Dynamic watching disabled.");
                this.isWatching = false;
                return;
            }

            // Set up file watcher with debouncing
            // IMPORTANT: Ignore server's own log files to prevent feedback loops
            this.watcher = chokidar.watch(actualFilePaths, {
                persistent: true,
                // Existing files are already positioned at their end; "add" is only for new files.
                ignoreInitial: true,
                awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 100 },
                ignored: [
                    '**/server.log',      // Main server log (would cause feedback loop)
                    '**/client.log',      // Frontend logs
                    '**/legacy_backend.log',
                    '**/pos_backend.log', // Monitor POS backend logs
                    '**/pos_frontend.log',
                    '**/*.log.old',       // Old rotated logs
                ],
            });

            this.watcher
                .on("change", (filePath: string) => this.handleFileChange(filePath))
                .on("add", (filePath: string) => {
                    // A file created after start: every line in it is new.
                    this.watchedFiles.set(filePath, 0);
                    this.fileStats.set(filePath, { path: filePath, lastLineCount: 0, errorCount: 0 });
                    this.handleFileChange(filePath);
                })
                .on("error", (error) => {
                    console.error("[LogWatcherService] Watcher error:", error);
                    this.emit("error", error);
                });

            this.isWatching = true;
            console.log(`[LogWatcherService] Started watching ${filePaths.length} file(s)`);
            this.emit("started");
        } catch (error) {
            console.error("[LogWatcherService] Failed to start watcher:", error);
            throw error;
        }
    }

    /**
     * Handle file change - read new lines and detect errors
     */
    private async handleFileChange(filePath: string): Promise<void> {
        try {
            if (!fs.existsSync(filePath)) {
                return;
            }

            const content = fs.readFileSync(filePath, "utf-8");
            // Only complete lines count: the part after the last newline may still be being written.
            const lines = content.split("\n").slice(0, -1);
            let lastLineCount = this.watchedFiles.get(filePath) || 0;
            // A shorter file was truncated or rotated: read it from the start.
            if (lines.length < lastLineCount) lastLineCount = 0;
            const newLines = lines.slice(lastLineCount);

            if (newLines.length === 0) {
                return;
            }

            // Update line count
            this.watchedFiles.set(filePath, lines.length);

            const stats = this.fileStats.get(filePath);
            if (stats) {
                stats.lastLineCount = lines.length;
            }

            // Parse new lines for errors
            const errors: ParsedError[] = [];

            for (let index = 0; index < newLines.length; index++) {
                const line = newLines[index].replace(/\r$/, "");
                const absoluteLine = lastLineCount + index + 1;
                if (!line.trim()) continue;

                try {
                    // Parse single line using parseLogFile on the line
                    const parsed = this.logParser.parseLogFile(line, filePath);
                    if (parsed && parsed.length > 0) {
                        for (const error of parsed) {
                            errors.push(error);
                            this.totalErrors++;

                            if (stats) {
                                stats.errorCount++;
                            }

                            // Emit individual error
                            this.emit("error-detected", {
                                file: filePath,
                                error,
                                lineNumber: absoluteLine,
                                timestamp: new Date().toISOString(),
                            });

                            console.log(
                                `[LogWatcherService] Error detected [${error.severity}]: ${error.message}`
                            );
                        }
                    }
                } catch (parseError) {
                    // Skip unparseable lines
                }
            }

            // Emit batch of errors if any were found
            if (errors.length > 0) {
                this.emit("change", {
                    file: filePath,
                    errors,
                    timestamp: new Date().toISOString(),
                });
            }
        } catch (error) {
            console.error(`[LogWatcherService] Error processing file ${filePath}:`, error);
            this.emit("error", error);
        }
    }

    /**
     * Stop watching files
     */
    async stop(): Promise<void> {
        if (this.watcher) {
            await this.watcher.close();
            this.watcher = null;
            this.isWatching = false;
            console.log("[LogWatcherService] Stopped watching files");
            this.emit("stopped");
        }
    }

    /**
     * Add file to watch list
     */
    addFile(filePath: string): void {
        if (!this.watcher) {
            console.warn("[LogWatcherService] Watcher not active, cannot add file");
            return;
        }

        if (fs.existsSync(filePath)) {
            this.watcher.add(filePath);
            const lineCount = completeLineCount(filePath);
            this.watchedFiles.set(filePath, lineCount);
            this.fileStats.set(filePath, {
                path: filePath,
                lastLineCount: lineCount,
                errorCount: 0,
            });
            console.log(`[LogWatcherService] Added file: ${filePath}`);
        }
    }

    /**
     * Remove file from watch list
     */
    removeFile(filePath: string): void {
        if (this.watcher) {
            this.watcher.unwatch(filePath);
            this.watchedFiles.delete(filePath);
            this.fileStats.delete(filePath);
            console.log(`[LogWatcherService] Removed file: ${filePath}`);
        }
    }

    /**
     * Get current watcher status
     */
    getStatus(): WatcherStatus {
        return {
            isWatching: this.isWatching,
            watchedFiles: Array.from(this.watchedFiles.keys()),
            totalErrors: this.totalErrors,
            lastUpdate: new Date().toISOString(),
            fileStats: Object.fromEntries(this.fileStats),
        };
    }

    /**
     * Reset error count
     */
    resetErrorCount(): void {
        this.totalErrors = 0;
        this.fileStats.forEach((stats) => {
            stats.errorCount = 0;
        });
    }
}

// Export singleton
export const logWatcher = new LogWatcherService();
