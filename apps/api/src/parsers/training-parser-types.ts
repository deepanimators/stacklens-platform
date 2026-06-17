export type TrainingUploadKind = "structured" | "unstructured";

export interface TrainingPair {
  id: string;
  error: string;
  suggestion: string;
  errorType: string;
  severity: string;
  category?: string;
  confidence: number;
  source: string;
  rowNumber?: number;
  raw?: Record<string, any>;
  validationIssues?: string[];
}

export interface ColumnMapping {
  errorColumn: string;
  suggestionColumn: string;
  typeColumn?: string;
  severityColumn?: string;
  categoryColumn?: string;
}

export interface StructuredParseResult {
  kind: "structured";
  headers: string[];
  rows: Record<string, string>[];
  previewRows: Record<string, string>[];
  suggestedMapping: Partial<ColumnMapping>;
  pairs: TrainingPair[];
}

export interface UnstructuredParseResult {
  kind: "unstructured";
  rawText: string;
  pairs: TrainingPair[];
}

export type TrainingParseResult = StructuredParseResult | UnstructuredParseResult;

const ERROR_HEADER_RE = /(error|exception|failure|issue|problem|description|message|log)/i;
const SUGGESTION_HEADER_RE = /(suggest|solution|fix|resolution|remediation|action|steps)/i;
const TYPE_HEADER_RE = /(type|category|class|component|service)/i;
const SEVERITY_HEADER_RE = /(severity|priority|level|impact|criticality)/i;

export function detectColumnMapping(headers: string[]): Partial<ColumnMapping> {
  const findHeader = (re: RegExp) => headers.find((header) => re.test(header));

  return {
    errorColumn: findHeader(ERROR_HEADER_RE),
    suggestionColumn: findHeader(SUGGESTION_HEADER_RE),
    typeColumn: findHeader(TYPE_HEADER_RE),
    severityColumn: findHeader(SEVERITY_HEADER_RE),
  };
}

export function columnLabel(index: number): string {
  let label = "";
  let value = index + 1;

  while (value > 0) {
    const remainder = (value - 1) % 26;
    label = String.fromCharCode(65 + remainder) + label;
    value = Math.floor((value - 1) / 26);
  }

  return label;
}

export function resolveColumn(headers: string[], requested?: string): string | undefined {
  if (!requested) return undefined;
  const normalized = requested.trim().toLowerCase();
  const direct = headers.find((header) => header.trim().toLowerCase() === normalized);
  if (direct) return direct;

  const columnIndex = headers.findIndex((_, index) => columnLabel(index).toLowerCase() === normalized);
  return columnIndex >= 0 ? headers[columnIndex] : undefined;
}

export function normalizeSeverity(value?: string): string {
  const normalized = (value || "").trim().toLowerCase();
  if (["critical", "crit", "fatal", "p0"].includes(normalized)) return "critical";
  if (["high", "error", "major", "p1"].includes(normalized)) return "high";
  if (["medium", "warning", "warn", "minor", "p2"].includes(normalized)) return "medium";
  if (["low", "info", "debug", "p3", "p4"].includes(normalized)) return "low";
  return "medium";
}

export function inferErrorType(error: string, explicit?: string): string {
  const cleanExplicit = explicit?.trim();
  if (cleanExplicit) return cleanExplicit;

  const lower = error.toLowerCase();
  if (/(database|postgres|sql|connection pool|deadlock)/.test(lower)) return "Database";
  if (/(timeout|network|socket|dns|http|api|gateway)/.test(lower)) return "Network/API";
  if (/(payment|transaction|checkout|card|provider)/.test(lower)) return "Payment";
  if (/(auth|token|permission|unauthorized|forbidden)/.test(lower)) return "Authentication";
  if (/(memory|cpu|disk|resource|heap)/.test(lower)) return "Infrastructure";
  return "Application";
}

export function validatePair(pair: Pick<TrainingPair, "error" | "suggestion">): string[] {
  const issues: string[] = [];
  if (!pair.error || pair.error.trim().length < 8) issues.push("Error description is too short");
  if (!pair.suggestion || pair.suggestion.trim().length < 8) issues.push("Suggested fix is too short");
  return issues;
}

export function makePair(input: {
  error: string;
  suggestion: string;
  errorType?: string;
  severity?: string;
  category?: string;
  confidence?: number;
  source: string;
  rowNumber?: number;
  raw?: Record<string, any>;
}): TrainingPair {
  const pair: TrainingPair = {
    id: `pair_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
    error: input.error.trim(),
    suggestion: input.suggestion.trim(),
    errorType: inferErrorType(input.error, input.errorType),
    severity: normalizeSeverity(input.severity),
    category: input.category?.trim() || inferErrorType(input.error, input.errorType),
    confidence: input.confidence ?? 0.85,
    source: input.source,
    rowNumber: input.rowNumber,
    raw: input.raw,
  };

  pair.validationIssues = validatePair(pair);
  return pair;
}

export function extractPairsFromRows(
  rows: Record<string, string>[],
  headers: string[],
  mapping: ColumnMapping,
  source: string
): TrainingPair[] {
  const errorColumn = resolveColumn(headers, mapping.errorColumn);
  const suggestionColumn = resolveColumn(headers, mapping.suggestionColumn);
  const typeColumn = resolveColumn(headers, mapping.typeColumn);
  const severityColumn = resolveColumn(headers, mapping.severityColumn);
  const categoryColumn = resolveColumn(headers, mapping.categoryColumn);

  if (!errorColumn || !suggestionColumn) {
    return [];
  }

  return rows
    .map((row, index) =>
      makePair({
        error: row[errorColumn] || "",
        suggestion: row[suggestionColumn] || "",
        errorType: typeColumn ? row[typeColumn] : undefined,
        severity: severityColumn ? row[severityColumn] : undefined,
        category: categoryColumn ? row[categoryColumn] : undefined,
        source,
        rowNumber: index + 2,
        raw: row,
      })
    )
    .filter((pair) => pair.error || pair.suggestion);
}
