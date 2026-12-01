/**
 * Error scenarios the reference kiosk app can write to its log (old demo interface:
 * GET /api/scenarios, POST /api/simulate-error/:id). Messages contain no card or customer data.
 */
export const SCENARIOS = [
  { id: "payment-timeout", name: "Payment terminal timeout", category: "Payment", severity: "error", code: "PAY_TIMEOUT", message: "Payment terminal did not answer within 30s" },
  { id: "card-reader-error", name: "Card reader error", category: "Payment", severity: "error", code: "CARD_READER_IO", message: "Card reader returned I/O error 0x1F" },
  { id: "missing-price", name: "Missing price", category: "Pricing", severity: "error", code: "MISSING_PRICE", message: "Pricing error: MISSING_PRICE for SKU 44120" },
  { id: "tax-service-down", name: "Tax service unavailable", category: "Tax", severity: "error", code: "TAX_SVC_503", message: "Tax calculation failed: service returned 503" },
  { id: "inventory-sync", name: "Inventory sync failed", category: "Inventory", severity: "error", code: "INV_SYNC", message: "Inventory sync failed: connection reset by peer" },
  { id: "db-connection", name: "Local database connection lost", category: "Database", severity: "error", code: "DB_CONN", message: "Exception: could not connect to local order database" },
  { id: "printer-offline", name: "Receipt printer offline", category: "Hardware", severity: "error", code: "PRN_OFFLINE", message: "Receipt printer is offline" },
  { id: "scanner-disconnected", name: "Barcode scanner disconnected", category: "Hardware", severity: "error", code: "SCAN_DISC", message: "Barcode scanner disconnected from USB" },
  { id: "session-expired", name: "Staff session expired", category: "Auth", severity: "error", code: "AUTH_EXPIRED", message: "Staff override failed: session token expired" },
  { id: "invalid-order", name: "Invalid order data", category: "Validation", severity: "error", code: "ORDER_INVALID", message: "Order validation failed: quantity must be positive" },
  { id: "out-of-memory-warn", name: "Memory pressure (warning)", category: "System", severity: "warn", code: "MEM_WARN", message: "Heap usage above 85%, latency increasing" },
  { id: "fatal-crash", name: "Fatal application error", category: "System", severity: "fatal", code: "APP_FATAL", message: "Unhandled exception in checkout worker" },
];
