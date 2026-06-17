export interface AISuggestion {
    rootCause: string;
    howCaused?: string;
    resolutionSteps: string[];
    codeExample?: string;
    preventionMeasures: string[];
    confidence: number;

    // NEW: Optional operational context fields
    provider?: string;
    relatedPatterns?: string[];
    estimatedResolutionTime?: string;
    systemImpact?: string;
    affectedComponents?: string[];
    businessImpact?: string;
    rollbackProcedures?: string[];
    monitoringRecommendations?: string[];
}

export interface LLMProvider {
    name: string;
    generateSuggestion(prompt: string): Promise<AISuggestion>;
    generateRawAnalysis?(prompt: string): Promise<any>; // Optional method for raw JSON analysis
    isConfigured(): boolean;
}
