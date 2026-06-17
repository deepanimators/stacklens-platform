/**
 * Excel RAG Training Data Seed Script
 *
 * Reads Error Transactional Logs Excel file and inserts rows that have
 * Error Suggestions into error_logs + ai_analysis_results.
 *
 * Idempotent — skips rows whose message already exists for rag-training-excel.log.
 *
 * Run: npx tsx apps/api/src/database/seed-excel-training.ts
 */

import 'dotenv/config';
import { db } from './db.js';
import {
  logFiles,
  errorLogs,
  type InsertLogFile,
} from '@shared/postgres-schema';
import { eq, sql } from 'drizzle-orm';
import path from 'path';
import { fileURLToPath } from 'url';
import * as XLSX from 'xlsx';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const EXCEL_PATH = path.resolve(
  __dirname,
  '../../../../attached_assets/Error Transactional Logs_With Some Error Suggestions_1752467209697.xlsx'
);

const TRAINING_FILENAME = 'rag-training-excel.log';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function inferErrorType(message: string): string {
  const m = message.toLowerCase();
  if (m.includes('orderready') || m.includes('orb')) return 'IO Error';
  if (m.includes('auth') || m.includes('401') || m.includes('403') || m.includes('unauthorized') || m.includes('forbidden')) return 'Authentication Error';
  if (m.includes('network') || m.includes('timeout') || m.includes('socket') || m.includes('connection')) return 'Network Error';
  if (m.includes('null') || m.includes('undefined') || m.includes('object reference')) return 'Runtime Error';
  return 'Application Error';
}

function extractRootCause(message: string): string {
  // Strip timestamp prefix like "2025-05-09/11:10:35.271/EDT "
  let s = message.replace(/^\d{4}-\d{2}-\d{2}\/[\d:.]+\/\w+\s+/, '');
  // Strip log level
  s = s.replace(/^(ERROR|WARN|INFO|DEBUG)\s+/, '');
  // Take part after last "] - "
  const idx = s.lastIndexOf('] - ');
  if (idx !== -1) {
    s = s.substring(idx + 4).trim();
  }
  return s.length > 0 ? s : `Log entry: ${message.substring(0, 120)}`;
}

function parseResolutionSteps(raw: string): string[] {
  if (!raw || !raw.trim()) return [];
  // Split by numbered prefixes like "1. ", "2. " etc.
  const steps = raw
    .split(/\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0);

  // If multi-line with numbered prefixes, return as-is after trimming
  // If single block, try splitting on numbered pattern
  if (steps.length === 1) {
    const split = raw.split(/(?=\d+\.\s)/);
    return split.map(s => s.trim()).filter(s => s.length > 0);
  }

  // Merge continuation lines into numbered steps
  const merged: string[] = [];
  for (const line of steps) {
    if (/^\d+\.\s/.test(line)) {
      merged.push(line);
    } else if (merged.length > 0) {
      merged[merged.length - 1] += ' ' + line;
    } else {
      merged.push(line);
    }
  }
  return merged.filter(s => s.length > 0);
}

// ---------------------------------------------------------------------------
// Main seed function
// ---------------------------------------------------------------------------

export async function seedExcelTrainingData(): Promise<void> {
  console.log('Reading Excel file:', EXCEL_PATH);

  const workbook = XLSX.readFile(EXCEL_PATH);
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });

  console.log(`Found ${rows.length} rows in sheet "${sheetName}"`);

  // Filter rows that have Error Suggestions
  const actionableRows = rows.filter(row => {
    const suggestions = String(row['Error Suggestions'] ?? '').trim();
    return suggestions.length > 0;
  });

  console.log(`Rows with Error Suggestions: ${actionableRows.length}`);

  // Create or reuse the training log file record
  let trainingFileId: number;

  const existingFile = await db
    .select({ id: logFiles.id })
    .from(logFiles)
    .where(eq(logFiles.filename, TRAINING_FILENAME))
    .limit(1);

  if (existingFile.length > 0) {
    trainingFileId = existingFile[0].id;
    console.log(`Training log file already exists (id=${trainingFileId})`);
  } else {
    const highCount = actionableRows.filter(r => String(r['severity'] ?? '').toLowerCase() === 'high').length;
    const medCount  = actionableRows.filter(r => String(r['severity'] ?? '').toLowerCase() === 'medium').length;

    const logFileInsert: InsertLogFile = {
      filename: TRAINING_FILENAME,
      originalName: 'RAG Training Data - Excel Error Logs',
      fileType: 'training',
      fileSize: 0,
      mimeType: 'text/plain',
      status: 'completed',
      totalErrors: actionableRows.length,
      highErrors: highCount,
      mediumErrors: medCount,
    };

    const inserted = await db
      .insert(logFiles)
      .values(logFileInsert)
      .returning({ id: logFiles.id });
    trainingFileId = inserted[0].id;
    console.log(`Created training log file (id=${trainingFileId})`);
  }

  let inserted = 0;
  let skipped = 0;
  let lineNumber = 1;

  for (const row of actionableRows) {
    const rawMessage   = String(row['message'] ?? '').trim();
    const rawSeverity  = String(row['severity'] ?? 'medium').trim().toLowerCase();
    const rawSuggestions = String(row['Error Suggestions'] ?? '').trim();

    if (!rawMessage) {
      skipped++;
      continue;
    }

    // Idempotency check
    const existing = await db
      .select({ id: errorLogs.id })
      .from(errorLogs)
      .where(
        sql`${errorLogs.fileId} = ${trainingFileId} AND ${errorLogs.message} = ${rawMessage}`
      )
      .limit(1);

    if (existing.length > 0) {
      skipped++;
      continue;
    }

    const errorType      = inferErrorType(rawMessage);
    const rootCause      = extractRootCause(rawMessage);
    const resolutionSteps = parseResolutionSteps(rawSuggestions);

    // Parse timestamp from row if available, else use now
    let rowTimestamp: Date = new Date();
    if (row['timestamp']) {
      const parsed = new Date(String(row['timestamp']));
      if (!isNaN(parsed.getTime())) rowTimestamp = parsed;
    }

    const errorLogResult = await db.execute(sql`
      INSERT INTO error_logs (
        file_id,
        line_number,
        timestamp,
        severity,
        error_type,
        message,
        full_text,
        pattern,
        resolved,
        ai_suggestion,
        ml_prediction
      ) VALUES (
        ${trainingFileId},
        ${lineNumber},
        ${rowTimestamp},
        ${rawSeverity},
        ${errorType},
        ${rawMessage},
        ${rawMessage},
        ${null},
        ${true},
        ${null},
        ${null}
      )
      RETURNING id
    `);

    const errorLogId = Number((errorLogResult as unknown as { rows?: Array<{ id: number }> }).rows?.[0]?.id);

    await db.execute(sql`
      INSERT INTO ai_analysis_results (
        error_log_id,
        root_cause_analysis,
        resolution_steps,
        prevention_measures,
        ai_confidence_score
      ) VALUES (
        ${errorLogId},
        ${rootCause},
        ${JSON.stringify(resolutionSteps)},
        ${JSON.stringify([])},
        ${0.82}
      )
    `);

    inserted++;
    lineNumber++;
    console.log(`  [${errorType}/${rawSeverity}] ${rawMessage.substring(0, 80)}`);
  }

  console.log('');
  console.log('================================================');
  console.log('Excel RAG training seed complete');
  console.log(`  Inserted: ${inserted} entries`);
  console.log(`  Skipped:  ${skipped} (no suggestions or already existed)`);
  console.log('================================================');
}

seedExcelTrainingData()
  .then(() => process.exit(0))
  .catch(err => {
    console.error('Excel training seed failed:', err);
    process.exit(1);
  });
