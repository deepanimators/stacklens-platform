import { useCallback, useEffect, useMemo, useState } from "react";
import AdaptiveLayout from "@/components/adaptive-layout";
import SyncStatusCard from "@/components/sync-status-card";
import { authenticatedRequest } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { RefreshCw } from "lucide-react";

const syncTargets = [
  {
    key: "confluence",
    name: "Confluence KB",
    description: "Indexes full runbook/page content into training and vector retrieval.",
    endpoint: "/api/integrations/confluence/sync-knowledge-base",
  },
  {
    key: "jira",
    name: "Jira Resolved Issues",
    description: "Imports Done issues and resolution comments as error-to-fix pairs.",
    endpoint: "/api/integrations/jira/sync-training",
  },
  {
    key: "pagerduty",
    name: "PagerDuty Incidents",
    description: "Imports resolved incidents and notes using the PagerDuty REST API key.",
    endpoint: "/api/integrations/pagerduty/sync-incidents",
  },
  {
    key: "slack",
    name: "Slack Incident Threads",
    description: "Mines incident channel threads with a bot token and extracts resolutions.",
    endpoint: "/api/integrations/slack/sync-incident-threads",
  },
];

export default function IntegrationSync() {
  const { toast } = useToast();
  const [runningKey, setRunningKey] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, any>>({});
  const [logs, setLogs] = useState<any[]>([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);

  const resultBySource = useMemo(() => {
    const mapped = { ...results };
    logs.forEach((log) => {
      if (!mapped[log.source]) {
        mapped[log.source] = {
          status: log.status,
          pairsSaved: log.pairsSaved,
          recordsFetched: log.recordsFetched,
          vectorIndexed: log.vectorIndexed,
          error: log.errorMessage,
        };
      }
    });
    return mapped;
  }, [logs, results]);

  const loadLogs = useCallback(async () => {
    setIsLoadingLogs(true);
    try {
      const response = await authenticatedRequest("GET", "/api/integrations/sync-logs?limit=20");
      setLogs(response.data || []);
    } catch {
      setLogs([]);
    } finally {
      setIsLoadingLogs(false);
    }
  }, []);

  const runSync = async (endpoint: string) => {
    const target = syncTargets.find((item) => item.endpoint === endpoint);
    if (!target) return;

    setRunningKey(target.key);
    try {
      const response = await authenticatedRequest("GET", endpoint);
      const result = response.data;
      setResults((current) => ({ ...current, [target.key]: result }));
      if (response.success === false || result?.status === "failed") {
        toast({
          title: `${target.name} sync failed`,
          description: result?.error || "Check integration credentials and sync logs.",
          variant: "destructive",
        });
      } else {
        toast({
          title: `${target.name} sync finished`,
          description: `${result?.pairsSaved ?? 0} training pairs saved`,
        });
      }
      loadLogs();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Sync failed";
      setResults((current) => ({
        ...current,
        [target.key]: { status: "failed", error: message },
      }));
      toast({
        title: `${target.name} sync failed`,
        description: message,
        variant: "destructive",
      });
    } finally {
      setRunningKey(null);
    }
  };

  const runAll = async () => {
    setRunningKey("all");
    try {
      const response = await authenticatedRequest("POST", "/api/integrations/sync-all", { limit: 100 });
      const nextResults: Record<string, any> = {};
      (response.data || []).forEach((result: any) => {
        nextResults[result.source] = result;
      });
      setResults((current) => ({ ...current, ...nextResults }));
      const completed = response.data?.filter((result: any) => result.status !== "failed").length ?? 0;
      const failed = response.data?.filter((result: any) => result.status === "failed").length ?? 0;
      toast({
        title: failed > 0 ? "Integration sync completed with failures" : "Integration sync finished",
        description: `${completed} sources completed${failed > 0 ? `, ${failed} failed` : ""}`,
        variant: failed > 0 ? "destructive" : "default",
      });
      loadLogs();
    } catch (error) {
      toast({
        title: "Integration sync failed",
        description: error instanceof Error ? error.message : "Could not sync integrations",
        variant: "destructive",
      });
    } finally {
      setRunningKey(null);
    }
  };

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  return (
    <AdaptiveLayout
      title="Integration Sync"
      subtitle="Import external operational knowledge into training, suggestions, prediction, and RAG retrieval"
    >
      <div className="space-y-6">
        <div className="flex justify-end gap-3">
          <Button variant="outline" onClick={loadLogs} disabled={isLoadingLogs}>
            <RefreshCw className={isLoadingLogs ? "mr-2 h-4 w-4 animate-spin" : "mr-2 h-4 w-4"} />
            Refresh Logs
          </Button>
          <Button onClick={runAll} disabled={!!runningKey}>
            <RefreshCw className={runningKey === "all" ? "mr-2 h-4 w-4 animate-spin" : "mr-2 h-4 w-4"} />
            Sync All
          </Button>
        </div>

        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {syncTargets.map((target) => (
            <SyncStatusCard
              key={target.key}
              name={target.name}
              description={target.description}
              endpoint={target.endpoint}
              lastResult={resultBySource[target.key]}
              isRunning={runningKey === target.key || runningKey === "all"}
              onRun={runSync}
            />
          ))}
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Recent Sync Runs</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Source</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Fetched</TableHead>
                    <TableHead>Saved</TableHead>
                    <TableHead>Completed</TableHead>
                    <TableHead>Error</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {logs.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center text-muted-foreground">
                        No sync runs recorded yet.
                      </TableCell>
                    </TableRow>
                  ) : logs.map((log) => (
                    <TableRow key={log.id}>
                      <TableCell className="capitalize">{log.source}</TableCell>
                      <TableCell>
                        <Badge variant={log.status === "failed" ? "destructive" : "secondary"}>
                          {log.status}
                        </Badge>
                      </TableCell>
                      <TableCell>{log.recordsFetched ?? 0}</TableCell>
                      <TableCell>{log.pairsSaved ?? 0}</TableCell>
                      <TableCell>{formatDate(log.completedAt || log.startedAt)}</TableCell>
                      <TableCell className="max-w-[320px] truncate">{log.errorMessage || "-"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      </div>
    </AdaptiveLayout>
  );
}

function formatDate(value?: string) {
  if (!value) return "-";
  return new Date(value).toLocaleString();
}
