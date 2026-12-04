import { authManager } from "./auth";
import { buildApiUrl } from "./config";

/**
 * Server-Sent Events over fetch, so the request can carry the login token.
 * (The browser's EventSource can't send an Authorization header, and the API
 * now requires one on every /api route.)
 *
 * Calls onMessage with each parsed `data:` JSON payload. Returns a function that
 * closes the stream. With `reconnectMs`, a dropped stream is reopened after that
 * delay, like EventSource does; without it, onError is called and the stream stays closed.
 */
export function openAuthenticatedEventStream(
  path: string,
  handlers: {
    onMessage: (data: any) => void;
    onOpen?: () => void;
    onError?: (err: unknown) => void;
    reconnectMs?: number;
  },
): () => void {
  let closed = false;
  let controller: AbortController | null = null;
  let retryTimer: number | null = null;

  const connect = async () => {
    controller = new AbortController();
    try {
      const response = await fetch(buildApiUrl(path), {
        headers: { Accept: "text/event-stream", ...authManager.getAuthHeaders() },
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        throw new Error(`Stream request failed: ${response.status}`);
      }
      handlers.onOpen?.();

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary: number;
        while ((boundary = buffer.indexOf("\n\n")) !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = block
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (!data) continue;
          try {
            handlers.onMessage(JSON.parse(data));
          } catch (err) {
            console.error("Error parsing stream message:", err);
          }
        }
      }
      if (!closed) throw new Error("Stream ended");
    } catch (err) {
      if (closed) return;
      handlers.onError?.(err);
      if (handlers.reconnectMs !== undefined) {
        retryTimer = window.setTimeout(connect, handlers.reconnectMs);
      }
    }
  };

  void connect();

  return () => {
    closed = true;
    controller?.abort();
    if (retryTimer !== null) window.clearTimeout(retryTimer);
  };
}
