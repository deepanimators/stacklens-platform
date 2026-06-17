import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import AdaptiveLayout from "@/components/adaptive-layout";
import { authenticatedRequest } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type Evaluation = {
  id: number;
  requestId: string;
  errorId?: number | null;
  responseType: string;
  sourceUsed: string;
  confidence?: number | null;
  retrievalSimilarity?: number | null;
  tokenPrecision?: number | null;
  tokenRecall?: number | null;
  tokenF1?: number | null;
  labelPrecision?: number | null;
  labelRecall?: number | null;
  labelF1?: number | null;
  semanticSimilarity?: number | null;
  latencyMs?: number | null;
  evaluationStatus: string;
  createdAt?: string | null;
};

type MetricsResponse = {
  totalResponses?: number;
  evaluatedResponses?: number;
  pendingFeedback?: number;
  averageConfidence?: number;
  averageTokenF1?: number;
  averageLabelF1?: number;
  averageRetrievalSimilarity?: number;
  averageLatencyMs?: number;
  bySource?: Array<{
    source: string;
    count: number;
    averageConfidence?: number;
    averageTokenF1?: number;
  }>;
};

function toNumber(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function percent(value: unknown): string {
  return `${Math.round(toNumber(value) * 100)}%`;
}

function fixed(value: unknown): string {
  return toNumber(value).toFixed(2);
}

function formatDate(value?: string | null): string {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString();
}

function statusVariant(status: string) {
  if (status === "pending_feedback") return "secondary";
  if (/failed|low|rejected/i.test(status)) return "destructive";
  return "default";
}

export default function AIResponseQuality() {
  const { data: metrics, isLoading: metricsLoading } = useQuery<MetricsResponse>({
    queryKey: ["/api/ai/response-metrics"],
    queryFn: () => authenticatedRequest("GET", "/api/ai/response-metrics"),
  });

  const { data: evaluationsData, isLoading: evaluationsLoading } = useQuery<{ evaluations: Evaluation[] }>({
    queryKey: ["/api/ai/response-evaluations", { limit: 100 }],
    queryFn: () => authenticatedRequest("GET", "/api/ai/response-evaluations?limit=100"),
  });

  const evaluations = evaluationsData?.evaluations || [];
  const sourceRows = useMemo(() => metrics?.bySource || [], [metrics]);

  return (
    <AdaptiveLayout
      title="AI Response Quality"
      subtitle="Confidence, F1, retrieval similarity, latency, and feedback status for generated AI responses"
    >
      <div className="space-y-6">
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <MetricCard title="Total Responses" value={metricsLoading ? null : String(metrics?.totalResponses ?? 0)} />
          <MetricCard title="Avg Confidence" value={metricsLoading ? null : percent(metrics?.averageConfidence)} />
          <MetricCard title="Avg Token F1" value={metricsLoading ? null : percent(metrics?.averageTokenF1)} />
          <MetricCard title="Pending Feedback" value={metricsLoading ? null : String(metrics?.pendingFeedback ?? 0)} />
        </div>

        <div className="grid gap-6 xl:grid-cols-[1fr_2fr]">
          <Card>
            <CardHeader>
              <CardTitle>Source Quality</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Source</TableHead>
                      <TableHead>Count</TableHead>
                      <TableHead>Confidence</TableHead>
                      <TableHead>Token F1</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sourceRows.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={4} className="text-center text-muted-foreground">
                          No response metrics recorded yet.
                        </TableCell>
                      </TableRow>
                    ) : sourceRows.map((row) => (
                      <TableRow key={row.source || "unknown"}>
                        <TableCell>{row.source || "unknown"}</TableCell>
                        <TableCell>{row.count}</TableCell>
                        <TableCell>{percent(row.averageConfidence)}</TableCell>
                        <TableCell>{percent(row.averageTokenF1)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Recent AI Responses</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Created</TableHead>
                      <TableHead>Error</TableHead>
                      <TableHead>Source</TableHead>
                      <TableHead>Confidence</TableHead>
                      <TableHead>Token F1</TableHead>
                      <TableHead>Label F1</TableHead>
                      <TableHead>Retrieval</TableHead>
                      <TableHead>Latency</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {evaluationsLoading ? (
                      <TableRow>
                        <TableCell colSpan={9}>
                          <Skeleton className="h-8 w-full" />
                        </TableCell>
                      </TableRow>
                    ) : evaluations.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={9} className="text-center text-muted-foreground">
                          No evaluated AI responses yet.
                        </TableCell>
                      </TableRow>
                    ) : evaluations.map((evaluation) => (
                      <TableRow key={evaluation.id}>
                        <TableCell className="whitespace-nowrap">{formatDate(evaluation.createdAt)}</TableCell>
                        <TableCell>{evaluation.errorId ? `#${evaluation.errorId}` : "-"}</TableCell>
                        <TableCell>{evaluation.sourceUsed || "unknown"}</TableCell>
                        <TableCell>{percent(evaluation.confidence)}</TableCell>
                        <TableCell>{percent(evaluation.tokenF1)}</TableCell>
                        <TableCell>{percent(evaluation.labelF1)}</TableCell>
                        <TableCell>{fixed(evaluation.retrievalSimilarity)}</TableCell>
                        <TableCell>{evaluation.latencyMs ?? 0} ms</TableCell>
                        <TableCell>
                          <Badge variant={statusVariant(evaluation.evaluationStatus) as any}>
                            {evaluation.evaluationStatus}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </AdaptiveLayout>
  );
}

function MetricCard({ title, value }: { title: string; value: string | null }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {value === null ? <Skeleton className="h-8 w-24" /> : <div className="text-2xl font-semibold">{value}</div>}
      </CardContent>
    </Card>
  );
}
