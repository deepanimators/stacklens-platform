import { Router, Request, Response } from 'express';
import { exec } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { google } from 'googleapis';

const execAsync = promisify(exec);
const databaseRouter = Router();

// -------------------------
// Config
// -------------------------
const BACKUP_DIR = process.env.BACKUP_DIR || '/opt/stacklens/backups';
const PG_HOST = 'localhost';
const PG_PORT = '5432';
const PG_USER = 'stacklens';
const PG_DB = 'stacklens';
const PGPASSWORD = 'YIU1G1zP05a3i';
const DB_CONTAINER = process.env.DB_CONTAINER || 'stacklens-postgres-1';

// Google Drive config - set these in .env
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || "https://stacklens.app/api/database/google/callback";
console.log(`[DEBUG] Google Redirect URI initialized as: ${GOOGLE_REDIRECT_URI}`);
const GOOGLE_DRIVE_FOLDER_ID = process.env.GOOGLE_DRIVE_FOLDER_ID || ''; // Optional: specific folder in Drive

// File upload for restore
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
      cb(null, BACKUP_DIR);
    },
    filename: (_req, _file, cb) => {
      cb(null, `restore-${Date.now()}.sql`);
    }
  }),
  fileFilter: (_req, file, cb) => {
    if (file.originalname.endsWith('.sql') || file.mimetype === 'application/sql' || file.mimetype === 'text/plain') {
      cb(null, true);
    } else {
      cb(new Error('Only .sql files are allowed'));
    }
  },
  limits: { fileSize: 500 * 1024 * 1024 } // 500MB max
});

// -------------------------
// OAuth2 Client
// -------------------------
function getOAuth2Client(tokens?: any) {
  const oauth2Client = new google.auth.OAuth2(
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    GOOGLE_REDIRECT_URI
  );
  if (tokens) oauth2Client.setCredentials(tokens);
  return oauth2Client;
}

// In-memory token store (in production, store securely in DB or session)
let storedTokens: any = null;

function getGoogleDriveClient() {
  if (!storedTokens) throw new Error('Google Drive not authenticated. Please connect Google Drive first.');
  const auth = getOAuth2Client(storedTokens);
  return google.drive({ version: 'v3', auth });
}

// -------------------------
// Helper: ensure backup dir
// -------------------------
async function ensureBackupDir() {
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }
}

// -------------------------
// GET /api/database/status
// Returns DB connection status and backup info
// -------------------------
databaseRouter.get('/status', async (_req: Request, res: Response) => {
  try {
    const env = { ...process.env, PGPASSWORD };
    const { stdout } = await execAsync(
      `docker exec ${DB_CONTAINER} psql -U ${PG_USER} -d ${PG_DB} -c "SELECT pg_size_pretty(pg_database_size('${PG_DB}')) as db_size, NOW() as current_time;"`,
      { env }
    );
    const sizeMatch = stdout.match(/\s+(\d+[\w\s]+)\s*\|/);
    const dbSize = sizeMatch ? sizeMatch[1].trim() : 'Unknown';

    // List local backups
    await ensureBackupDir();
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.endsWith('.sql'))
      .map(f => {
        const stat = fs.statSync(path.join(BACKUP_DIR, f));
        return {
          filename: f,
          size: stat.size,
          sizeFormatted: formatBytes(stat.size),
          createdAt: stat.mtime.toISOString(),
          path: path.join(BACKUP_DIR, f)
        };
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    res.json({
      success: true,
      data: {
        database: { name: PG_DB, host: PG_HOST, port: PG_PORT, size: dbSize },
        localBackups: files,
        googleDriveConnected: !!storedTokens,
        backupDirectory: BACKUP_DIR
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// -------------------------
// POST /api/database/backup
// Runs pg_dump and saves to EC2
// -------------------------
databaseRouter.post('/backup', async (_req: Request, res: Response) => {
  try {
    await ensureBackupDir();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `stacklens-backup-${timestamp}.sql`;
    const filePath = path.join(BACKUP_DIR, filename);

    console.log(`🗄️ Starting database backup to ${filePath}...`);

    // Run pg_dump inside the postgres Docker container
    const dumpCmd = `docker exec ${DB_CONTAINER} pg_dump -U ${PG_USER} --no-password ${PG_DB} > ${filePath}`;
    await execAsync(dumpCmd, { env: { ...process.env, PGPASSWORD } });

    const stat = fs.statSync(filePath);
    console.log(`✅ Backup created: ${filename} (${formatBytes(stat.size)})`);

    res.json({
      success: true,
      data: {
        filename,
        path: filePath,
        size: stat.size,
        sizeFormatted: formatBytes(stat.size),
        createdAt: new Date().toISOString(),
        message: 'Backup created successfully on EC2 server'
      }
    });
  } catch (error: any) {
    console.error('❌ Backup failed:', error);
    res.status(500).json({ success: false, error: `Backup failed: ${error.message}` });
  }
});

// -------------------------
// GET /api/database/download/:filename
// Downloads a backup file
// -------------------------
databaseRouter.get('/download/:filename', async (req: Request, res: Response) => {
  try {
    const { filename } = req.params;
    // Sanitize filename to prevent path traversal
    const safeName = path.basename(filename);
    const filePath = path.join(BACKUP_DIR, safeName);

    if (!fs.existsSync(filePath) || !safeName.endsWith('.sql')) {
      return res.status(404).json({ success: false, error: 'Backup file not found' });
    }

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('Content-Length', fs.statSync(filePath).size);

    const readStream = fs.createReadStream(filePath);
    readStream.pipe(res);
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// -------------------------
// DELETE /api/database/backup/:filename
// Deletes a local backup
// -------------------------
databaseRouter.delete('/backup/:filename', async (req: Request, res: Response) => {
  try {
    const safeName = path.basename(req.params.filename);
    const filePath = path.join(BACKUP_DIR, safeName);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ success: false, error: 'File not found' });
    }

    fs.unlinkSync(filePath);
    res.json({ success: true, message: `Backup "${safeName}" deleted.` });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// -------------------------
// POST /api/database/restore/upload
// Restores from uploaded SQL file
// -------------------------
databaseRouter.post('/restore/upload', upload.single('sqlFile'), async (req: Request, res: Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No SQL file uploaded' });
    }

    const filePath = req.file.path;
    console.log(`🔄 Starting database restore from ${filePath}...`);
    await restoreFromFile(filePath);
    res.json({ success: true, message: `Database restored successfully from ${req.file.originalname}` });
  } catch (error: any) {
    console.error('❌ Restore failed:', error);
    res.status(500).json({ success: false, error: `Restore failed: ${error.message}` });
  }
});

// -------------------------
// POST /api/database/restore/local
// Restores from a file already on EC2
// -------------------------
databaseRouter.post('/restore/local', async (req: Request, res: Response) => {
  try {
    const { filename } = req.body;
    if (!filename) return res.status(400).json({ success: false, error: 'filename is required' });

    const safeName = path.basename(filename);
    const filePath = path.join(BACKUP_DIR, safeName);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ success: false, error: 'Backup file not found on server' });
    }

    console.log(`🔄 Starting database restore from local file ${filePath}...`);
    await restoreFromFile(filePath);
    res.json({ success: true, message: `Database restored successfully from ${safeName}` });
  } catch (error: any) {
    res.status(500).json({ success: false, error: `Restore failed: ${error.message}` });
  }
});

// -------------------------
// Helper: run psql restore
// -------------------------
async function restoreFromFile(filePath: string) {
  const env = { ...process.env, PGPASSWORD };
  // Copy file into the docker container and restore
  const containerPath = `/tmp/restore-${Date.now()}.sql`;
  await execAsync(`docker cp "${filePath}" ${DB_CONTAINER}:${containerPath}`, { env });
  await execAsync(
    `docker exec ${DB_CONTAINER} psql -U ${PG_USER} -d ${PG_DB} -f ${containerPath}`,
    { env, maxBuffer: 200 * 1024 * 1024 }
  );
  // Clean up temp file in container
  await execAsync(`docker exec ${DB_CONTAINER} rm -f ${containerPath}`, { env }).catch(() => { });
  console.log('✅ Database restore completed');
}

// -------------------------
// Google Drive OAuth
// -------------------------

// GET /api/database/google/auth-url
// Returns the Google OAuth URL for user to visit
databaseRouter.get('/google/auth-url', (_req: Request, res: Response) => {
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
    return res.status(503).json({
      success: false,
      error: 'Google Drive integration not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env',
      configRequired: true
    });
  }

  const oauth2Client = getOAuth2Client();
  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: [
      'https://www.googleapis.com/auth/drive.file',
      'https://www.googleapis.com/auth/drive.appdata',
    ]
  });

  res.json({ success: true, authUrl });
});

// GET /api/database/google/callback
// Handles OAuth redirect from Google
databaseRouter.get('/google/callback', async (req: Request, res: Response) => {
  try {
    const { code } = req.query;
    if (!code) return res.status(400).send('Missing authorization code');

    const oauth2Client = getOAuth2Client();
    const { tokens } = await oauth2Client.getToken(code as string);
    storedTokens = tokens;

    console.log('✅ Google Drive authorised successfully');
    // Close popup / redirect to settings
    res.send(`<html><body><script>window.close();window.opener && window.opener.postMessage('google-drive-connected','*');</script><p>Google Drive connected! You may close this window.</p></body></html>`);
  } catch (error: any) {
    res.status(500).send(`Authorization failed: ${error.message}`);
  }
});

// GET /api/database/google/status
databaseRouter.get('/google/status', (_req: Request, res: Response) => {
  res.json({
    success: true,
    connected: !!storedTokens,
    configured: !!(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET)
  });
});

// POST /api/database/google/disconnect
databaseRouter.post('/google/disconnect', (_req: Request, res: Response) => {
  storedTokens = null;
  res.json({ success: true, message: 'Google Drive disconnected' });
});

// -------------------------
// POST /api/database/backup/drive
// Create backup and upload to Google Drive
// -------------------------
databaseRouter.post('/backup/drive', async (_req: Request, res: Response) => {
  try {
    await ensureBackupDir();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `stacklens-backup-${timestamp}.sql`;
    const filePath = path.join(BACKUP_DIR, filename);

    console.log(`🗄️ Creating backup for Google Drive upload...`);
    const dumpCmd = `docker exec ${DB_CONTAINER} pg_dump -U ${PG_USER} --no-password ${PG_DB} > ${filePath}`;
    await execAsync(dumpCmd, { env: { ...process.env, PGPASSWORD } });

    const stat = fs.statSync(filePath);
    console.log(`📤 Uploading ${filename} (${formatBytes(stat.size)}) to Google Drive...`);

    const drive = getGoogleDriveClient();
    const fileMetadata: any = {
      name: filename,
      mimeType: 'application/sql',
    };
    if (GOOGLE_DRIVE_FOLDER_ID) fileMetadata.parents = [GOOGLE_DRIVE_FOLDER_ID];

    const media = {
      mimeType: 'application/octet-stream',
      body: fs.createReadStream(filePath),
    };

    const driveResponse = await drive.files.create({
      requestBody: fileMetadata,
      media,
      fields: 'id, name, webViewLink, size'
    });

    console.log('✅ Backup uploaded to Google Drive:', driveResponse.data.id);

    res.json({
      success: true,
      data: {
        filename,
        localPath: filePath,
        sizeFormatted: formatBytes(stat.size),
        driveFileId: driveResponse.data.id,
        driveFileName: driveResponse.data.name,
        driveLink: driveResponse.data.webViewLink,
        createdAt: new Date().toISOString()
      }
    });
  } catch (error: any) {
    console.error('❌ Drive backup failed:', error);
    res.status(500).json({ success: false, error: `Drive backup failed: ${error.message}` });
  }
});

// -------------------------
// GET /api/database/google/files
// List SQL backup files from Google Drive
// -------------------------
databaseRouter.get('/google/files', async (_req: Request, res: Response) => {
  try {
    const drive = getGoogleDriveClient();
    const query = GOOGLE_DRIVE_FOLDER_ID
      ? `'${GOOGLE_DRIVE_FOLDER_ID}' in parents and name contains 'stacklens-backup' and trashed=false`
      : `name contains 'stacklens-backup' and trashed=false`;

    const response = await drive.files.list({
      q: query,
      fields: 'files(id, name, size, createdTime, webViewLink)',
      orderBy: 'createdTime desc',
      pageSize: 50
    });

    const files = (response.data.files || []).map(f => ({
      id: f.id,
      name: f.name,
      size: parseInt(f.size || '0'),
      sizeFormatted: formatBytes(parseInt(f.size || '0')),
      createdAt: f.createdTime,
      driveLink: f.webViewLink
    }));

    res.json({ success: true, data: files });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// -------------------------
// POST /api/database/restore/drive
// Restore database from a Google Drive file
// -------------------------
databaseRouter.post('/restore/drive', async (req: Request, res: Response) => {
  try {
    const { fileId, fileName } = req.body;
    if (!fileId) return res.status(400).json({ success: false, error: 'fileId is required' });

    const drive = getGoogleDriveClient();
    await ensureBackupDir();

    const localPath = path.join(BACKUP_DIR, `drive-restore-${Date.now()}.sql`);
    const dest = fs.createWriteStream(localPath);

    console.log(`📥 Downloading ${fileName || fileId} from Google Drive...`);

    const response = await drive.files.get(
      { fileId, alt: 'media' },
      { responseType: 'stream' }
    );

    await new Promise<void>((resolve, reject) => {
      (response.data as any)
        .on('end', resolve)
        .on('error', reject)
        .pipe(dest);
    });

    console.log(`🔄 Restoring database from Drive file...`);
    await restoreFromFile(localPath);

    // Clean up temp file
    fs.unlink(localPath, () => { });

    res.json({
      success: true,
      message: `Database restored successfully from Google Drive file "${fileName || fileId}"`
    });
  } catch (error: any) {
    console.error('❌ Drive restore failed:', error);
    res.status(500).json({ success: false, error: `Drive restore failed: ${error.message}` });
  }
});

// -------------------------
// Utility
// -------------------------
function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

export default databaseRouter;
