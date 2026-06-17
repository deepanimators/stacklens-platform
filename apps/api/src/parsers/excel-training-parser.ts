import * as XLSX from "xlsx";
import {
  ColumnMapping,
  StructuredParseResult,
  columnLabel,
  detectColumnMapping,
  extractPairsFromRows,
} from "./training-parser-types.js";

export class ExcelTrainingParser {
  parse(buffer: Buffer, fileName: string): StructuredParseResult {
    const workbook = XLSX.read(buffer, { type: "buffer", cellDates: false });
    const sheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[sheetName];
    const matrix = XLSX.utils.sheet_to_json<any[]>(sheet, {
      header: 1,
      defval: "",
      blankrows: false,
    });

    const headerRowIndex = matrix.findIndex((row) =>
      row.filter((cell) => String(cell).trim().length > 0).length >= 2
    );
    if (headerRowIndex < 0) {
      return {
        kind: "structured",
        headers: [],
        rows: [],
        previewRows: [],
        suggestedMapping: {},
        pairs: [],
      };
    }

    const headerRow = headerRowIndex >= 0 ? matrix[headerRowIndex] : [];
    const headers = headerRow.map((header, index) => {
      const value = String(header || "").trim();
      return value || columnLabel(index);
    });

    const rows = matrix.slice(headerRowIndex + 1).map((row) => {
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
}
