import { useState } from "react";
import AdaptiveLayout from "@/components/adaptive-layout";
import ColumnMapper from "@/components/column-mapper";
import TrainingPreviewTable, {
  TrainingPreviewPair,
  validateTrainingPreviewPair,
} from "@/components/training-preview-table";
import { authenticatedRequest } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Progress } from "@/components/ui/progress";
import { UploadCloud, Columns3, Table2, Brain, CheckCircle2, Wand2 } from "lucide-react";

interface UploadSessionData {
  sessionId: string;
  fileName: string;
  kind: "structured" | "unstructured";
  headers: string[];
  previewRows: Record<string, string>[];
  suggestedMapping: Record<string, string> | null;
  rawTextPreview: string | null;
  pairs: TrainingPreviewPair[];
  stats: {
    total: number;
    valid: number;
    invalid: number;
  };
  requiresMapping: boolean;
}

export default function TrainingUpload() {
  const { toast } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [session, setSession] = useState<UploadSessionData | null>(null);
  const [pairs, setPairs] = useState<TrainingPreviewPair[]>([]);
  const [mapping, setMapping] = useState<Record<string, string | undefined>>({});
  const [isUploading, setIsUploading] = useState(false);
  const [isMapping, setIsMapping] = useState(false);
  const [isTraining, setIsTraining] = useState(false);
  const [trainingResult, setTrainingResult] = useState<any>(null);

  const uploadFile = async () => {
    if (!file) return;
    setIsUploading(true);
    setTrainingResult(null);

    try {
      const formData = new FormData();
      formData.append("file", file);
      const result = await authenticatedRequest("POST", "/api/training/data-upload", formData);
      const data = result.data as UploadSessionData;
      setSession(data);
      setPairs(data.pairs || []);
      setMapping(data.suggestedMapping || {});
      toast({
        title: "Training file parsed",
        description: `${data.stats.total} candidate pairs found`,
      });
    } catch (error) {
      toast({
        title: "Upload failed",
        description: error instanceof Error ? error.message : "Could not parse training file",
        variant: "destructive",
      });
    } finally {
      setIsUploading(false);
    }
  };

  const applyMapping = async (mappingOverride?: Record<string, string | undefined>) => {
    if (!session) return;
    const nextMapping = mappingOverride || mapping;
    setIsMapping(true);

    try {
      const result = await authenticatedRequest("POST", "/api/training/data-upload/map", {
        sessionId: session.sessionId,
        ...nextMapping,
      });
      const data = result.data as UploadSessionData;
      setSession(data);
      setPairs(data.pairs || []);
      toast({
        title: "Columns mapped",
        description: `${data.stats.valid} valid pairs ready for review`,
      });
    } catch (error) {
      toast({
        title: "Mapping failed",
        description: error instanceof Error ? error.message : "Could not apply column mapping",
        variant: "destructive",
      });
    } finally {
      setIsMapping(false);
    }
  };

  const useDetectedMapping = () => {
    if (!session?.suggestedMapping) return;
    setMapping(session.suggestedMapping);
    applyMapping(session.suggestedMapping);
  };

  const confirmAndTrain = async () => {
    if (!session) return;
    setIsTraining(true);
    setTrainingResult(null);

    try {
      const result = await authenticatedRequest("POST", "/api/training/data-upload/confirm", {
        sessionId: session.sessionId,
        pairs,
      });
      setTrainingResult(result.data);
      toast({
        title: "Training completed",
        description: `${result.data.savedCount} pairs saved and training was triggered`,
      });
    } catch (error) {
      toast({
        title: "Training failed",
        description: error instanceof Error ? error.message : "Could not complete training",
        variant: "destructive",
      });
    } finally {
      setIsTraining(false);
    }
  };

  const validCount = pairs.filter((pair) => validateTrainingPreviewPair(pair).length === 0).length;
  const hasSuggestedMapping = !!session?.suggestedMapping?.errorColumn && !!session?.suggestedMapping?.suggestionColumn;

  return (
    <AdaptiveLayout
      title="Training Upload"
      subtitle="Upload manual training data for suggestion, prediction, and RAG models"
    >
      <div className="space-y-6">
        <div className="grid gap-4 md:grid-cols-4">
          <StatusCard icon={UploadCloud} label="Upload" active={!session} complete={!!session} />
          <StatusCard icon={Columns3} label="Map" active={!!session?.requiresMapping} complete={!!session && !session.requiresMapping} />
          <StatusCard icon={Table2} label="Preview" active={!!session && pairs.length > 0} complete={!!trainingResult} />
          <StatusCard icon={Brain} label="Train" active={isTraining} complete={!!trainingResult} />
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Upload Training File</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row">
              <Input
                type="file"
                accept=".xlsx,.xls,.csv,.txt,.log,.json,.docx,.pdf"
                onChange={(event) => setFile(event.target.files?.[0] || null)}
              />
              <Button onClick={uploadFile} disabled={!file || isUploading}>
                {isUploading ? "Parsing..." : "Upload"}
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">
              Supported formats: Excel, CSV, TXT, JSON lines, logs, DOCX, and PDF. Max file size is 50 MB.
            </p>
          </CardContent>
        </Card>

        {session && session.kind === "structured" && (
          <Card>
            <CardHeader>
              <CardTitle>Column Mapping</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <ColumnMapper
                headers={session.headers}
                value={mapping}
                onChange={setMapping}
                onApply={() => applyMapping()}
                disabled={isMapping}
              />
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-muted-foreground">
                  Required: map one column to error text and one column to the suggested fix.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={useDetectedMapping}
                  disabled={isMapping || !hasSuggestedMapping}
                >
                  <Wand2 className="mr-2 h-4 w-4" />
                  Use Detected Mapping
                </Button>
              </div>
              {session.previewRows.length > 0 && (
                <div className="grid gap-2 text-xs md:grid-cols-5">
                  {session.previewRows.slice(0, 5).map((row, index) => (
                    <div key={index} className="rounded-md border p-3">
                      {Object.entries(row).slice(0, 5).map(([key, value]) => (
                        <div key={key} className="truncate">
                          <span className="font-medium">{key}:</span> {value}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {session?.rawTextPreview && (
          <Alert>
            <AlertDescription>
              Unstructured text parsed with structured rules or AI extraction. Review every extracted pair before training.
            </AlertDescription>
          </Alert>
        )}

        {session && (
          <Card>
            <CardHeader>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle>Preview Extracted Pairs</CardTitle>
                <div className="flex gap-2">
                  <Badge variant="secondary">{pairs.length} extracted</Badge>
                  <Badge variant="secondary">{validCount} valid</Badge>
                  <Badge variant={pairs.length - validCount > 0 ? "destructive" : "secondary"}>
                    {pairs.length - validCount} invalid
                  </Badge>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {pairs.length > 0 ? (
                <TrainingPreviewTable pairs={pairs} onChange={setPairs} />
              ) : (
                <Alert>
                  <AlertDescription>
                    No usable pairs were extracted yet. Adjust column mapping or upload a file with error and suggestion content.
                  </AlertDescription>
                </Alert>
              )}
              <Button onClick={confirmAndTrain} disabled={validCount === 0 || isTraining}>
                {isTraining ? "Training..." : "Confirm & Train"}
              </Button>
              {isTraining && <Progress value={65} />}
            </CardContent>
          </Card>
        )}

        {trainingResult && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-green-500" />
                Training Result
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 md:grid-cols-3">
              <Metric label="Saved Pairs" value={trainingResult.savedCount} />
              <Metric label="Vector Indexed" value={trainingResult.vectorIndexed ? "Yes" : "No"} />
              <Metric
                label="Prediction Accuracy"
                value={formatPercent(trainingResult.predictionTraining?.accuracy)}
              />
              <Metric
                label="Suggestion Accuracy"
                value={formatPercent(trainingResult.suggestionTraining?.accuracy)}
              />
              <Metric
                label="Precision"
                value={formatPercent(trainingResult.predictionTraining?.precision)}
              />
              <Metric
                label="Recall"
                value={formatPercent(trainingResult.predictionTraining?.recall)}
              />
            </CardContent>
          </Card>
        )}
      </div>
    </AdaptiveLayout>
  );
}

function StatusCard({
  icon: Icon,
  label,
  active,
  complete,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  active?: boolean;
  complete?: boolean;
}) {
  return (
    <div className={`rounded-md border p-4 ${active ? "border-primary" : ""}`}>
      <Icon className="mb-2 h-5 w-5 text-muted-foreground" />
      <div className="flex items-center justify-between">
        <span className="font-medium">{label}</span>
        {complete && <CheckCircle2 className="h-4 w-4 text-green-500" />}
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-md border p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold">{value ?? "n/a"}</p>
    </div>
  );
}

function formatPercent(value?: number) {
  if (typeof value !== "number") return "n/a";
  return `${Math.round(value * 100)}%`;
}
