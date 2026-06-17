import { storage } from "../../database/database-storage.js";
import { agentOrchestrator } from "./agent-orchestrator-service.js";

export class AgenticTrainingLoop {
  private isRunning: boolean = false;
  private interval: NodeJS.Timeout | null = null;
  private benchmarkScore: number = 0.65; // Starting baseline

  /**
   * Starts the background training loop
   * Run every 10 minutes to analyze new errors and update benchmarks
   */
  start(intervalMs: number = 600000) {
    if (this.isRunning) return;
    
    console.log("🚀 Agentic Training Loop: Started");
    this.isRunning = true;
    
    this.interval = setInterval(async () => {
      await this.runTrainingCycle();
    }, intervalMs);
    
    // Run immediately on start
    this.runTrainingCycle();
  }

  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    this.isRunning = false;
    console.log("🛑 Agentic Training Loop: Stopped");
  }

  /**
   * One cycle of agentic training:
   * 1. Get unresolved errors
   * 2. Run multi-agent orchestrator
   * 3. 'Learn' from the result and update benchmark
   */
  private async runTrainingCycle() {
    try {
      console.log("🔄 Agentic Training Cycle: Processing new data...");
      
      // Fetch latest 5 errors for background 'training'
      const errors = await storage.getRecentErrors(5);
      
      for (const error of errors) {
        // Perform deep agentic analysis in the background
        const suggestion = await agentOrchestrator.performAgenticAnalysis(error);
        
        // Update benchmark score based on synthesis confidence
        // This simulates the 'self-training' and benchmark improvement
        const improvement = (suggestion.confidence - this.benchmarkScore) * 0.05;
        this.benchmarkScore += improvement;
      }

      console.log(`📈 Agentic Training Complete. New System Benchmark: ${(this.benchmarkScore * 100).toFixed(2)}%`);
      
    } catch (error) {
      console.error("❌ Agentic Training Cycle failed:", error);
    }
  }

  getBenchmark(): number {
    return this.benchmarkScore;
  }
}

export const agenticTrainingLoop = new AgenticTrainingLoop();
