import React from "react";
import { useQuery } from "@tanstack/react-query";
import { authenticatedRequest } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Monitor, Loader2 } from "lucide-react";

interface KpiKiosksProps {
  timeframe: string;
}

const KpiKiosks: React.FC<KpiKiosksProps> = ({ timeframe }) => {
  const { data: kpiData, isLoading } = useQuery({
    queryKey: ["/api/analytics/business-kpis/kiosks", timeframe],
    queryFn: async () => {
      try {
        return await authenticatedRequest("GET", `/api/analytics/business-kpis?timeRange=${timeframe}&category=kiosks`);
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

  const kiosks = kpiData?.data?.kiosks || { total: 0, active: 0 };
  const total = kiosks.total || 0;
  const active = kiosks.active || 0; 

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">Active Kiosks</CardTitle>
        <Monitor className="h-4 w-4 text-green-500" />
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">{active} / {total}</div>
        <p className="text-xs text-muted-foreground mt-1">
          <span className="text-green-500 font-medium">100%</span> operational
        </p>
      </CardContent>
    </Card>
  );
};

export default KpiKiosks;
