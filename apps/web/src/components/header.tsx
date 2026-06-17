import { Button } from "@/components/ui/button";

import {
  Search,
  Plus,
  Menu,
  LayoutGrid,
  LayoutPanelLeft,
  Activity,
  AlertCircle,
  Brain,
} from "lucide-react";
import { useLocation } from "wouter";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ThemeToggle } from "@/components/theme-toggle";
import { VersionInfoBadge } from "@/components/version-info";
import { useLayout } from "@/contexts/layout-context";
import NotificationCenter, { Notification } from "@/components/notification-center";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { authenticatedRequest, authManager } from "@/lib/auth";
import { useNotifications } from "@/hooks/use-notifications";

interface HeaderProps {
  title: string;
  subtitle?: string;
  onUploadClick?: () => void;
  onSidebarToggle?: () => void;
  isSidebarOpen?: boolean;
}

interface ErrorSearchResult {
  id: string;
  errorType: string;
  message: string;
}

export default function Header({
  title,
  subtitle,
  onUploadClick,
  onSidebarToggle,
  isSidebarOpen,
}: HeaderProps) {
  const [, setLocation] = useLocation();

  const { layoutType, setLayoutType } = useLayout();
  const queryClient = useQueryClient();

  const { 
    notifications, 
    user,
    onMarkAsSeen, 
    onClearNotification, 
    onClearAllNotifications 
  } = useNotifications();



  const toggleLayoutType = () => {
    console.log("🔄 Layout toggle clicked", { currentLayout: layoutType });
    const newLayout = layoutType === "sidebar" ? "topnav" : "sidebar";
    console.log("🔄 Setting new layout to:", newLayout);
    setLayoutType(newLayout);
  };

  return (
    <header className="bg-card border-b border-border px-6 py-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-4">
          {/* Sidebar Toggle Button (only show in sidebar mode) */}
          {layoutType === "sidebar" && onSidebarToggle && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={onSidebarToggle}
                  className="lg:hidden"
                >
                  <Menu className="h-5 w-5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>{isSidebarOpen ? "Close sidebar" : "Open sidebar"}</p>
              </TooltipContent>
            </Tooltip>
          )}

          {/* Title Section */}
          <div>
            <h1 className="text-2xl font-bold">{title}</h1>
            {subtitle && <p className="text-muted-foreground">{subtitle}</p>}
          </div>
        </div>

        <div className="flex items-center space-x-2">
          
          {/* Search Button - Moved to right */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                onClick={() => setLocation("/all-errors")}
                variant="ghost"
                size="icon"
                className="relative group"
                title="Search and browse all errors"
              >
                <Search className="h-4 w-4 transition-transform group-hover:scale-110" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <p>Search errors</p>
            </TooltipContent>
          </Tooltip>

          {/* Layout Toggle Button */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={toggleLayoutType}
                className="hidden sm:flex"
              >
                {layoutType === "sidebar" ? (
                  <LayoutGrid className="h-4 w-4" />
                ) : (
                  <LayoutPanelLeft className="h-4 w-4" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <p>
                Switch to{" "}
                {layoutType === "sidebar" ? "top navigation" : "sidebar"}
              </p>
            </TooltipContent>
          </Tooltip>

          {/* Version Info Badge */}
          <VersionInfoBadge className="hidden md:flex" />

          {/* Theme Toggle */}
          <ThemeToggle />

          {/* Notifications */}
          <NotificationCenter
            notifications={notifications}
            userId={user?.id}
            onClearNotification={onClearNotification}
            onClearAllNotifications={onClearAllNotifications}
            onMarkAsSeen={onMarkAsSeen}
          />

          {/* Real-time Button */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                onClick={() => setLocation("/realtime")}
                variant="ghost"
                size="icon"
                className="relative group"
              >
                <Activity className="h-4 w-4 transition-transform group-hover:scale-110" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <p>Live monitoring</p>
            </TooltipContent>
          </Tooltip>

          {/* Predictive Insights Button */}
          {/* <Tooltip>
            <TooltipTrigger asChild>
              <Button
                onClick={() => setLocation("/predictive-insights")}
                className="flex items-center space-x-2 bg-purple-600 hover:bg-purple-700"
              >
                <Brain className="h-4 w-4" />
                <span className="hidden lg:inline">Predictive</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <p>Predictive RAG 2.0 & Causal Insights</p>
            </TooltipContent>
          </Tooltip> */}

          {/* Upload Button */}
          <Button
            onClick={onUploadClick || (() => setLocation("/upload"))}
            className="flex items-center space-x-2"
          >
            <Plus className="h-4 w-4" />
            <span>Upload Files</span>
          </Button>
        </div>
      </div>
    </header>
  );
}
