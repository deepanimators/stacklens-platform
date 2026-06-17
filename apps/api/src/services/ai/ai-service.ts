import { credentialService } from "../credential-service.js";

interface AISuggestion {
  rootCause: string;
  resolutionSteps: string[];
  codeExample?: string;
  preventionMeasures: string[];
  confidence: number;
}

export class AIService {
  private geminiKey: string | null = null;

  constructor() {
    // Initialize key from database on creation, but will reload for each request
    this.initializeKey();
  }

  private async initializeKey(): Promise<void> {
    try {
      const credential = await credentialService.getHighestPriorityCredential(['gemini', 'google']);
      this.geminiKey = credential?.apiKey || null;

      if (this.geminiKey) {
        console.log("✅ AIService initialized with database credential");
      }
    } catch (error) {
      console.error("Error initializing AIService key:", error);
    }
  }

  async generateSuggestion(errorText: string, errorType: string, severity: string): Promise<AISuggestion> {
    try {
      // Reload key for each request to ensure we have the latest priority
      await this.initializeKey();

      if (!this.geminiKey) {
        throw new Error('No Gemini API key available');
      }

      const prompt = this.buildPrompt(errorText, errorType, severity);
      const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-pro:generateContent?key=' + this.geminiKey, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          contents: [{
            parts: [{
              text: prompt
            }]
          }]
        })
      });

      if (!response.ok) {
        throw new Error(`Gemini API error: ${response.status}`);
      }

      const data = await response.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      const generatedText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';

      return this.parseAIResponse(generatedText);
    } catch (error) {
      console.error('AI Service Error:', (error as Error)?.message || error);
      throw error;
    }
  }

  private buildPrompt(errorText: string, errorType: string, severity: string): string {
    return `As an expert software engineer, analyze this ${severity} ${errorType} error and provide a structured solution:

Error: ${errorText}

Please provide a response in the following JSON format:
{
  "rootCause": "Brief explanation of what caused this error",
  "resolutionSteps": ["Step 1", "Step 2", "Step 3", "..."],
  "codeExample": "Code snippet or configuration example if applicable",
  "preventionMeasures": ["Prevention step 1", "Prevention step 2", "..."],
  "confidence": 0.95
}

Focus on practical, actionable solutions that a developer can implement immediately.`;
  }

  private parseAIResponse(response: string): AISuggestion {
    try {
      // Try to extract JSON from the response
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          rootCause: parsed.rootCause || "AI analysis unavailable",
          resolutionSteps: parsed.resolutionSteps || ["Review the error context and application logs"],
          codeExample: parsed.codeExample,
          preventionMeasures: parsed.preventionMeasures || ["Implement proper error handling"],
          confidence: parsed.confidence || 0.7
        };
      }
    } catch (error) {
      console.error('Error parsing AI response:', error);
    }

    throw new Error('Failed to parse AI response as JSON');
  }

}
