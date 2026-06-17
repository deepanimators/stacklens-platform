// Application configuration
const shouldUseRelativeApiBase = (): boolean => {
  if (typeof window === "undefined") {
    return import.meta.env.DEV;
  }

  const { hostname, port } = window.location;
  const isLocalHostname =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "0.0.0.0" ||
    hostname.endsWith(".local") ||
    hostname.startsWith("192.168.") ||
    hostname.startsWith("10.") ||
    hostname.startsWith("172.");

  // When the UI is running through Vite dev server, always use relative URLs
  // so auth and API requests stay on the same backend via the proxy.
  if (port === "5173" || port === "5174") {
    return true;
  }

  return import.meta.env.DEV && isLocalHostname;
};

export const config = {
  // API base URL from environment variable, with fallback
  // In local/dev Vite runs, force relative path to leverage the proxy.
  // In deployed environments, use VITE_API_URL when provided.
  apiBaseUrl: shouldUseRelativeApiBase()
    ? ""
    : import.meta.env.VITE_API_URL || "",

  // Development mode check
  isDevelopment: import.meta.env.DEV,

  // Production mode check
  isProduction: import.meta.env.PROD,

  // Firebase configuration
  firebase: {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: import.meta.env.VITE_FIREBASE_APP_ID,
    measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
  },
};

// Helper function to build full API URL
export const buildApiUrl = (path: string): string => {
  // Remove leading slash if present
  const cleanPath = path.startsWith("/") ? path.slice(1) : path;

  // If the path already includes the base URL, return as is
  if (cleanPath.startsWith("http")) {
    return cleanPath;
  }

  if (!config.apiBaseUrl) {
    return `/${cleanPath}`;
  }

  return `${config.apiBaseUrl}/${cleanPath}`;
};

// Debug logging in development
if (config.isDevelopment) {
  console.log("🔧 App Configuration:");
  console.log("  API Base URL:", config.apiBaseUrl);
  console.log(
    "  Environment:",
    config.isDevelopment ? "Development" : "Production"
  );
  console.log("  Firebase Project:", config.firebase.projectId);
}
