/**
 * RAG Training Data Seed Script
 *
 * Seeds error_logs + ai_analysis_results with curated POS/Kiosk knowledge
 * so the PgRagSuggestor returns system-specific suggestions instead of generic ones.
 *
 * Run: npx tsx apps/api/src/database/seed-rag-training.ts
 */

import 'dotenv/config';
import { db } from './db.js';
import {
  logFiles,
  errorLogs,
  type InsertLogFile,
} from '@shared/postgres-schema';
import { eq, sql } from 'drizzle-orm';

interface TrainingEntry {
  message: string;
  fullText: string;
  errorType: string;
  severity: string;
  storeNumber?: string;
  kioskNumber?: string;
  rootCauseAnalysis: string;
  howCaused?: string;
  resolutionSteps: string[];
  preventionMeasures: string[];
  codeSnippet?: string;
  confidence: number;
}

const TRAINING_DATA: TrainingEntry[] = [
  // ── Simphony 401 Unauthorized ──────────────────────────────────────────────
  {
    message: 'Simphony connection status response: {"status":401,"statusInfo":{"statusCode":401,"reasonPhrase":"Unauthorized"}}',
    fullText:
      '2026-05-13/15:45:52.100/CDT  INFO MicrosSimphonyV2PosOrderpoint:219:[thcheck]: - Simphony connection status response: {"length":-1,"status":401,"statusInfo":{"family":"CLIENT_ERROR","statusCode":401,"reasonPhrase":"Unauthorized"}}',
    errorType: 'Authentication Error',
    severity: 'high',
    storeNumber: 'PLK-15865',
    kioskNumber: 'K1',
    rootCauseAnalysis:
      'The Oracle Simphony POS API returned HTTP 401 Unauthorized. This indicates that the authentication credentials provided in the request are either missing, invalid, or have expired. The system cannot establish a secure session with the POS server.',
    howCaused: 'HTTP 401 errors occur when the request lacks valid authentication credentials for the target resource. In Simphony, this usually means the API user/password or the generated session token is invalid or the account is locked.',
    resolutionSteps: [
      'Check the POS configuration file for correct API credentials (user/password)',
      'Verify if the Simphony API service account is active and not locked in Simphony Admin',
      'Check if the authentication token generation service is running and reachable',
      'Manually trigger a token refresh by restarting the webservice: sudo systemctl restart tomcat7',
      'If credentials are correct but 401 persists, contact the Simphony Admin to rotate API keys',
    ],
    preventionMeasures: [
      'Implement automated token refresh logic before expiration',
      'Monitor for multiple 401 errors in a row to detect credential issues early',
      'Schedule periodic API account health checks in Simphony Admin',
    ],
    codeSnippet: `# Update credentials in POS config
vi /opt/kiosk/webservice/config/pos-config.properties
# simphony.api.user=<user>
# simphony.api.password=<password>

# Restart tomcat to pick up changes and refresh token
sudo systemctl restart tomcat7

# Monitor for successful re-auth (expect 200 within 60s)
tail -f /opt/kiosk/logs/webservice.log | grep -E "401|403|200|Connection Status"`,
    confidence: 0.88,
  },

  // ── Simphony 403 Forbidden ─────────────────────────────────────────────────
  {
    message: 'Simphony connection status response: {"status":403,"statusInfo":{"statusCode":403,"reasonPhrase":"Forbidden"}}',
    fullText:
      '2026-05-13/15:45:56.100/CDT  INFO MicrosSimphonyV2PosOrderpoint:219:[thcheck]: - Simphony connection status response: {"length":-1,"status":403,"statusInfo":{"family":"CLIENT_ERROR","statusCode":403,"reasonPhrase":"Forbidden"}}',
    errorType: 'IO',
    severity: 'medium',
    storeNumber: 'PLK-15865',
    kioskNumber: 'K1',
    rootCauseAnalysis:
      'The Oracle Simphony connection status response returned an HTTP 403 Forbidden status code, indicating that the server understood the request but refuses to authorize it. This is likely due to an invalid or expired authentication token, insufficient API permissions for the service account, IP whitelist restriction on the Oracle Simphony server blocking the kiosk IP, or a configuration change on the Simphony side.',
    howCaused: 'The HTTP 403 Forbidden error indicates that the server is refusing to authorize the request, often due to authentication or authorization issues. This error can occur when the API credentials are incorrect or expired, the service account lacks the necessary permissions, or the Oracle Simphony server has an IP whitelist that does not include the kiosk IP. It can also be caused by a configuration change on the Simphony server side.',
    resolutionSteps: [
      'Verify API credentials and authentication tokens are correct and not expired in the webservice config',
      'Check Simphony Admin console to confirm the service account has the required API permissions',
      'Validate endpoint configuration — contact the onsite tech or store manager to confirm Oracle Simphony server details',
      'Confirm network/IP accessibility: run telnet <POS_IP> <PORT> to verify TCP connection succeeds',
      'Check if the Oracle Simphony server has an IP whitelist and ensure the kiosk IP is included',
      'Update the correct API credentials in the system configuration file',
      'Restart tomcat7 after credential update: sudo systemctl restart tomcat7',
      'After restart, verify the menu loads correctly in the kiosk UI and place a test order to confirm resolution',
    ],
    preventionMeasures: [
      'Regularly rotate and validate Oracle Simphony API credentials on a scheduled basis',
      'Document IP whitelist requirements for Simphony API access and review after network changes',
      'Monitor 403 error rate in logs — a sudden spike indicates a server-side change',
      'Use monitoring alerts to notify on-call when 403 errors exceed 2 in 5 minutes',
    ],
    codeSnippet: `sudo systemctl restart tomcat7`,
    confidence: 0.95,
  },

  // ── Simphony 404 Not Found ─────────────────────────────────────────────────
  {
    message: 'Simphony connection status response: {"status":404,"statusInfo":{"statusCode":404,"reasonPhrase":"Not Found"}}',
    fullText:
      '2026-05-13/18:47:24.615/CDT  INFO MicrosSimphonyV2PosOrderpoint:219:[thcheck]: - Simphony connection status response: {"length":-1,"status":404,"metadata":{"Content-Type":["application/problem+json; charset=utf-8"]},"statusInfo":{"family":"CLIENT_ERROR","statusCode":404,"reasonPhrase":"Not Found"}}',
    errorType: 'IO',
    severity: 'medium',
    storeNumber: 'PLK-15865',
    kioskNumber: 'K1',
    rootCauseAnalysis:
      'Oracle Simphony POS API returned HTTP 404 Not Found for the connection status health check. The server is reachable but the requested endpoint path does not exist. Caused by incorrect endpoint URL configuration, wrong Simphony API version mismatch, or the Simphony server was upgraded and the API path changed.',
    howCaused: 'HTTP 404 Not Found indicates that the server could not find the requested resource. In the context of the Simphony API, this usually means the URL endpoint is malformed, pointing to a non-existent version, or the API service is not correctly mapped on the POS server.',
    resolutionSteps: [
      'Verify the Simphony endpoint URL in the POS configuration matches the active Simphony server URL',
      'Confirm the correct Oracle Simphony V2 API version is configured — check server version in Simphony Admin',
      'Check Simphony server logs to identify the currently active API endpoints',
      'Contact the onsite tech or store manager to validate current Simphony server configuration and version',
      'Confirm the API resource path in the request matches the current Simphony API documentation for this version',
      'Update the endpoint URL in the webservice configuration if the server was upgraded or migrated',
      'Restart tomcat7 after configuration update: sudo systemctl restart tomcat7',
      'Verify the connection status returns 200 after restart and confirm menu is accessible',
    ],
    preventionMeasures: [
      'Document the Simphony server version and compatible API paths for each store deployment',
      'Test API connectivity after any Simphony server upgrades before go-live',
      'Use endpoint validation in the health check to detect path changes early',
      'Alert on sustained 404 errors — indicates a configuration drift',
    ],
    codeSnippet: `# Verify the configured Simphony endpoint URL
grep -i "simphony.endpoint\|simphony.url\|pos.url" /opt/kiosk/webservice/config/pos-config.properties

# Test the endpoint path directly (replace with actual host/path)
curl -v http://<SIMPHONY_HOST>:<PORT>/api/v2/connection/status

# Update endpoint if server was upgraded or migrated
vi /opt/kiosk/webservice/config/pos-config.properties
# Set: simphony.api.base.url=http://<correct_host>:<port>

# Restart after config change
sudo systemctl restart tomcat7`,
    confidence: 0.91,
  },

  // ── Simphony Socket Timeout ────────────────────────────────────────────────
  {
    message: 'Exception occurred during health check. Cause: java.net.SocketTimeoutException: connect timed out',
    fullText:
      '2026-05-13/00:11:23.361/CDT ERROR MicrosSimphonyV2PosOrderpoint:222:[thcheck]: - Exception occurred during health check. Cause: java.net.SocketTimeoutException: connect timed out',
    errorType: 'Network Error',
    severity: 'high',
    storeNumber: 'PLK-15865',
    kioskNumber: 'K1',
    rootCauseAnalysis:
      'Network connection to the Simphony POS server timed out during the health check. The TCP connection could not be established within the configured timeout window. Caused by: Simphony server is down or restarting, network route is blocked (firewall), high network latency, or the POS hardware is unreachable.',
    howCaused: 'SocketTimeoutException occurs when the system waits for a response or a connection for longer than the specified timeout period without receiving any data. This usually indicates network-layer blocking, server-side hangs, or physical disconnection.',
    resolutionSteps: [
      'Check network connectivity between the kiosk/webservice and the Simphony POS server',
      'Verify the Simphony server is running — check server status in the store',
      'Use telnet <POS_IP> <PORT> from the kiosk to test basic TCP connectivity to Simphony',
      'Check firewall rules between the kiosk network segment and the POS server',
      'Ping the Simphony server IP to verify network-layer reachability',
      'Check if Simphony server had a restart or maintenance window around the error time',
      'Restart the webservice (tomcat7) to reset connection state: sudo systemctl restart tomcat7',
      'If network is confirmed down, escalate to the store network team or ISP',
    ],
    preventionMeasures: [
      'Implement connection pooling with retry logic and exponential backoff',
      'Monitor network latency to POS server — alert when RTT exceeds 500ms',
      'Set appropriate timeout values based on actual network conditions (recommend 30s)',
      'Use network monitoring to detect POS server downtime proactively',
    ],
    codeSnippet: `# Test TCP connectivity to Simphony POS server
telnet <POS_SERVER_IP> <POS_PORT>

# Basic network reachability
ping -c 4 <POS_SERVER_IP>

# Check socket timeout setting in config (milliseconds)
grep -i "socket.timeout\|connect.timeout" /opt/kiosk/webservice/config/pos-config.properties
# Recommended: simphony.socket.timeout.ms=30000

# Restart webservice after confirming network is OK
sudo systemctl restart tomcat7

# Monitor connection attempts after restart
tail -f /opt/kiosk/logs/webservice.log | grep -E "health check|timed out|200"`,
    confidence: 0.89,
  },

  // ── Kiosk Printer OpenPort Failed ─────────────────────────────────────────
  {
    message: 'Printer=The native OpenPort function failed.',
    fullText:
      '2026-05-14/10:31:22.010/PDT  INFO KioskStatusChangeMonitor:58:[hread-1]: - Latest Status: Printer=The native OpenPort function failed., PayTerminal=Device not initialized, Browser=Kiosk application not responding, POS=OK, Scanner=Disconnected, KioskLicense=OK, ServerCommunication=OK',
    errorType: 'Hardware Error',
    severity: 'high',
    storeNumber: 'PLK-13831',
    kioskNumber: 'K2',
    rootCauseAnalysis:
      'Kiosk receipt printer port cannot be opened. The native printer driver (OpenPort) failed to establish communication with the physical printer hardware. Caused by: hardware disconnection, driver initialization failure after device restart, power issue, paper jam causing the printer to go offline, or serial/USB port conflict.',
    howCaused: 'The OpenPort failure occurs when the low-level operating system driver cannot gain exclusive access to the printer port (USB or Serial). This is common when the cable is unplugged, another process is using the port, or the hardware itself has entered an error state.',
    resolutionSteps: [
      'Check physical printer cable connections — verify USB or serial cable is firmly connected at both ends',
      'Check printer power state — confirm the printer is powered on and shows no error LED indicators',
      'Check for paper jam — open the printer cover and clear any jammed paper',
      'Check paper roll — replace if empty or low',
      'Restart the kiosk device service to reinitialize all hardware drivers',
      'Perform a hard power cycle of the printer — power off, wait 30 seconds, power on',
      'Check Windows Device Manager (if applicable) to confirm the printer port is recognized',
      'After hardware check, restart the kiosk application to re-initialize the printer driver',
      'If OpenPort failure persists after hardware check and restart, escalate for hardware replacement',
    ],
    preventionMeasures: [
      'Implement daily printer status health checks with automated alerts',
      'Monitor paper level and alert before empty',
      'Schedule preventive hardware maintenance quarterly',
      'Log printer port open/close cycles to detect intermittent hardware issues',
    ],
    codeSnippet: `# Check printer USB device recognition
lsusb | grep -i printer
dmesg | tail -30 | grep -iE "usb|printer|tty"

# Check for serial/USB port conflicts
ls -la /dev/ttyUSB* /dev/ttyS*

# Hardware fix: power cycle printer
# 1. Power off printer
# 2. Wait 30 seconds
# 3. Power on — confirm green LED (ready state)
# 4. Clear any paper jams and check paper roll

# Restart kiosk device service to reinitialize hardware drivers
sudo systemctl restart kiosk-device

# Monitor printer status after restart
tail -f /opt/kiosk/logs/kiosk.log | grep -E "OpenPort|Printer|status"`,
    confidence: 0.90,
  },

  // ── Kiosk Pay Terminal Device Not Initialized ──────────────────────────────
  {
    message: 'PayTerminal=Device not initialized',
    fullText:
      '2026-05-14/10:31:20.117/PDT  INFO MultiPayterminal:107:[tStop-1]: - Initializing PayTerminal CREDIT\n' +
      '2026-05-14/10:31:20.147/PDT  INFO MultiPayterminal:138:[tStop-1]: - Map CREDIT payterminal to implementation VX820Protocol\n' +
      '2026-05-14/10:31:22.010/PDT  INFO KioskStatusChangeMonitor:58:[hread-1]: - Latest Status: Printer=The native OpenPort function failed., PayTerminal=Device not initialized',
    errorType: 'Hardware Error',
    severity: 'high',
    storeNumber: 'PLK-13831',
    kioskNumber: 'K2',
    rootCauseAnalysis:
      'VX820 credit card terminal failed to initialize via VX820Protocol after MultiPayterminal attempted CREDIT terminal mapping. The payment device is not establishing communication. Caused by: power issue, USB/serial connectivity failure, VX820 terminal software hang, driver mismatch, or hardware failure.',
    howCaused: 'Device not initialized indicates that the payment middleware layer (MultiPayterminal) could not detect or handshake with the physical Verifone VX820 terminal. This typically happens due to cable faults or the terminal software being stuck in a non-responsive state.',
    resolutionSteps: [
      'Check VX820 payment terminal power — confirm the device is powered on and the display is active',
      'Verify USB or serial cable connections between the kiosk and VX820 terminal are secure',
      'Perform a hard reset of the VX820 terminal — power off, wait 30 seconds, power on',
      'Check if the VX820Protocol implementation is correctly mapped in the MultiPayterminal configuration',
      'Restart the device service to trigger a fresh MultiPayterminal initialization sequence',
      'Monitor KioskStatusChangeMonitor — if PayTerminal transitions to OK within 2 minutes, initialization succeeded',
      'If initialization still fails, check VX820 terminal firmware version compatibility with the current software version',
      'Contact payment terminal support or schedule hardware replacement if repeated failures occur',
    ],
    preventionMeasures: [
      'Monitor payment terminal initialization status during each kiosk startup sequence',
      'Implement automatic retry (max 3 attempts) for terminal initialization with 30-second intervals',
      'Schedule regular hardware health checks for payment terminals',
      'Document VX820 firmware version requirements for each software release',
    ],
    codeSnippet: `# Check VX820 USB connection
lsusb | grep -i verifone
dmesg | tail -20 | grep -iE "usb|vx820|verifone"

# Check MultiPayterminal port configuration
grep -i "payterminal\|vx820\|credit" /opt/kiosk/config/payterminal-config.properties
# Expected: payterminal.credit.impl=VX820Protocol
# Expected: payterminal.credit.port=/dev/ttyUSB0

# Hardware fix: power cycle VX820
# 1. Power off terminal
# 2. Wait 30 seconds
# 3. Power on — wait for terminal display to show idle screen

# Restart device service to trigger fresh initialization
sudo systemctl restart kiosk-device

# Monitor initialization sequence
tail -f /opt/kiosk/logs/kiosk.log | grep -E "PayTerminal|VX820|MultiPayterminal|CREDIT"`,
    confidence: 0.91,
  },

  // ── Kiosk Browser Not Responding ──────────────────────────────────────────
  {
    message: 'Browser=Kiosk application not responding',
    fullText:
      '2026-05-14/10:31:22.010/PDT  INFO KioskStatusChangeMonitor:58:[hread-1]: - Latest Status: Printer=The native OpenPort function failed., PayTerminal=Device not initialized, Browser=Kiosk application not responding, POS=OK',
    errorType: 'Application Error',
    severity: 'medium',
    storeNumber: 'PLK-13831',
    kioskNumber: 'K2',
    rootCauseAnalysis:
      'The kiosk browser application has stopped responding. The browser process has crashed, frozen, or lost connectivity to the application server. Commonly occurs after a network interruption, application server timeout, or excessive memory usage. The KioskStatusChangeMonitor detects this via the browser health probe.',
    howCaused: 'Not Responding indicates the browser event loop is blocked. This is often caused by heavy JavaScript execution, memory leaks in the frontend app, or a lost WebSocket connection that the browser is struggling to recover.',
    resolutionSteps: [
      'Restart the kiosk browser application process via device service manager',
      'Verify the kiosk application server URL is accessible from the kiosk network (ping + HTTP check)',
      'Check available memory on the kiosk device — high memory usage can cause browser freezes',
      'Clear the browser cache and application data to resolve stale state issues',
      'Restart the full device service to reinitialize all kiosk components including browser',
      'Check network connectivity between kiosk and the application server',
      'Review KioskStatusChangeMonitor logs for the event that triggered the browser hang',
      'Monitor for recurrence — if browser hangs repeatedly, investigate application server health',
    ],
    preventionMeasures: [
      'Implement a browser watchdog that auto-restarts the application on hang detection',
      'Monitor KioskStatusChangeMonitor browser health every 5 minutes',
      'Set memory limits to prevent browser from consuming all available RAM',
      'Schedule daily kiosk device restarts during off-hours to clear memory accumulation',
    ],
    codeSnippet: `# Check browser process state
ps aux | grep -i "kiosk\|chromium\|chrome" | grep -v grep

# Check available memory
free -h

# Clear browser cache
rm -rf /opt/kiosk/browser/cache/* /tmp/kiosk-cache/*

# Restart browser process
pkill -f kiosk-browser 2>/dev/null || true
sudo systemctl restart kiosk

# Check kiosk app server reachability from device
curl -s -o /dev/null -w "%{http_code}" http://localhost:<APP_PORT>/health

# Monitor after restart
tail -f /opt/kiosk/logs/kiosk.log | grep -E "Browser|KioskStatus|not responding"`,
    confidence: 0.87,
  },

  // ── Kiosk Browser Not Running ──────────────────────────────────────────────
  {
    message: 'Browser=Kiosk application not running',
    fullText:
      '2026-05-14/10:32:19.677/PDT  INFO KioskStatusChangeMonitor:58:[hread-1]: - Latest Status: Printer=The native OpenPort function failed., PayTerminal=Device not initialized, Browser=Kiosk application not running, POS=OK, Scanner=Disconnected',
    errorType: 'Application Error',
    severity: 'high',
    storeNumber: 'PLK-13831',
    kioskNumber: 'K2',
    rootCauseAnalysis:
      'The kiosk browser application process is not running at all. The process either failed to start during device boot, crashed without auto-restart, or was terminated. This is more severe than "not responding" — the application is completely absent.',
    howCaused: 'Not Running means the process ID is not found in the OS process table. This usually indicates a fatal crash on startup, missing binary files, or the auto-start service failing to trigger.',
    resolutionSteps: [
      'Manually start the kiosk browser application via the device service manager',
      'Check if the auto-start configuration for the kiosk application is correctly set',
      'Review device startup logs to identify why the browser process did not start or crashed',
      'Restart the full device service to trigger the standard startup sequence',
      'Verify the kiosk application binaries are present and not corrupted',
      'Check disk space — insufficient storage can prevent application startup',
      'Monitor KioskStatusChangeMonitor for transition from "not running" to OK or "not responding"',
    ],
    preventionMeasures: [
      'Configure auto-restart for the kiosk browser process (systemd service or equivalent)',
      'Implement startup health check — alert if browser is not running 2 minutes after device boot',
      'Monitor disk space and alert when below 10% free',
    ],
    codeSnippet: `# Check if browser process exists at all
ps aux | grep -i "kiosk\|chromium" | grep -v grep

# Check disk space (insufficient storage prevents startup)
df -h /opt/kiosk

# Check for crash logs
ls -lt /opt/kiosk/logs/*.crash 2>/dev/null | head -5
cat /opt/kiosk/logs/kiosk.log | grep -E "crash|exit|fatal" | tail -20

# Verify application binaries are present
ls -la /opt/kiosk/bin/kiosk-browser

# Start browser via service manager (triggers standard startup sequence)
sudo systemctl start kiosk

# Confirm browser is now running
ps aux | grep -i kiosk | grep -v grep`,
    confidence: 0.89,
  },

  // ── Kiosk Scanner Disconnected ─────────────────────────────────────────────
  {
    message: 'Scanner=Disconnected',
    fullText:
      '2026-05-14/10:31:22.010/PDT  INFO KioskStatusChangeMonitor:58:[hread-1]: - Latest Status: Printer=The native OpenPort function failed., PayTerminal=Device not initialized, Browser=Kiosk application not responding, POS=OK, Scanner=Disconnected, KioskLicense=OK',
    errorType: 'Hardware Error',
    severity: 'medium',
    storeNumber: 'PLK-13831',
    kioskNumber: 'K2',
    rootCauseAnalysis:
      'Barcode scanner device is disconnected from the kiosk. The USB or serial connection has been lost. This can happen due to cable disconnection, USB port failure, or the scanner losing power.',
    howCaused: 'Scanner=Disconnected indicates that the peripheral polling service cannot communicate with the scanner hardware. This is common if the USB cable is jostled or if the USB hub on the kiosk loses power.',
    resolutionSteps: [
      'Check physical barcode scanner cable connection at the kiosk',
      'Verify the USB cable is firmly seated in both the scanner and the kiosk USB port',
      'Try a different USB port on the kiosk if available',
      'Power cycle the scanner if it has a power button',
      'Restart the device service to re-detect USB devices',
      'If scanner remains disconnected after reconnection attempt, check cable for damage',
      'Replace USB cable or scanner if hardware damage is suspected',
    ],
    preventionMeasures: [
      'Use cable management clips to prevent accidental disconnection',
      'Monitor scanner status in KioskStatusChangeMonitor with automatic alerts',
      'Include scanner connectivity check in daily kiosk health report',
    ],
    codeSnippet: `# Check if scanner USB device is recognized
lsusb | grep -iE "scanner|barcode|honeywell|zebra"
dmesg | tail -20 | grep -iE "usb|scanner|hid"

# List available USB serial devices
ls -la /dev/ttyUSB* /dev/hidraw* 2>/dev/null

# Physical fix steps:
# 1. Reseat the scanner USB cable firmly at both ends
# 2. Try a different USB port on the kiosk if available
# 3. Power cycle the scanner if it has a power button

# Restart device service to re-detect USB devices
sudo systemctl restart kiosk-device

# Monitor scanner status after reconnection
tail -f /opt/kiosk/logs/kiosk.log | grep -E "Scanner|KioskStatus"`,
    confidence: 0.85,
  },
];

// ---------------------------------------------------------------------------
// Seed function
// ---------------------------------------------------------------------------

async function seedRagTrainingData(): Promise<void> {
  console.log('🌱 Seeding RAG training data for POS/Kiosk error patterns...');

  // Create or reuse a training log file record
  let trainingFileId: number;

  const existingFile = await db
    .select({ id: logFiles.id })
    .from(logFiles)
    .where(eq(logFiles.filename, 'rag-training-kiosk-pos.log'))
    .limit(1);

  if (existingFile.length > 0) {
    trainingFileId = existingFile[0].id;
    console.log(`ℹ️  Training log file already exists (id=${trainingFileId})`);
  } else {
    const logFileInsert: InsertLogFile = {
      filename: 'rag-training-kiosk-pos.log',
      originalName: 'RAG Training Data - POS/Kiosk Error Patterns',
      fileType: 'training',
      fileSize: 0,
      mimeType: 'text/plain',
      status: 'completed',
      totalErrors: TRAINING_DATA.length,
      highErrors: TRAINING_DATA.filter(e => e.severity === 'high').length,
      mediumErrors: TRAINING_DATA.filter(e => e.severity === 'medium').length,
    };

    const inserted = await db
      .insert(logFiles)
      .values(logFileInsert)
      .returning({ id: logFiles.id });
    trainingFileId = inserted[0].id;
    console.log(`✅ Created training log file (id=${trainingFileId})`);
  }

  let inserted = 0;
  let skipped = 0;

  for (const entry of TRAINING_DATA) {
    // Check if this exact message already exists in error_logs for this file
    const existing = await db
      .select({ id: errorLogs.id })
      .from(errorLogs)
      .where(
        sql`${errorLogs.fileId} = ${trainingFileId} AND ${errorLogs.message} = ${entry.message}`
      )
      .limit(1);

    if (existing.length > 0) {
      skipped++;
      continue;
    }

    // Insert error log
    const errorLogResult = await db.execute(sql`
      INSERT INTO error_logs (
        file_id,
        store_number,
        kiosk_number,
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
        ${entry.storeNumber ?? null},
        ${entry.kioskNumber ?? null},
        ${inserted + 1},
        ${new Date()},
        ${entry.severity},
        ${entry.errorType},
        ${entry.message},
        ${entry.fullText},
        ${null},
        ${true},
        ${null},
        ${null}
      )
      RETURNING id
    `);

    const errorLogId = Number((errorLogResult as unknown as { rows?: Array<{ id: number }> }).rows?.[0]?.id);

    // Insert ai_analysis_results linked to this error log
    await db.execute(sql`
      INSERT INTO ai_analysis_results (
        error_log_id,
        root_cause_analysis,
        how_caused,
        resolution_steps,
        prevention_measures,
        code_snippet,
        ai_confidence_score
      ) VALUES (
        ${errorLogId},
        ${entry.rootCauseAnalysis},
        ${entry.howCaused ?? null},
        ${JSON.stringify(entry.resolutionSteps)},
        ${JSON.stringify(entry.preventionMeasures)},
        ${entry.codeSnippet ?? null},
        ${entry.confidence}
      )
    `);

    inserted++;
    console.log(`   ✅ [${entry.errorType}/${entry.severity}] ${entry.message.substring(0, 80)}...`);
  }

  console.log('');
  console.log('================================================');
  console.log(`✅ RAG training seed complete`);
  console.log(`   Inserted: ${inserted} entries`);
  console.log(`   Skipped:  ${skipped} (already existed)`);
  console.log('================================================');
  console.log('');
  console.log('ℹ️  To enable trigram similarity (best RAG accuracy), run in Postgres:');
  console.log('   CREATE EXTENSION IF NOT EXISTS pg_trgm;');
}

seedRagTrainingData()
  .then(() => process.exit(0))
  .catch(err => {
    console.error('❌ RAG training seed failed:', err);
    process.exit(1);
  });
