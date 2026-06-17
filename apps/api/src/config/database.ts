import { drizzle } from 'drizzle-orm/better-sqlite3';
import Database from 'better-sqlite3';
import * as schema from '@shared/sqlite-schema';
import { config } from 'dotenv';
import path from 'path';
import fs from 'fs';

config();

// Check if running in test mode
const isTestEnv = process.env.NODE_ENV === 'test' || process.env.PLAYWRIGHT_TEST === '1';

// Determine which SQLite database path to use.
// IMPORTANT: DATABASE_URL is the PostgreSQL/Supabase connection string used by
// apps/api/src/database/db.ts (drizzle/node-postgres). This file (config/database.ts)
// manages the local SQLite store for analytics & realtime AI data and must NEVER
// receive the PostgreSQL URL. Use SQLITE_URL for this connection.
const getSQLitePath = () => {
  if (isTestEnv && process.env.TEST_DATABASE_URL) {
    console.log('📋 Using test SQLite database:', process.env.TEST_DATABASE_URL);
    return process.env.TEST_DATABASE_URL.replace(/^file:/, '');
  }

  // SQLITE_URL is the dedicated env var for SQLite storage
  if (process.env.SQLITE_URL) {
    return process.env.SQLITE_URL.replace(/^file:/, '');
  }

  // Guard: never use a PostgreSQL URL as a SQLite file path
  const dbUrl = process.env.DATABASE_URL || '';
  if (dbUrl.startsWith('postgresql://') || dbUrl.startsWith('postgres://')) {
    console.warn('⚠️  DATABASE_URL is a PostgreSQL URL – using default SQLite fallback path');
    return './data/database/stacklens.db';
  }

  // Fall back to DATABASE_URL only when it looks like a file path
  if (dbUrl) {
    return dbUrl.replace(/^file:/, '');
  }

  return './data/database/stacklens.db';
};

const dbPath = getSQLitePath();

// Ensure directory exists
const dbDir = path.dirname(dbPath);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
  console.log('📁 Created database directory:', dbDir);
}

// Create the SQLite connection
const sqlite = new Database(dbPath);

// Enable foreign keys
sqlite.pragma('foreign_keys = ON');

// Create the database instance
export const db = drizzle(sqlite, { schema });
export { sqlite };

// Log which database is being used
console.log(`🗄️  Database initialized: ${dbPath} (${isTestEnv ? 'TEST' : 'PRODUCTION'} mode)`);
