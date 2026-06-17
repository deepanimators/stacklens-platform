import { useState, useEffect } from "react";
import {
  Bell,
  X,
  Check,
  AlertCircle,
  CheckCircle,
  Info,
  AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

export interface Notification {
  id: string;
  type: "success" | "error" | "warning" | "info";
  title: string;
  message: string;
  timestamp: Date;
  seen: boolean;
  actionUrl?: string;
}



// Notification persistence helpers
const STORAGE_KEY_PREFIX = "stacklens-cleared-notifications";
const SEEN_STORAGE_KEY_PREFIX = "stacklens-seen-notifications";
const MAX_CLEARED_NOTIFICATIONS = 1000;

const getStorageKey = (prefix: string, userId?: string | number) => {
  return userId ? `${prefix}-${userId}` : prefix;
};

const getClearedNotifications = (userId?: string | number): Set<string> => {
  try {
    const key = getStorageKey(STORAGE_KEY_PREFIX, userId);
    const stored = localStorage.getItem(key);
    return new Set(stored ? JSON.parse(stored) : []);
  } catch (error) {
    console.warn("Failed to load cleared notifications:", error);
    return new Set();
  }
};

const getSeenNotifications = (userId?: string | number): Set<string> => {
  try {
    const key = getStorageKey(SEEN_STORAGE_KEY_PREFIX, userId);
    const stored = localStorage.getItem(key);
    return new Set(stored ? JSON.parse(stored) : []);
  } catch (error) {
    console.warn("Failed to load seen notifications:", error);
    return new Set();
  }
};

const saveClearedNotifications = (cleared: Set<string>, userId?: string | number) => {
  try {
    const key = getStorageKey(STORAGE_KEY_PREFIX, userId);
    const clearedArray = Array.from(cleared);
    // Keep only the most recent ones to prevent unlimited growth
    const recentCleared = clearedArray.slice(-MAX_CLEARED_NOTIFICATIONS);
    localStorage.setItem(key, JSON.stringify(recentCleared));
    window.dispatchEvent(new Event("stacklens-notification-update"));
  } catch (error) {
    console.warn("Failed to save cleared notifications:", error);
  }
};

const saveSeenNotifications = (seen: Set<string>, userId?: string | number) => {
  try {
    const key = getStorageKey(SEEN_STORAGE_KEY_PREFIX, userId);
    const seenArray = Array.from(seen);
    const recentSeen = seenArray.slice(-MAX_CLEARED_NOTIFICATIONS);
    localStorage.setItem(key, JSON.stringify(recentSeen));
    window.dispatchEvent(new Event("stacklens-notification-update"));
  } catch (error) {
    console.warn("Failed to save seen notifications:", error);
  }
};

export interface NotificationCenterProps {
  notifications?: Notification[];
  onClearNotification?: (id: string) => void;
  onClearAllNotifications?: () => void;
  onMarkAsSeen?: (id: string) => void;
  userId?: string | number;
}

export default function NotificationCenter({
  notifications = [],
  onClearNotification,
  onClearAllNotifications,
  onMarkAsSeen,
  userId,
}: NotificationCenterProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [clearedNotificationIds, setClearedNotificationIds] = useState<Set<string>>(new Set());
  const [seenNotificationIds, setSeenNotificationIds] = useState<Set<string>>(new Set());

  // Load cleared and seen notifications on mount or user change
  useEffect(() => {
    const loadState = () => {
      setClearedNotificationIds(getClearedNotifications(userId));
      setSeenNotificationIds(getSeenNotifications(userId));
    };

    loadState();

    // Listen for storage changes (cross-tab)
    const handleStorageChange = (e: StorageEvent) => {
      if (
        e.key === getStorageKey(STORAGE_KEY_PREFIX, userId) ||
        e.key === getStorageKey(SEEN_STORAGE_KEY_PREFIX, userId)
      ) {
        loadState();
      }
    };

    // Listen for custom events (same-tab, cross-component)
    const handleCustomEvent = () => loadState();

    window.addEventListener("storage", handleStorageChange);
    window.addEventListener("stacklens-notification-update", handleCustomEvent);

    return () => {
      window.removeEventListener("storage", handleStorageChange);
      window.removeEventListener("stacklens-notification-update", handleCustomEvent);
    };
  }, [userId]);

  // Filter out cleared notifications and apply seen status
  const visibleNotifications = notifications
    .filter(notification => !clearedNotificationIds.has(notification.id))
    .map(notification => ({
      ...notification,
      seen: notification.seen || seenNotificationIds.has(notification.id)
    }));

  const unreadCount = visibleNotifications.filter((n) => !n.seen).length;

  // Auto-mark as seen when opening
  useEffect(() => {
    if (isOpen && unreadCount > 0) {
      const newSeenIds = new Set(Array.from(seenNotificationIds));
      let hasChanges = false;
      
      visibleNotifications.forEach(n => {
        if (!n.seen) {
          newSeenIds.add(n.id);
          hasChanges = true;
          // Notify parent if needed, though this might trigger many calls if not batched
          onMarkAsSeen?.(n.id); 
        }
      });
      
      if (hasChanges) {
        setSeenNotificationIds(newSeenIds);
        saveSeenNotifications(newSeenIds, userId);
      }
    }
  }, [isOpen, userId, unreadCount]); // removing visibleNotifications from deps to avoid loop, relying on unreadCount

  const handleClearNotification = (id: string) => {
    // Add to cleared notifications
    const newClearedIds = new Set(Array.from(clearedNotificationIds));
    newClearedIds.add(id);
    setClearedNotificationIds(newClearedIds);
    saveClearedNotifications(newClearedIds, userId);
    
    // Call parent callback
    onClearNotification?.(id);
  };

  const handleClearAll = () => {
    // Mark all visible notifications as cleared
    const allVisibleIds = visibleNotifications.map(n => n.id);
    const newClearedIds = new Set(Array.from(clearedNotificationIds));
    allVisibleIds.forEach(id => newClearedIds.add(id));
    setClearedNotificationIds(newClearedIds);
    saveClearedNotifications(newClearedIds, userId);
    
    // Also clear them from seen notifications since they're being removed (optional cleanup)
    const newSeenIds = new Set(Array.from(seenNotificationIds));
    allVisibleIds.forEach(id => newSeenIds.delete(id));
    setSeenNotificationIds(newSeenIds);
    saveSeenNotifications(newSeenIds, userId);
    
    // Call parent callback
    onClearAllNotifications?.();
  };

  const handleMarkAsSeen = (id: string) => {
    // Update local state immediately
    const newSeenIds = new Set(Array.from(seenNotificationIds));
    newSeenIds.add(id);
    setSeenNotificationIds(newSeenIds);
    saveSeenNotifications(newSeenIds, userId);
    
    // Call parent callback
    onMarkAsSeen?.(id);
  };

  const getIcon = (type: string) => {
    switch (type) {
      case "success":
        return <CheckCircle className="h-5 w-5 text-green-500" />;
      case "error":
        return <AlertCircle className="h-5 w-5 text-red-500" />;
      case "warning":
        return <AlertTriangle className="h-5 w-5 text-yellow-500" />;
      case "info":
      default:
        return <Info className="h-5 w-5 text-blue-500" />;
    }
  };

  const getBackgroundColor = (type: string) => {
    switch (type) {
      case "success":
        return "bg-green-50 dark:bg-green-950";
      case "error":
        return "bg-red-50 dark:bg-red-950";
      case "warning":
        return "bg-yellow-50 dark:bg-yellow-950";
      case "info":
      default:
        return "bg-blue-50 dark:bg-blue-950";
    }
  };

  const formatTime = (date: Date) => {
    const now = new Date();
    const diffMs = now.getTime() - new Date(date).getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return "Just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    return new Date(date).toLocaleDateString();
  };

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="icon"
              className="relative hover:bg-muted transition-colors"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <Badge
                  className="absolute -top-2 -right-2 h-5 w-5 flex items-center justify-center p-0 text-xs"
                  variant="destructive"
                >
                  {unreadCount > 9 ? "9+" : unreadCount}
                </Badge>
              )}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>
          {unreadCount > 0 ? `${unreadCount} unread notifications` : "No notifications"}
        </TooltipContent>
      </Tooltip>

      <PopoverContent className="w-80 p-0" align="end">
        <div className="flex flex-col h-96">
          {/* Header */}
          <div className="border-b p-4 flex items-center justify-between">
            <h3 className="font-semibold">Notifications</h3>
            {visibleNotifications.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleClearAll}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                Clear All
              </Button>
            )}
          </div>

          {/* Notifications List */}
          <ScrollArea className="flex-1">
            {visibleNotifications.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-64 text-muted-foreground">
                <Bell className="h-8 w-8 mb-2 opacity-50" />
                <p className="text-sm">No notifications</p>
              </div>
            ) : (
              <div className="divide-y">
                {visibleNotifications.map((notification) => (
                  <div
                    key={notification.id}
                    className={`p-4 hover:bg-muted/50 transition-colors cursor-pointer ${
                      !notification.seen ? "bg-muted/20" : ""
                    }`}
                    onClick={() => {
                      if (!notification.seen) {
                        handleMarkAsSeen(notification.id);
                      }
                      if (notification.actionUrl) {
                        window.location.href = notification.actionUrl;
                      }
                    }}
                  >
                    <div className="flex items-start gap-3">
                      {/* Icon */}
                      <div className="flex-shrink-0 pt-0.5">
                        {getIcon(notification.type)}
                      </div>

                      {/* Content */}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <p className="font-medium text-sm line-clamp-2">
                            {notification.title}
                          </p>
                          {!notification.seen && (
                            <div className="h-2 w-2 bg-primary rounded-full flex-shrink-0 mt-1.5" />
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground line-clamp-2 mt-1">
                          {notification.message}
                        </p>
                        <p className="text-xs text-muted-foreground/70 mt-1">
                          {formatTime(notification.timestamp)}
                        </p>
                      </div>

                      {/* Close Button */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleClearNotification(notification.id);
                        }}
                        className="flex-shrink-0 p-1 hover:bg-muted rounded transition-colors"
                        title="Dismiss notification"
                      >
                        <X className="h-4 w-4 text-muted-foreground hover:text-foreground" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </ScrollArea>

          {/* Footer - Show mark all as read if unread notifications exist */}
          {unreadCount > 0 && (
            <div className="border-t p-3 flex justify-center">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  visibleNotifications.forEach((n) => {
                    if (!n.seen) {
                      handleMarkAsSeen(n.id);
                    }
                  });
                }}
                className="text-xs"
              >
                <Check className="h-3 w-3 mr-1" />
                Mark all as read
              </Button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
