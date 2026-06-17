import { db } from '../database/db.js';
import { sql } from 'drizzle-orm';
import crypto from 'crypto';

export interface SimilarError {
  id: number;
  message: string;
  solution: string;
  similarity: number;
  metadata: {
    severity: string;
    type: string;
    pattern: string;
    resolutionTime?: number;
    successRate?: number;
  };
}

export interface RAGSuggestion {
  id: string;
  suggestion: string;
  confidence: number;
  category: string;
  severity: string;
  estimatedTime: string;
  similarCases: SimilarError[];
  reasoning: string;
  howCaused?: string;
  contextualInsights: string[];
  codeSnippet?: string;
}

type SearchMode = 'trgm' | 'fts' | 'basic';

type DbRow = Record<string, unknown>;

export class PgRagSuggestor {
  private searchMode: SearchMode = 'basic';

  async initialize(): Promise<boolean> {
    try {
      await db.execute(sql`SELECT similarity('a', 'b')`);
      this.searchMode = 'trgm';
      console.log('✅ Postgres RAG: pg_trgm available — trigram similarity active');
    } catch {
      try {
        await db.execute(sql`SELECT to_tsvector('english', 'test') @@ plainto_tsquery('english', 'test')`);
        this.searchMode = 'fts';
        console.log('✅ Postgres RAG: using full-text search (pg_trgm not available)');
      } catch {
        this.searchMode = 'basic';
        console.log('✅ Postgres RAG: using basic type/severity matching');
      }
    }
    return true;
  }

  async generateEnhancedSuggestion(
    errorMessage: string,
    severity: string,
    _context?: string
  ): Promise<RAGSuggestion | null> {
    const rows = await this.findSimilarResolvedErrors(errorMessage, severity);
    if (rows.length === 0) return null;

    const best = rows[0];

    const resolutionSteps = this.parseJsonArray(best.resolution_steps);
    const preventionMeasures = this.parseJsonArray(best.prevention_measures);
    const codeSnippet = best.code_snippet ? String(best.code_snippet) : undefined;

    const simScore = parseFloat(String(best.sim_score ?? 0));
    const aiScore = parseFloat(String(best.ai_confidence_score ?? 0.5));
    // For basic search (sim_score=0.5 hardcoded) or low trigram similarity on substring matches,
    // use a floor so expert training data isn't discarded just because messages differ in length.
    const rawConfidence = isNaN(simScore * aiScore) ? 0.5 : simScore * aiScore;
    const confidence = Math.min(Math.max(rawConfidence, simScore > 0 ? 0.45 : 0.3), 0.92);

    return {
      id: crypto.randomUUID(),
      suggestion: resolutionSteps.join('\n'),
      confidence,
      category: String(best.error_type ?? 'unknown'),
      severity: String(best.severity ?? severity),
      estimatedTime: this.estimateTime(String(best.severity ?? severity)),
      similarCases: rows.map(r => {
        const steps = this.parseJsonArray(r.resolution_steps);
        return {
          id: r.id as number,
          message: String(r.message ?? ''),
          solution: steps.slice(0, 2).join('; '),
          similarity: parseFloat(String(r.sim_score ?? 0)),
          metadata: {
            severity: String(r.severity ?? 'medium'),
            type: String(r.error_type ?? 'unknown'),
            pattern: String(r.message ?? '').substring(0, 80),
            resolutionTime: r.avg_resolution_time != null
              ? parseInt(String(r.avg_resolution_time))
              : undefined,
            successRate: r.success_rate != null
              ? parseFloat(String(r.success_rate))
              : undefined,
          },
        };
      }),
      reasoning: String(best.root_cause_analysis ?? 'Similar error resolved previously'),
      howCaused: best.how_caused ? String(best.how_caused) : undefined,
      contextualInsights: preventionMeasures,
      codeSnippet,
    };
  }

  private async findSimilarResolvedErrors(message: string, severity: string): Promise<DbRow[]> {
    try {
      if (this.searchMode === 'trgm') return await this.searchWithTrgm(message);
      if (this.searchMode === 'fts') return await this.searchWithFts(message);
      return await this.searchBasic(message, severity);
    } catch (err) {
      console.error('❌ Postgres RAG search failed:', (err as Error)?.message || err);
      return [];
    }
  }

  private async searchWithTrgm(message: string): Promise<DbRow[]> {
    const result = await db.execute(sql`
      SELECT
        el.id,
        el.message,
        el.error_type,
        el.severity,
        ar.root_cause_analysis,
        ar.how_caused,
        ar.resolution_steps,
        ar.prevention_measures,
        ar.code_snippet,
        ar.ai_confidence_score,
        similarity(el.message, ${message}) AS sim_score,
        sf.avg_resolution_time,
        sf.success_rate
      FROM error_logs el
      INNER JOIN ai_analysis_results ar ON ar.error_log_id = el.id
      LEFT JOIN (
        SELECT error_id,
               AVG(resolution_time)::int         AS avg_resolution_time,
               AVG(CASE WHEN was_helpful THEN 1.0 ELSE 0.0 END)::real AS success_rate
        FROM suggestion_feedback
        GROUP BY error_id
      ) sf ON sf.error_id = el.id
      WHERE el.resolved = true
        AND similarity(el.message, ${message}) > 0.1
      ORDER BY sim_score DESC
      LIMIT 5
    `);
    return this.extractRows(result);
  }

  private async searchWithFts(message: string): Promise<DbRow[]> {
    const result = await db.execute(sql`
      SELECT
        el.id,
        el.message,
        el.error_type,
        el.severity,
        ar.root_cause_analysis,
        ar.resolution_steps,
        ar.prevention_measures,
        ar.code_snippet,
        ar.ai_confidence_score,
        ts_rank(to_tsvector('english', el.message), plainto_tsquery('english', ${message})) AS sim_score,
        sf.avg_resolution_time,
        sf.success_rate
      FROM error_logs el
      INNER JOIN ai_analysis_results ar ON ar.error_log_id = el.id
      LEFT JOIN (
        SELECT error_id,
               AVG(resolution_time)::int         AS avg_resolution_time,
               AVG(CASE WHEN was_helpful THEN 1.0 ELSE 0.0 END)::real AS success_rate
        FROM suggestion_feedback
        GROUP BY error_id
      ) sf ON sf.error_id = el.id
      WHERE el.resolved = true
        AND to_tsvector('english', el.message) @@ plainto_tsquery('english', ${message})
      ORDER BY sim_score DESC
      LIMIT 5
    `);
    return this.extractRows(result);
  }

  private async searchBasic(message: string, severity: string): Promise<DbRow[]> {
    // Strip timestamp prefixes before keyword extraction so we get domain terms not dates
    const stripped = message
      .replace(/^\d{4}-\d{2}-\d{2}[\/\s]\d{2}:\d{2}:\d{2}[\.\d]*[\/\s]?[A-Z]*\s*/i, '')
      .replace(/^(ERROR|WARN|INFO|DEBUG|TRACE|FATAL)\s*/i, '')
      .replace(/^\w+:\d+:\[.*?\]:\s*-?\s*/i, '');
    const keyword = stripped.toLowerCase().split(/\s+/).filter(w => w.length > 4)[0]
      ?? message.substring(0, 20);
    const likePattern = `%${keyword}%`;

    const result = await db.execute(sql`
      SELECT
        el.id,
        el.message,
        el.error_type,
        el.severity,
        ar.root_cause_analysis,
        ar.resolution_steps,
        ar.prevention_measures,
        ar.code_snippet,
        ar.ai_confidence_score,
        0.5 AS sim_score,
        sf.avg_resolution_time,
        sf.success_rate
      FROM error_logs el
      INNER JOIN ai_analysis_results ar ON ar.error_log_id = el.id
      LEFT JOIN (
        SELECT error_id,
               AVG(resolution_time)::int         AS avg_resolution_time,
               AVG(CASE WHEN was_helpful THEN 1.0 ELSE 0.0 END)::real AS success_rate
        FROM suggestion_feedback
        GROUP BY error_id
      ) sf ON sf.error_id = el.id
      WHERE el.resolved = true
        AND (el.message ILIKE ${likePattern} OR el.severity = ${severity})
      ORDER BY ar.ai_confidence_score DESC
      LIMIT 5
    `);
    return this.extractRows(result);
  }

  private extractRows(result: unknown): DbRow[] {
    if (Array.isArray(result)) return result as DbRow[];
    const r = result as { rows?: DbRow[] };
    return Array.isArray(r?.rows) ? r.rows : [];
  }

  private parseJsonArray(value: unknown): string[] {
    if (Array.isArray(value)) return value as string[];
    if (typeof value === 'string') {
      try { return JSON.parse(value) as string[]; } catch { return []; }
    }
    return [];
  }

  private estimateTime(severity: string): string {
    const map: Record<string, string> = {
      critical: '30 min – 2 hr',
      high: '1 – 4 hr',
      medium: '4 – 8 hr',
      low: '1 – 2 days',
    };
    return map[severity] ?? '2 – 4 hr';
  }
}
