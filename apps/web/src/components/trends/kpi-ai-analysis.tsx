import React from "react";
import { useQuery } from "@tanstack/react-query";
import { authenticatedRequest } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Zap, Loader2 } from "lucide-react";

interface KpiAiAnalysisProps {
  timeframe: string;
}

const KpiAiAnalysis: React.FC<KpiAiAnalysisProps> = ({ timeframe }) => {
  const { data: kpiData, isLoading } = useQuery({
    queryKey: ["/api/analytics/business-kpis/ai", timeframe],
    queryFn: async () => {
      try {
        return await authenticatedRequest("GET", `/api/analytics/business-kpis?timeRange=${timeframe}&category=ai`);
      } catch (error) {
        console.error("KPI fetch error:", error);
        return null;
      }
    },
    refetchInterval: 60000,
  });

  if (isLoading) {
    return (
      <Card className="flex justify-center items-center h-[120px]">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </Card>
    );
  }

  const ai = kpiData?.data?.ai || { handled: 0, coverage: 0 };
  const handled = ai.handled || 0;
  const coverage = ai.coverage || 0;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">AI Analysis</CardTitle>
        <Zap className="h-4 w-4 text-purple-500" />
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">{handled}</div>
        <p className="text-xs text-muted-foreground mt-1">
          <span className="text-purple-500 font-medium">{coverage}%</span> coverage
        </p>
      </CardContent>
    </Card>
  );
};

export default KpiAiAnalysis;
