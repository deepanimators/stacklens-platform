import { parse } from "csv-parse/sync";
import {
  ColumnMapping,
  StructuredParseResult,
  columnLabel,
  detectColumnMapping,
  extractPairsFromRows,
} from "./training-parser-types.js";

const DELIMITERS = [",", "\t", ";", "|"];

export class CSVTrainingParser {
  parse(buffer: Buffer, fileName: string): StructuredParseResult {
    const content = buffer.toString("utf8");
    const delimiter = this.sniffDelimiter(content);
    const matrix = parse(content, {
      bom: true,
      delimiter,
      relax_column_count: true,
      relax_quotes: true,
      skip_empty_lines: true,
      trim: true,
    }) as string[][];

    const headerRow = matrix[0] || [];
    if (headerRow.length === 0) {
      return {
        kind: "structured",
        headers: [],
        rows: [],
        previewRows: [],
        suggestedMapping: {},
        pairs: [],
      };
    }

    const headers = headerRow.map((header, index) => {
      const value = String(header || "").trim();
      return value || columnLabel(index);
    });

    const rows = matrix.slice(1).map((row) => {
      const record: Record<string, string> = {};
      headers.forEach((header, index) => {
        record[header] = String(row[index] ?? "").trim();
      });
      return record;
    }).filter((row) => Object.values(row).some(Boolean));

    const suggestedMapping = detectColumnMapping(headers);
    const pairs =
      suggestedMapping.errorColumn && suggestedMapping.suggestionColumn
        ? extractPairsFromRows(rows, headers, suggestedMapping as ColumnMapping, fileName)
        : [];

    return {
      kind: "structured",
      headers,
      rows,
      previewRows: rows.slice(0, 5),
      suggestedMapping,
      pairs,
    };
  }

  private sniffDelimiter(content: string): string {
    const sample = content.split(/\r?\n/).slice(0, 5).join("\n");
    return DELIMITERS
      .map((delimiter) => ({
        delimiter,
        count: sample.split(delimiter).length - 1,
      }))
      .sort((a, b) => b.count - a.count)[0]?.delimiter || ",";
  }
}
