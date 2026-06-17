import React from "react";
import { useQuery } from "@tanstack/react-query";
import { authenticatedRequest } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CheckCircle2, Loader2 } from "lucide-react";

interface KpiResolutionsProps {
  timeframe: string;
}

const KpiResolutions: React.FC<KpiResolutionsProps> = ({ timeframe }) => {
  const { data: kpiData, isLoading } = useQuery({
    queryKey: ["/api/analytics/business-kpis/resolutions", timeframe],
    queryFn: async () => {
      try {
        return await authenticatedRequest("GET", `/api/analytics/business-kpis?timeRange=${timeframe}&category=resolutions`);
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

  const resolutions = kpiData?.data?.resolutions || { resolved: 0, rate: 0, mttd: 0 };
  const resolved = resolutions.resolved || 0;
  const rate = resolutions.rate || 0;
  const mttd = resolutions.mttd ?? resolutions.mttr ?? 0;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">Errors Resolution</CardTitle>
        <CheckCircle2 className="h-4 w-4 text-green-500" />
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">{resolved} ({rate.toFixed(1)}%)</div>
        <p className="text-xs text-muted-foreground mt-1">
          MTTD: <span className="font-medium" title="Mean Time To Detect">{mttd}ms</span>
        </p>
      </CardContent>
    </Card>
  );
};

export default KpiResolutions;

