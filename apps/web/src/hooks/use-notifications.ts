import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { authenticatedRequest, authManager } from "@/lib/auth";
import { Notification } from "@/components/notification-center";

/**
 * Safely convert any timestamp value to a JS Date.
 * Handles ISO strings, Date objects, and Unix timestamps in either
 * seconds (< 1e10) or milliseconds (>= 1e10).
 */
function toDate(value: unknown): Date {
    if (!value) return new Date();
    if (value instanceof Date) return value;
    if (typeof value === "string") return new Date(value);
    if (typeof value === "number") {
        // Unix timestamp in seconds (e.g. 1728000000) → multiply by 1000
        return new Date(value < 1e10 ? value * 1000 : value);
    }
    return new Date();
}

/**
 * Shared notification hook — uses the real /api/notifications backend
 * (same source as header.tsx). Works in both TopNav and Sidebar layouts.
 */
export function useNotifications() {
    const user = authManager.getUser();
    const queryClient = useQueryClient();

    // ── Fetch all notifications from backend ──────────────────────────────
    const { data: rawNotifications = [] } = useQuery({
        queryKey: ["/api/notifications"],
        queryFn: async () => {
            const result = await authenticatedRequest("GET", "/api/notifications");
            return (result || []) as any[];
        },
        refetchInterval: 15000, // Poll every 15s
        enabled: !!user,
    });

    // Transform to NotificationCenter format
    const notifications: Notification[] = rawNotifications.map((n: any) => ({
        id: String(n.id),
        type: (n.type || "info") as "success" | "error" | "warning" | "info",
        title: n.title,
        message: n.message,
        timestamp: toDate(n.createdAt),
        seen: n.isRead,
    }));

    // ── Mutations ──────────────────────────────────────────────────────────
    const markAsReadMutation = useMutation({
        mutationFn: async (id: string) => {
            await authenticatedRequest("POST", `/api/notifications/${id}/mark-as-read`);
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
        },
    });

    const deleteNotificationMutation = useMutation({
        mutationFn: async (id: string) => {
            await authenticatedRequest("DELETE", `/api/notifications/${id}`);
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
        },
    });

    const clearAllMutation = useMutation({
        mutationFn: async () => {
            await authenticatedRequest("DELETE", "/api/notifications");
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
        },
    });

    return {
        notifications,
        user,
        // Handlers to pass directly into <NotificationCenter>
        onMarkAsSeen: (id: string) => markAsReadMutation.mutate(id),
        onClearNotification: (id: string) => deleteNotificationMutation.mutate(id),
        onClearAllNotifications: () => clearAllMutation.mutate(),
    };
}
