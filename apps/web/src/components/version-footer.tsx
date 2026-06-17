"use client";

import React, { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  GitBranch,
  Calendar,
  GitCommit,
  Clock,
  Milestone,
  TrendingUp,
  Code2,
  Zap,
  Shield,
  Database,
  Brain,
  Activity,
  CheckCircle,
  AlertCircle,
  AlertTriangle,
  Circle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useVersionData } from "@/hooks/useVersionData";

import { VersionInfoModal } from "@/components/version-info";

interface VersionFooterProps {
  className?: string;
}

export function VersionFooter({ className }: VersionFooterProps) {
  const { versionData, loading } = useVersionData();

  if (loading || !versionData) {
    return (
      <footer className={cn("border-t bg-muted/50 py-4 px-6", className)}>
        <div className="flex items-center justify-between max-w-7xl mx-auto">
          <div className="text-sm text-muted-foreground">
            Loading version info...
          </div>
        </div>
      </footer>
    );
  }

  return (
    <footer className={cn("border-t bg-muted/50 py-4 px-6", className)}>
      <div className="flex items-center justify-between max-w-7xl mx-auto">
        <div className="flex items-center gap-4">
          <div className="text-sm text-muted-foreground cursor-default">
            StackLens AI Platform
          </div>
          <Separator orientation="vertical" className="h-4" />
          
          <VersionInfoModal 
            trigger={
              <Button variant="ghost" size="sm" className="h-auto p-1 hover:bg-transparent">
                <Badge variant="secondary" className="gap-1 cursor-pointer hover:bg-secondary/80 transition-colors">
                  <GitBranch className="w-3 h-3" />
                  v{versionData.version}
                </Badge>
              </Button>
            }
          />
        </div>
        
        <div className="text-xs text-muted-foreground select-none">
          © 2026 StackLens AI Platform
        </div>
      </div>
    </footer>
  );
}