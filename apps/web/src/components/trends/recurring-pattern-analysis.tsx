import React from "react";
import { Activity, TrendingUp, TrendingDown } from "lucide-react";

interface RecurringPatternAnalysisProps {
  patterns: any[];
}

const RecurringPatternAnalysis: React.FC<RecurringPatternAnalysisProps> = ({ patterns }) => {
  return (
    <div className="space-y-4">
      {patterns.map((pattern: any, index: number) => (
        <div key={index} className="p-4 border rounded-lg bg-muted/30">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="md:col-span-2">
              <h4 className="font-semibold mb-2">{pattern.error_pattern}</h4>
              <div className="flex items-center gap-4 text-sm text-muted-foreground">
                <span className="flex items-center gap-1">
                  <Activity className="h-4 w-4" />
                  {pattern.occurrence_count} occurrences
                </span>
                <span className="flex items-center gap-1">
                  {pattern.trend_direction === "increasing" ? (
                    <TrendingUp className="h-4 w-4 text-red-500" />
                  ) : pattern.trend_direction === "decreasing" ? (
                    <TrendingDown className="h-4 w-4 text-green-500" />
                  ) : (
                    <Activity className="h-4 w-4 text-blue-500" />
                  )}
                  {" "}
                  {pattern.trend_direction}
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span>Resolution Rate:</span>
                <span className="font-medium">
                  {typeof pattern.resolution_rate === 'number' ? pattern.resolution_rate.toFixed(1) : 'N/A'}%
                </span>
              </div>
              <div className="flex justify-between text-sm">
                <span>Avg Resolution Time:</span>
                <span className="font-medium">
                  {pattern.avg_resolution_time_hours?.toFixed(1) || "N/A"}h
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-sm font-medium">Severity Distribution:</div>
              <div className="grid grid-cols-2 gap-1 text-xs">
                <span className="text-red-600">
                  Critical: {pattern.severity_distribution?.critical || 0}
                </span>
                <span className="text-orange-600">
                  High: {pattern.severity_distribution?.high || 0}
                </span>
                <span className="text-yellow-600">
                  Medium: {pattern.severity_distribution?.medium || 0}
                </span>
                <span className="text-green-600">
                  Low: {pattern.severity_distribution?.low || 0}
                </span>
              </div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
};

export default RecurringPatternAnalysis;
