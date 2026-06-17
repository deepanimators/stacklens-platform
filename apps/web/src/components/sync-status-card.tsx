import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CheckCircle2, RefreshCw, XCircle } from "lucide-react";

interface SyncStatusCardProps {
  name: string;
  description: string;
  endpoint: string;
  lastResult?: {
    status?: string;
    pairsSaved?: number;
    recordsFetched?: number;
    vectorIndexed?: boolean;
    pgEmbeddingsStored?: number;
    error?: string;
  };
  isRunning?: boolean;
  onRun: (endpoint: string) => void;
}

export default function SyncStatusCard({
  name,
  description,
  endpoint,
  lastResult,
  isRunning,
  onRun,
}: SyncStatusCardProps) {
  const failed = lastResult?.status === "failed" || !!lastResult?.error;
  const completed = lastResult?.status === "completed";

  return (
    <Card>
      <CardHeader className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base">{name}</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">{description}</p>
          </div>
          <Badge variant={failed ? "destructive" : completed ? "default" : "secondary"}>
            {failed ? "Failed" : completed ? "Synced" : "Ready"}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3 text-sm">
          <Metric label="Fetched" value={lastResult?.recordsFetched ?? "-"} />
          <Metric label="Saved" value={lastResult?.pairsSaved ?? "-"} />
          <Metric label="Embeddings" value={lastResult?.pgEmbeddingsStored ?? "-"} />
          <Metric label="Vector" value={lastResult?.vectorIndexed === undefined ? "-" : lastResult.vectorIndexed ? "Ready" : "Skipped"} />
        </div>
        {failed && lastResult?.error && (
          <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
            <XCircle className="mt-0.5 h-4 w-4 flex-none" />
            <span>{lastResult.error}</span>
          </div>
        )}
        {completed && !failed && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-green-500" />
            {lastResult?.vectorIndexed
              ? "Training data, pg embeddings, and vector index updated."
              : "Training data saved. Vector index was skipped or unavailable."}
          </div>
        )}
        <Button className="w-full" onClick={() => onRun(endpoint)} disabled={isRunning}>
          {isRunning ? (
            <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="mr-2 h-4 w-4" />
          )}
          Sync Now
        </Button>
      </CardContent>
    </Card>
  );
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-md border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold">{value}</div>
    </div>
  );
}
