import { ErrorLog } from "@shared/schema";
import { storage } from "../../database/database-storage.js";

export interface CausalLink {
  targetId: number;
  relationType: "temporal" | "identity" | "component" | "store" | "pattern";
  strength: number;
  metadata: any;
}

export interface CausalContext {
  relatedErrors: ErrorLog[];
  links: CausalLink[];
}

/**
 * Causal Graph Service
 * Tracks and analyzes relationships between different error events
 * to provide a causal context for RAG.
 */
export class CausalGraphService {
  /**
   * Builds a causal context for a given error
   */
  async getCausalContext(error: ErrorLog, windowMinutes: number = 5): Promise<CausalContext> {
    try {
      const relatedErrors: ErrorLog[] = [];
      const links: CausalLink[] = [];

      // 1. Identity Links (Same Kiosk/Resource)
      if (error.kioskNumber) {
        const kioskErrors = await this.getIdentityRelatedErrors(error);
        for (const ke of kioskErrors) {
          if (ke.id !== error.id) {
            relatedErrors.push(ke);
            links.push({
              targetId: ke.id,
              relationType: "identity",
              strength: 0.9,
              metadata: { kioskNumber: error.kioskNumber }
            });
          }
        }
      }

      // 2. Component Links (Same Service/Component)
      if (error.errorType) {
        const serviceErrors = await this.getComponentRelatedErrors(error);
         for (const se of serviceErrors) {
          if (se.id !== error.id && !relatedErrors.find(r => r.id === se.id)) {
            relatedErrors.push(se);
            links.push({
              targetId: se.id,
              relationType: "component",
              strength: 0.7,
              metadata: { errorType: error.errorType }
            });
          }
        }
      }

      // 3. Store Links (Same Store/Location)
      if (error.storeNumber) {
        const storeErrors = await this.getStoreRelatedErrors(error);
        for (const se of storeErrors) {
          if (se.id !== error.id && !relatedErrors.find(r => r.id === se.id)) {
            relatedErrors.push(se);
            links.push({
              targetId: se.id,
              relationType: "store",
              strength: 0.8,
              metadata: { storeNumber: error.storeNumber }
            });
          }
        }
      }

      // 4. Pattern Links (Same Error Pattern)
      if (error.pattern) {
        const patternErrors = await this.getPatternRelatedErrors(error);
        for (const pe of patternErrors) {
          if (pe.id !== error.id && !relatedErrors.find(r => r.id === pe.id)) {
            relatedErrors.push(pe);
            links.push({
              targetId: pe.id,
              relationType: "pattern",
              strength: 0.85,
              metadata: { pattern: error.pattern }
            });
          }
        }
      }

      // 3. Temporal Links (Nearby in time)
      const temporalErrors = await this.getTemporalRelatedErrors(error, windowMinutes);
      for (const te of temporalErrors) {
        if (te.id !== error.id && !relatedErrors.find(r => r.id === te.id)) {
          relatedErrors.push(te);
          
          // Use log timestamp if available, else database createdAt
          const teTime = te.timestamp ? new Date(te.timestamp).getTime() : new Date(te.createdAt).getTime();
          const errorTime = error.timestamp ? new Date(error.timestamp).getTime() : new Date(error.createdAt).getTime();
          
          links.push({
            targetId: te.id,
            relationType: "temporal",
            strength: 0.5,
            metadata: { timeDiff: Math.abs(teTime - errorTime) }
          });
        }
      }

      return {
        relatedErrors: relatedErrors.slice(0, 5000), // Richer graph with thousands of nodes
        links: links.slice(0, 100000) // Lakhs of edges (100k)
      };
    } catch (err) {
      console.error("❌ CausalGraphService: Error building context:", err);
      return { relatedErrors: [], links: [] };
    }
  }

  private async getIdentityRelatedErrors(error: ErrorLog): Promise<ErrorLog[]> {
    // In a real implementation, this would query the DB for same kioskNumber
    // For now, we use a simplified storage query if available
    return await storage.getErrorsByKiosk(error.kioskNumber!) || [];
  }

  private async getComponentRelatedErrors(error: ErrorLog): Promise<ErrorLog[]> {
    return await storage.getErrorsByService(error.errorType!) || [];
  }

  private async getTemporalRelatedErrors(error: ErrorLog, windowMinutes: number): Promise<ErrorLog[]> {
    const errorTime = error.timestamp ? new Date(error.timestamp) : new Date(error.createdAt);
    const startTime = new Date(errorTime.getTime() - windowMinutes * 60000);
    const endTime = new Date(errorTime.getTime() + windowMinutes * 60000);
    
    return await storage.getErrorsInTimeRange(startTime, endTime) || [];
  }

  private async getStoreRelatedErrors(error: ErrorLog): Promise<ErrorLog[]> {
    return await storage.getErrorsByStore(error.storeNumber!) || [];
  }

  private async getPatternRelatedErrors(error: ErrorLog): Promise<ErrorLog[]> {
    return await storage.getErrorsByPattern(error.pattern!) || [];
  }
}

export const causalGraphService = new CausalGraphService();
