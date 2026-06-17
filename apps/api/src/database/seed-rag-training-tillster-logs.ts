/**
 * Tillster June log RAG training seed script.
 *
 * Seeds curated error_logs + ai_analysis_results from:
 * /Users/deepak/Downloads/tilster-logs
 *
 * The source folder includes June 2026 transaction/device/web-service logs and
 * a DOCX with explicit StackLens error definitions and troubleshooting steps.
 *
 * Run: npx tsx apps/api/src/database/seed-rag-training-tillster-logs.ts
 */

import "dotenv/config";
import { db } from "./db.js";
import {
  aiAnalysisResults,
  errorLogs,
  logFiles,
  type InsertLogFile,
} from "@shared/postgres-schema";
import { eq, sql } from "drizzle-orm";

interface TillsterTrainingEntry {
  message: string;
  fullText: string;
  errorType: string;
  severity: "low" | "medium" | "high" | "critical";
  storeNumber?: string;
  kioskNumber?: string;
  timestamp: Date;
  rootCauseAnalysis: string;
  howCaused: string;
  resolutionSteps: string[];
  preventionMeasures: string[];
  codeSnippet?: string;
  confidence: number;
}

const TRAINING_FILENAME = "rag-training-tillster-june-logs.log";
const SOURCE_FOLDER = "/Users/deepak/Downloads/tilster-logs";

const TRAINING_DATA: TillsterTrainingEntry[] = [
  {
    message:
      "POS order failure; Expected to CALCULATETAX, but encountered ERROR, with message: [223][Line: 17] INVALID ORDER VALUE MEAL - NOT ENOUGH ITEMS Expected: 3001010",
    fullText:
      '2026-06-10/12:16:03.458/EDT WARN ParserHelper:30:[-exec-4]:[16150019eb250e200b1fe90209b73823] - error: line: 17, number: 223, plu: null, expected: 3001010, content: INVALID ORDER VALUE MEAL - NOT ENOUGH ITEMS\n' +
      "2026-06-10/12:16:03.458/EDT ERROR AbstractPosHandler:742:[-exec-4]:[16150019eb250e200b1fe90209b73823] - POS order failure; Expected to CALCULATETAX, but encountered ERROR, with message: [223][Line: 17] INVALID ORDER VALUE MEAL - NOT ENOUGH ITEMS Expected: 3001010",
    errorType: "POS/Menu Configuration Error",
    severity: "high",
    storeNumber: "BK-30080",
    kioskNumber: "K1",
    timestamp: new Date("2026-06-10T12:16:03-04:00"),
    rootCauseAnalysis:
      "Xenial rejected the order during tax calculation because a meal/combo item did not include all required components. The POS expected PLU 3001010 or an equivalent required component, but the kiosk order payload did not contain it.",
    howCaused:
      "INVALID ORDER VALUE MEAL - NOT ENOUGH ITEMS occurs when POS combo validation finds an incomplete meal structure. This is commonly caused by a missing required entree, side, drink, sauce, modifier, missing PLU mapping, stale menu sync, or product availability mismatch between POS and kiosk.",
    resolutionSteps: [
      "Identify which menu item or required combo component maps to PLU 3001010.",
      "Validate the combo configuration in POS and confirm all required selections are present for the affected meal.",
      "Compare the affected store menu configuration with a working store that can order the same combo.",
      "Review product availability and required component setup in Kiosk Admin Portal or the menu tool.",
      "Ask the store or POS team to verify the required PLU is enabled and mapped correctly on POS.",
      "Run a menu sync after correcting the POS or kiosk menu mapping.",
      "Place a test order for the same meal and confirm calculate totals reaches POS successfully.",
    ],
    preventionMeasures: [
      "Add automated validation that compares kiosk combo requirements against POS required components after menu sync.",
      "Alert when ParserHelper returns error number 223 for the same PLU more than once in a short window.",
      "Track PLU mapping drift between POS and kiosk menu data before production rollout.",
    ],
    codeSnippet: `# Find affected PLU in webservice or transaction logs
grep -R "INVALID ORDER VALUE MEAL\\|Expected: 3001010\\|number=\\\"223\\\"" /opt/kiosk/logs

# After POS/menu correction, force menu refresh and restart webservice
sudo systemctl restart tomcat7

# Validate the same combo order reaches calculate totals without error 223
tail -f /opt/kiosk/logs/webservice.log | grep -E "CALCULATETAX|INVALID ORDER VALUE|Place Order Returning"`,
    confidence: 0.91,
  },
  {
    message: "POS order failure; {Header.CheckEmployeeRef=[value must be greater than 0]}",
    fullText:
      '2026-06-12/02:44:28.866/EDT INFO MicrosSimphonyV2PosOrderpoint:332:[-exec-6]:[26809019eba92a15edf825d3ec8c78d5] - Simphony calculate totals status: Bad Request response: {"status":400,"title":"One or more validation errors occurred.","errors":{"Header.CheckEmployeeRef":["value must be greater than 0"]}}\n' +
      "2026-06-12/02:44:28.866/EDT ERROR MicrosSimphonyV2PosAdapter:151:[-exec-6]:[26809019eba92a15edf825d3ec8c78d5] - Error occurred while sending calculate totals request. Message: {Header.CheckEmployeeRef=[value must be greater than 0]}\n" +
      "2026-06-12/02:44:28.866/EDT ERROR AbstractPosHandler:742:[-exec-6]:[26809019eba92a15edf825d3ec8c78d5] - POS order failure; {Header.CheckEmployeeRef=[value must be greater than 0]}",
    errorType: "POS Employee Configuration Error",
    severity: "high",
    storeNumber: "PLK-13753",
    timestamp: new Date("2026-06-12T02:44:28-04:00"),
    rootCauseAnalysis:
      "The kiosk sent a Simphony Calculate Totals request with an invalid CheckEmployeeRef value. Simphony requires this field to be a positive numeric employee reference, but the request likely used 0, null, blank, or an invalid employee ID.",
    howCaused:
      "CheckEmployeeRef identifies the employee attached to the Simphony transaction/check. If the kiosk current.config.json employee ID is missing, invalid, or no longer exists in Simphony, the POS rejects calculate totals before tax or total calculation can complete.",
    resolutionSteps: [
      "Review the employee ID configured in current.config.json on the affected kiosk.",
      "Compare the kiosk employee ID with the onboarding file or known-good store configuration.",
      "Confirm with the store or Oracle Simphony support that the employee ID exists and is active in Simphony.",
      "Check for recent employee cleanup, menu deployment, or Simphony configuration changes that removed the configured employee.",
      "Update the kiosk configuration with a valid positive CheckEmployeeRef value.",
      "Restart the webservice or kiosk service so the corrected employee reference is loaded.",
      "Retry calculate totals with the same item and confirm Simphony no longer returns Header.CheckEmployeeRef validation errors.",
    ],
    preventionMeasures: [
      "Validate employee IDs during kiosk onboarding and before menu deployment.",
      "Add a startup health check that confirms CheckEmployeeRef is present and greater than zero.",
      "Alert when Header.CheckEmployeeRef validation errors occur for any store.",
    ],
    codeSnippet: `# Check configured employee reference
grep -R "employee\\|checkEmployeeRef\\|CheckEmployeeRef" /opt/kiosk/config /opt/kiosk/current.config.json

# Restart after correction
sudo systemctl restart tomcat7

# Confirm validation error is gone
tail -f /opt/kiosk/logs/webservice.log | grep -E "CheckEmployeeRef|calculate totals status|POS order failure"`,
    confidence: 0.93,
  },
  {
    message: "POS order failure; [{code=general_pos_error, message=Employee not found 301}]",
    fullText:
      '2026-06-12/11:10:00.463/EDT INFO MicrosSimphonyV2PosOrderpoint:332:[exec-18]:[26809019ebc5e29b95dccf2894c8e953] - Simphony calculate totals status: Bad Request response: {"status":400,"title":"POS Error","detail":"The POS system is unable to process the request.","instance":"error:pos-error","posDetails":[{"code":"general_pos_error","message":"Employee not found 301"}]}\n' +
      "2026-06-12/11:10:00.463/EDT ERROR AbstractPosHandler:742:[exec-18]:[26809019ebc5e29b95dccf2894c8e953] - POS order failure; [{code=general_pos_error, message=Employee not found 301}]",
    errorType: "POS Employee Configuration Error",
    severity: "high",
    storeNumber: "PLK-13753",
    timestamp: new Date("2026-06-12T11:10:00-04:00"),
    rootCauseAnalysis:
      "Simphony could not find employee 301 while processing calculate totals. The employee reference is syntactically valid but does not exist, is disabled, or is not valid for the revenue center/store configuration.",
    howCaused:
      "Employee not found errors occur when the POS employee configured for the kiosk has been removed, not provisioned in the correct location, disabled, or mismatched with the revenue center used by the order.",
    resolutionSteps: [
      "Verify employee 301 in Simphony Admin for the affected location and revenue center.",
      "Confirm the employee is active and allowed to create kiosk checks/orders.",
      "Compare current.config.json employee settings with the onboarding sheet for PLK-13753.",
      "If employee 301 is invalid, update the kiosk to use the correct active employee reference.",
      "Restart tomcat7 or the kiosk webservice after configuration changes.",
      "Place a test order and confirm the POS no longer returns Employee not found.",
    ],
    preventionMeasures: [
      "Keep kiosk employee IDs in source-controlled onboarding/config records.",
      "Run a Simphony employee validation check after employee cleanup or role changes.",
      "Alert when general_pos_error contains Employee not found.",
    ],
    codeSnippet: `grep -R "301\\|employee" /opt/kiosk/config /opt/kiosk/current.config.json
sudo systemctl restart tomcat7
tail -f /opt/kiosk/logs/webservice.log | grep -E "Employee not found|general_pos_error|calculate totals"`,
    confidence: 0.89,
  },
  {
    message: "Exception occurred during health check. Cause: Could not SignIn Simphony request.",
    fullText:
      "2026-06-09/00:51:54.831/MDT INFO MicrosSimphonyV2APIUtils:322:[-exec-4]: - SignIn response status: 401\n" +
      "2026-06-09/00:51:54.831/MDT ERROR MicrosSimphonyV2PosOrderpoint:222:[-exec-4]: - Exception occurred during health check. Cause: Could not SignIn Simphony request.\n" +
      "2026-06-09/00:51:54.831/MDT ERROR AbstractEndpoint:179:[-exec-4]: - POS for PLK-13808 is offline. Handler=MicrosSimphonyV2PosHandler",
    errorType: "Authentication Error",
    severity: "high",
    storeNumber: "PLK-13808",
    timestamp: new Date("2026-06-09T00:51:54-06:00"),
    rootCauseAnalysis:
      "Simphony authorization succeeded at the token endpoint, but the subsequent SignIn request returned 401. The kiosk could not authenticate the configured Simphony user, which caused location info, tax retrieval, health check, and POS offering persistence to fail.",
    howCaused:
      "Could not SignIn Simphony request indicates invalid, expired, locked, or mismatched Simphony sign-in credentials or organization/location settings. Repeated 401 responses make the POS handler mark PLK-13808 offline.",
    resolutionSteps: [
      "Verify the Simphony username, password, organization name, and location configuration for PLK-13808.",
      "Confirm the service account is active and not locked in Simphony.",
      "Compare the configured username against the expected store-specific user.",
      "Rotate or update the Simphony password/API credentials if 401 continues.",
      "Restart tomcat7 so the webservice reloads credentials and renews the token.",
      "Run the POS health check again and confirm SignIn response status changes to 200.",
      "Verify menu, taxes, and POS offering calls succeed after sign-in is restored.",
    ],
    preventionMeasures: [
      "Alert on repeated Simphony SignIn response status 401.",
      "Track credential rotation dates for store-specific Simphony service accounts.",
      "Validate sign-in credentials before deploying store configuration changes.",
    ],
    codeSnippet: `grep -R "Simphony\\|username\\|orgname\\|password" /opt/kiosk/webservice/config
sudo systemctl restart tomcat7
tail -f /opt/kiosk/logs/webservice.log | grep -E "SignIn response status|Could not SignIn|POS for .* offline"`,
    confidence: 0.92,
  },
  {
    message: "MicrosSimphony Connection refused: connect",
    fullText:
      "2026-06-09/01:13:59.520/MDT INFO MicrosSimphonyV2APIUtils:322:[-exec-4]: - SignIn response status: 200\n" +
      "2026-06-09/01:13:59.892/MDT INFO MicrosSimphonyV2APIUtils:386:[-exec-4]: - Successfully renewed token. Expiration = 1209600\n" +
      "2026-06-09/01:14:01.966/MDT ERROR MicrosSimphonyV2PosOrderpoint:177:[-exec-4]: - Exception occurred during getting location info. Cause: java.net.ConnectException: Connection refused: connect\n" +
      "2026-06-09/01:14:11.072/MDT ERROR AbstractEndpoint:179:[thcheck]: - POS for PLK-13808 is offline. Handler=MicrosSimphonyV2PosHandler",
    errorType: "Network/POS Connectivity Error",
    severity: "high",
    storeNumber: "PLK-13808",
    timestamp: new Date("2026-06-09T01:14:01-06:00"),
    rootCauseAnalysis:
      "The kiosk successfully authenticated to Simphony but the downstream Simphony endpoint refused the TCP connection while retrieving location information. The destination IP was reachable, but no service was listening on the target port or the service actively rejected the connection.",
    howCaused:
      "Connection refused differs from a timeout: the network path reached the host, but the target application/port was closed, stopped, blocked locally, or rejected the connection. This usually points to a Simphony API/integration service outage, wrong port, firewall rule, or Oracle-side service issue.",
    resolutionSteps: [
      "Identify the configured Simphony endpoint host and port from webservice configuration.",
      "Test port connectivity from the kiosk or webservice host using telnet or nc.",
      "Ask Oracle Simphony support or the store POS team to verify the API service is running on the target host and port.",
      "Review firewall rules between the kiosk network and Simphony endpoint.",
      "Review Simphony server/API logs around the refused connection timestamp.",
      "Restart the affected Simphony/API service if Oracle confirms it is stopped or hung.",
      "After service restoration, verify POS health check and location info calls succeed.",
    ],
    preventionMeasures: [
      "Monitor Simphony endpoint port availability from each store network.",
      "Alert separately for ConnectException: Connection refused because it indicates a closed/refused port, not bad credentials.",
      "Document endpoint host/port ownership and escalation path for each store.",
    ],
    codeSnippet: `grep -R "simphony.*endpoint\\|simphony.*url" /opt/kiosk/webservice/config
nc -vz <SIMPHONY_HOST> <SIMPHONY_PORT>
telnet <SIMPHONY_HOST> <SIMPHONY_PORT>
tail -f /opt/kiosk/logs/webservice.log | grep -E "Connection refused|getting location info|health check"`,
    confidence: 0.9,
  },
  {
    message: "Latest Status: Printer=OK, PayTerminal=Device not initialized, Browser=OK, POS=OK, Scanner=Disconnected",
    fullText:
      "2026-06-12/02:15:09.703/EDT INFO MultiPayterminal:107:[tStop-2]: - Initializing PayTerminal CREDIT\n" +
      "2026-06-12/02:15:09.735/EDT INFO MultiPayterminal:138:[tStop-2]: - Map CREDIT payterminal to implementation VX820Protocol\n" +
      "2026-06-12/02:15:26.302/EDT INFO KioskStatusChangeMonitor:58:[hread-1]: - Latest Status: Printer=OK, PayTerminal=Device not initialized, Browser=OK, POS=OK, Scanner=Disconnected, KioskLicense=OK, ServerCommunication=OK",
    errorType: "Hardware Error",
    severity: "high",
    storeNumber: "BK-13769",
    timestamp: new Date("2026-06-12T02:15:26-04:00"),
    rootCauseAnalysis:
      "The device service started payment-terminal initialization and mapped CREDIT to VX820Protocol, but the terminal did not complete initialization. At the same status poll the barcode scanner was disconnected, indicating a peripheral initialization or USB/serial connectivity issue.",
    howCaused:
      "PayTerminal=Device not initialized means the payment middleware could not handshake with the physical terminal after selecting the VX820 protocol. Scanner=Disconnected means the peripheral polling service could not see the scanner device. Together this often indicates loose USB/serial cabling, USB hub power loss, device-service startup race, terminal firmware hang, or hardware failure.",
    resolutionSteps: [
      "Check payment terminal and scanner physical cable connections at both the peripheral and kiosk side.",
      "Confirm the payment terminal is powered on and not stuck on a firmware/error screen.",
      "Power cycle the VX820/payment terminal and scanner or USB hub.",
      "Restart the kiosk device service to re-run peripheral detection and terminal initialization.",
      "Check USB/serial device recognition in the OS after reconnecting hardware.",
      "Confirm the MultiPayterminal CREDIT mapping to VX820Protocol and the expected port are correct.",
      "Monitor KioskStatusChangeMonitor for PayTerminal and Scanner returning to OK.",
      "If either device repeatedly fails after reseat/restart, replace cable, USB hub, or the affected peripheral.",
    ],
    preventionMeasures: [
      "Add alerting when payment terminal and scanner fail in the same status snapshot.",
      "Use cable management and powered USB hubs to reduce peripheral disconnects.",
      "Run a startup peripheral health check and retry initialization before opening kiosk for orders.",
    ],
    codeSnippet: `lsusb
dmesg | tail -50 | grep -iE "usb|verifone|vx820|scanner|hid|tty"
grep -R "payterminal\\|VX820\\|scanner" /opt/kiosk/config
sudo systemctl restart kiosk-device
tail -f /opt/kiosk/logs/device-service.log | grep -E "PayTerminal|Scanner|KioskStatus|VX820"`,
    confidence: 0.9,
  },
  {
    message: "Failed payment return status is CARD_AUTHORIZATION_FAILED(6), with description Payment authorization failed",
    fullText:
      '2026-06-12/12:22:00.123/EDT ERROR KioskOrderServiceImpl:452:[-exec-5]:[18822019ebc5bc9240a499acc199421b] - An error occurred processing the request - Failed payment return status is CARD_AUTHORIZATION_FAILED(6), with description Payment authorization failed\n' +
      '2026-06-12/12:22:00.125/EDT INFO DeviceServiceImpl:980:[-exec-5]:[18822019ebc5bc9240a499acc199421b] - AddPayment Result: {"description":"Authorization failed:INV ACCT NUM","returnStatus":"CARD_AUTHORIZATION_FAILED","localizedDisplayKey":"placeorder.card.auth.failure","errorResponse":{"errorCode":"6","description":"INV ACCT NUM","errorSource":"Pay Terminal"},"amountCharged":0,"amountRemaining":29.22,"amountDispensed":0.00,"shouldRetry":true,"statusCode":6,"success":false}',
    errorType: "Payment Authorization Error",
    severity: "medium",
    storeNumber: "BK-13769",
    timestamp: new Date("2026-06-12T12:22:00-04:00"),
    rootCauseAnalysis:
      "The payment authorization request reached the payment processor, but the processor declined the transaction because the card account number was invalid. The Pay Terminal returned error code 6 with description INV ACCT NUM.",
    howCaused:
      "CARD_AUTHORIZATION_FAILED with INV ACCT NUM is normally a card-specific decline rather than a kiosk application failure. It can be caused by an invalid card number, damaged card read, expired/damaged card, manual entry error, payment gateway validation failure, or intermittent pinpad/card-reader communication issue.",
    resolutionSteps: [
      "Determine whether the failure is isolated to one customer card or happens for all cards on the kiosk.",
      "Ask the customer to retry with a known working payment card.",
      "Review payment logs to confirm card data reached the payment processor and the decline came from the processor/issuer.",
      "Verify the pinpad status and confirm USB/COM communication is healthy.",
      "If multiple cards fail with the same error, restart the payment terminal and kiosk device service.",
      "If only one card fails and another succeeds, treat as card-specific and no kiosk repair is needed.",
      "If all cards fail after restart, escalate to payment gateway or terminal support.",
    ],
    preventionMeasures: [
      "Separate processor declines from terminal communication failures in monitoring.",
      "Track repeated CARD_AUTHORIZATION_FAILED events per kiosk to detect terminal-side issues.",
      "Log pinpad communication health alongside payment authorization failures.",
    ],
    codeSnippet: `grep -R "CARD_AUTHORIZATION_FAILED\\|INV ACCT NUM\\|AddPayment Result" /opt/kiosk/logs
lsusb | grep -iE "verifone|payment|vx"
sudo systemctl restart kiosk-device
tail -f /opt/kiosk/logs/device-service.log | grep -E "PaymentAuth|AddPayment|CARD_AUTHORIZATION_FAILED|PayTerminal"`,
    confidence: 0.88,
  },
];

async function seedTillsterRagTrainingData(): Promise<void> {
  console.log("Seeding Tillster June log RAG training data...");
  console.log(`Source folder reviewed: ${SOURCE_FOLDER}`);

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
    const logFileInsert: InsertLogFile = {
      filename: TRAINING_FILENAME,
      originalName: "RAG Training Data - Tillster June Logs",
      fileType: "training",
      fileSize: 0,
      mimeType: "text/plain",
      status: "completed",
      totalErrors: TRAINING_DATA.length,
      criticalErrors: TRAINING_DATA.filter((entry) => entry.severity === "critical").length,
      highErrors: TRAINING_DATA.filter((entry) => entry.severity === "high").length,
      mediumErrors: TRAINING_DATA.filter((entry) => entry.severity === "medium").length,
      lowErrors: TRAINING_DATA.filter((entry) => entry.severity === "low").length,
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

  for (const entry of TRAINING_DATA) {
    const existing = await db
      .select({ id: errorLogs.id })
      .from(errorLogs)
      .where(sql`${errorLogs.fileId} = ${trainingFileId} AND ${errorLogs.message} = ${entry.message}`)
      .limit(1);

    if (existing.length > 0) {
      skipped++;
      continue;
    }

    const errorLogResult = await db
      .insert(errorLogs)
      .values({
        fileId: trainingFileId,
        storeNumber: entry.storeNumber ?? null,
        kioskNumber: entry.kioskNumber ?? null,
        lineNumber: inserted + skipped + 1,
        timestamp: entry.timestamp,
        severity: entry.severity,
        errorType: entry.errorType,
        message: entry.message,
        fullText: entry.fullText,
        pattern: null,
        resolved: true,
        aiSuggestion: null,
        mlPrediction: null,
      })
      .returning({ id: errorLogs.id });

    const errorLogId = errorLogResult[0]?.id;
    if (!errorLogId) {
      throw new Error(`Failed to insert training error log: ${entry.message}`);
    }

    await db.insert(aiAnalysisResults).values({
      errorLogId,
      rootCauseAnalysis: entry.rootCauseAnalysis,
      howCaused: entry.howCaused,
      resolutionSteps: entry.resolutionSteps,
      preventionMeasures: entry.preventionMeasures,
      codeSnippet: entry.codeSnippet ?? null,
      aiConfidenceScore: entry.confidence,
    });

    inserted++;
    console.log(`Inserted [${entry.errorType}/${entry.severity}] ${entry.message.substring(0, 90)}...`);
  }

  console.log("");
  console.log("Tillster RAG training seed complete");
  console.log(`Inserted: ${inserted}`);
  console.log(`Skipped: ${skipped}`);
  console.log("");
  console.log("For best RAG similarity in Postgres, ensure pg_trgm is enabled:");
  console.log("CREATE EXTENSION IF NOT EXISTS pg_trgm;");
}

seedTillsterRagTrainingData()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Tillster RAG training seed failed:", error);
    process.exit(1);
  });
