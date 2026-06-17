import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Trash2 } from "lucide-react";

export interface TrainingPreviewPair {
  id: string;
  error: string;
  suggestion: string;
  errorType: string;
  severity: string;
  confidence: number;
  validationIssues?: string[];
}

interface TrainingPreviewTableProps {
  pairs: TrainingPreviewPair[];
  onChange: (pairs: TrainingPreviewPair[]) => void;
}

const severities = ["critical", "high", "medium", "low"];

export function validateTrainingPreviewPair(pair: Pick<TrainingPreviewPair, "error" | "suggestion">): string[] {
  const issues: string[] = [];
  if (!pair.error || pair.error.trim().length < 8) issues.push("Error description is too short");
  if (!pair.suggestion || pair.suggestion.trim().length < 8) issues.push("Suggested fix is too short");
  return issues;
}

export default function TrainingPreviewTable({ pairs, onChange }: TrainingPreviewTableProps) {
  const updatePair = (id: string, field: keyof TrainingPreviewPair, value: string) => {
    onChange(pairs.map((pair) => (
      pair.id === id
        ? (() => {
          const nextPair = { ...pair, [field]: value };
          return {
            ...nextPair,
            validationIssues: validateTrainingPreviewPair(nextPair),
          };
        })()
        : pair
    )));
  };

  const deletePair = (id: string) => {
    onChange(pairs.filter((pair) => pair.id !== id));
  };

  return (
    <div className="overflow-x-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="min-w-[260px]">Error</TableHead>
            <TableHead className="min-w-[280px]">Suggestion</TableHead>
            <TableHead className="min-w-[160px]">Type</TableHead>
            <TableHead className="w-[140px]">Severity</TableHead>
            <TableHead className="w-[120px]">Status</TableHead>
            <TableHead className="w-[64px]"></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pairs.slice(0, 100).map((pair) => {
            const isInvalid = !!pair.validationIssues?.length;
            return (
              <TableRow key={pair.id}>
                <TableCell>
                  <Input
                    value={pair.error}
                    onChange={(event) => updatePair(pair.id, "error", event.target.value)}
                  />
                </TableCell>
                <TableCell>
                  <Input
                    value={pair.suggestion}
                    onChange={(event) => updatePair(pair.id, "suggestion", event.target.value)}
                  />
                </TableCell>
                <TableCell>
                  <Input
                    value={pair.errorType}
                    onChange={(event) => updatePair(pair.id, "errorType", event.target.value)}
                  />
                </TableCell>
                <TableCell>
                  <Select
                    value={pair.severity}
                    onValueChange={(value) => updatePair(pair.id, "severity", value)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {severities.map((severity) => (
                        <SelectItem key={severity} value={severity}>
                          {severity}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </TableCell>
                <TableCell>
                  <Badge variant={isInvalid ? "destructive" : "secondary"}>
                    {isInvalid ? "Review" : "Ready"}
                  </Badge>
                </TableCell>
                <TableCell>
                  <Button variant="ghost" size="icon" onClick={() => deletePair(pair.id)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
