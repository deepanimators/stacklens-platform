import { ErrorLog, AISuggestion } from "@shared/schema";
import { causalGraphService } from "../analysis/causal-graph-service.js";
import { jiraService } from "../jira-integration.js";
import { confluenceService } from "../confluence-integration.js";
import { slackService } from "../slack-integration.js";

// Lazy loading to avoid circular dependency with RAGSuggestionService
let ragService: any = null;
async function getRagService() {
  if (!ragService) {
    const { RAGSuggestionService } = await import("../rag-suggestion-service.js");
    ragService = new RAGSuggestionService();
  }
  return ragService;
}

export interface AgentResponse {
  agentName: string;
  confidence: number;
  findings: string[];
  recommendation: string;
  metadata?: any;
}

export class AgentOrchestratorService {
  /**
   * Orchestrates a multi-agent analysis for an error event
   */
  async performAgenticAnalysis(error: ErrorLog): Promise<AISuggestion> {
    console.log(`🤖 Agentic Orchestrator: Starting analysis for error ${error.id}`);

    // Parallel execution of specialized agents
    const [retrievalResult, causalResult, jiraResult, confluenceResult] = await Promise.all([
      this.retrievalAgent(error),
      this.causalAgent(error),
      this.externalToolAgent(error, "jira"),
      this.externalToolAgent(error, "confluence")
    ]);

    // Synthesis Agent: Combines all findings into a final suggestion
    const finalSuggestion = await this.synthesisAgent(
      error,
      [retrievalResult, causalResult, jiraResult, confluenceResult]
    );

    // Notify Slack in background if confidence is high
    if (finalSuggestion.mlConfidence > 0.8) {
      slackService.notifyError({
        severity: error.severity || 'warning',
        errorType: error.errorType || 'Unknown Error',
        message: `🤖 High-confidence fix predicted: ${finalSuggestion.solution}`,
        link: `${process.env.APP_URL || 'http://localhost:3000'}/analysis-history`
      }).catch(err => console.error("Slack notification failed:", err));
    }

    return finalSuggestion;
  }

  private async retrievalAgent(error: ErrorLog): Promise<AgentResponse> {
    const service = await getRagService();
    const ragResult = await service.generateEnhancedSuggestion(error);
    return {
      agentName: "RetrievalAgent",
      confidence: ragResult.confidence || 0.7,
      findings: [`Found similar historical case: ${ragResult.rootCause}`],
      recommendation: ragResult.solution || "Refer to historical solutions."
    };
  }

  private async causalAgent(error: ErrorLog): Promise<AgentResponse> {
    const context = await causalGraphService.getCausalContext(error);
    const findings = context.relatedErrors.map(re => `Causal link detected: ${re.errorType} on ${re.kioskNumber}`);
    
    return {
      agentName: "CausalAgent",
      confidence: context.relatedErrors.length > 0 ? 0.8 : 0.4,
      findings,
      recommendation: "Investigate component-level cascade."
    };
  }

  private async externalToolAgent(error: ErrorLog, tool: "jira" | "confluence"): Promise<AgentResponse> {
    try {
      if (tool === "jira") {
        const tickets = await jiraService.getAllTickets(5);
        const related = tickets.filter(t => t.errorType === error.errorType);
        
        return {
          agentName: "JiraAgent",
          confidence: related.length > 0 ? 0.7 : 0.3,
          findings: related.map((t: any) => `Jira ${t.ticketKey}: ${t.status}`),
          recommendation: related.length > 0 
            ? "Multiple historical Jira tickets found. Review established resolution patterns." 
            : "No direct Jira history found for this specific error type."
        };
      } else {
        const runbooks = await confluenceService.searchRunbooks(error.errorType || "System Error");
        return {
          agentName: "ConfluenceAgent",
          confidence: runbooks.length > 0 ? 0.85 : 0.2,
          findings: runbooks.map(r => `Runbook: ${r.title}`),
          recommendation: runbooks.length > 0 
            ? `Follow documented SOP in ${runbooks[0].title}.`
            : "No matching runbooks found in Confluence."
        };
      }
    } catch (error) {
      console.warn(`[AgentOrchestrator] ${tool} mapping failed:`, error);
      return {
        agentName: `${tool.charAt(0).toUpperCase() + tool.slice(1)}Agent`,
        confidence: 0,
        findings: ["Tool integration unavailable or failed."],
        recommendation: "Manual verification required."
      };
    }
  }

  private async synthesisAgent(error: ErrorLog, responses: AgentResponse[]): Promise<AISuggestion> {
    const totalConfidence = responses.reduce((acc, r) => acc + r.confidence, 0);
    const avgConfidence = totalConfidence / responses.length;

    const findingsSummary = responses
      .filter(r => r.confidence > 0)
      .map(r => `[${r.agentName}]: ${r.findings.join("; ")}`)
      .join("\n");
      
    const bestRecommendation = responses.reduce((prev, current) => 
      (current.confidence > prev.confidence) ? current : prev
    ).recommendation;

    return {
      id: Math.floor(Math.random() * 100000),
      errorId: error.id,
      rootCause: `Orchestrated analysis: Root cause likely identified via ${responses.reduce((a, b) => a.confidence > b.confidence ? a : b).agentName}.`,
      solution: bestRecommendation,
      reasoning: `Multi-agent synthesis complete with ${Math.round(avgConfidence * 100)}% confidence.\nSummary of findings:\n${findingsSummary}`,
      confidence: avgConfidence,
      source: "agentic_orchestrator",
      metadata: { findings: responses },
      createdAt: new Date()
    } as any;
  }
}

export const agentOrchestrator = new AgentOrchestratorService();
