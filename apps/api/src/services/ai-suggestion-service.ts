// AI Suggestion Service with Gemini Integration
/**
 * @deprecated This service is deprecated and will be removed in v2.0.
 * Use the unified `suggestor.ts` service instead, which includes:
 * - ML model predictions
 * - RAG vector search
 * - Static error map
 * - Multi-LLM fallback (12+ providers)
 * - Redis caching
 * - All 15+ operational context fields
 */
import { GoogleGenerativeAI } from "@google/generative-ai";
import crypto from "crypto";
import { cacheService } from "./cache-service.js";

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

export interface AISuggestionResponse {
    errorContext: {
        severity: string;
        errorType: string;
        fullErrorMessage: string;
        occurences: number;
    };
    rootCauseAnalysis: string;
    resolutionSteps: string[];
    preventionMeasures: string[];
    aiConfidenceScore: number;
    relatedErrors: string[];
    recommendedActions: string[];
    codeSnippet?: string;
    documentation?: string;
}

export async function generateAISuggestion(
    errorData: {
        message: string;
        type: string;
        severity: string;
        fullText: string;
        stackTrace?: string;
        context?: string;
    }
): Promise<AISuggestionResponse> {
    console.warn('⚠️  DEPRECATED: ai-suggestion-service.ts is deprecated. Use suggestor.ts instead.');

    try {
        // ✨ NEW: Generate cache key from error data
        const errorHash = crypto
            .createHash('md5')
            .update(JSON.stringify({
                type: errorData.type,
                message: errorData.message,
                severity: errorData.severity,
            }))
            .digest('hex');

        // ✨ NEW: Check cache first
        const cached = await cacheService.getSuggestion(errorHash);
        if (cached) {
            return cached;
        }

        // Cache miss - generate new suggestion
        const model = genAI.getGenerativeModel({ model: "gemini-pro" });

        const prompt = `
You are an expert error analysis and resolution assistant. Analyze the following error and provide comprehensive resolution guidance.

Error Information:
- Type: ${errorData.type}
- Severity: ${errorData.severity}
- Message: ${errorData.message}
- Full Error Text: ${errorData.fullText}
${errorData.stackTrace ? `- Stack Trace: ${errorData.stackTrace}` : ""}
${errorData.context ? `- Context: ${errorData.context}` : ""}

Please provide a detailed analysis in the following JSON format:
{
  "errorContext": {
    "severity": "${errorData.severity}",
    "errorType": "${errorData.type}",
    "fullErrorMessage": "${errorData.message}",
    "occurences": 1
  },
  "rootCauseAnalysis": "Clear explanation of why this error occurs",
  "resolutionSteps": ["Step 1", "Step 2", "Step 3"],
  "preventionMeasures": ["Prevention 1", "Prevention 2"],
  "aiConfidenceScore": 0.85,
  "relatedErrors": ["Related error type 1", "Related error type 2"],
  "recommendedActions": ["Action 1", "Action 2"],
  "codeSnippet": "Example code fix if applicable",
  "documentation": "Link to relevant documentation"
}

Ensure the response is valid JSON.`;

        const result = await model.generateContent(prompt);
        const responseText = result.response.text();

        // Parse JSON from response
        const jsonMatch = responseText.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
            throw new Error("Could not parse AI response");
        }

        const suggestion = JSON.parse(jsonMatch[0]) as AISuggestionResponse;

        // ✨ NEW: Cache the result
        await cacheService.setSuggestion(errorHash, suggestion);

        return suggestion;
    } catch (error) {
        console.error("Error generating AI suggestion:", error);
        throw error;
    }
}

export async function analyzeBatchErrors(
    errors: Array<{
        id: number;
        message: string;
        type: string;
        severity: string;
        fullText: string;
    }>
): Promise<Map<number, AISuggestionResponse>> {
    const suggestions = new Map<number, AISuggestionResponse>();

    // Process only High and Critical errors
    const criticalErrors = errors.filter(
        (e) => e.severity === "critical" || e.severity === "high"
    );

    for (const error of criticalErrors) {
        try {
            const suggestion = await generateAISuggestion({
                message: error.message,
                type: error.type,
                severity: error.severity,
                fullText: error.fullText,
            });
            suggestions.set(error.id, suggestion);
        } catch (error) {
            console.error(`Failed to analyze error ${error.id}:`, error);
        }
    }

    return suggestions;
}
