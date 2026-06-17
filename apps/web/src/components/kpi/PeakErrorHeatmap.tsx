import React from "react";
import { useQuery } from "@tanstack/react-query";
import { authenticatedRequest } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Loader2, Zap, Clock } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HOURS = Array.from({ length: 24 }, (_, i) => i);

const PeakErrorHeatmap: React.FC = () => {
  const { data: heatmapData, isLoading } = useQuery({
    queryKey: ["/api/analytics/peak-error-windows"],
    queryFn: async () => {
      const res = await authenticatedRequest("GET", "/api/analytics/peak-error-windows?timeRange=7d");
      return res.data;
    },
    refetchInterval: 300000,
  });

  if (isLoading) {
    return (
      <Card className="h-full flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </Card>
    );
  }

  // Max value for scaling colors
  const maxCount = Math.max(...(heatmapData?.map((d: any) => d.count) || [1]), 1);

  const getIntensityColor = (count: number) => {
    if (count === 0) return 'bg-slate-100 dark:bg-slate-800/10';
    const intensity = count / maxCount;
    if (intensity > 0.8) return 'bg-red-600 dark:bg-red-500';
    if (intensity > 0.6) return 'bg-red-500/80 dark:bg-red-500/80';
    if (intensity > 0.4) return 'bg-orange-500 dark:bg-orange-500';
    if (intensity > 0.2) return 'bg-orange-400 dark:bg-orange-400';
    return 'bg-orange-200 dark:bg-orange-200/50';
  };

  const getCellData = (day: number, hour: number) => {
    return heatmapData?.find((d: any) => d.dayOfWeek === day && d.hour === hour)?.count || 0;
  };

  return (
    <Card className="font-inter overflow-hidden border-none shadow-premium bg-white dark:bg-slate-900">
      <CardHeader className="flex flex-row items-center justify-between pb-4">
        <div className="space-y-1">
          <CardTitle className="text-xl font-bold flex items-center gap-2">
            <Zap className="w-5 h-5 text-orange-500" />
            Peak Error Windows
          </CardTitle>
          <p className="text-sm text-muted-foreground">Error density by hour and day (Last 7 Days)</p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-muted-foreground">Low</span>
          <div className="flex gap-1">
            <div className="w-3 h-3 rounded-sm bg-orange-200"></div>
            <div className="w-3 h-3 rounded-sm bg-orange-400"></div>
            <div className="w-3 h-3 rounded-sm bg-red-500"></div>
          </div>
          <span className="text-muted-foreground">High</span>
        </div>
      </CardHeader>
      <CardContent className="p-0 sm:p-6">
        <div className="flex flex-col space-y-2 overflow-x-auto pb-4 px-4 sm:px-0">
          <div className="flex items-center ml-8 gap-1 mb-2">
            {HOURS.map(h => (
              <div key={h} className="w-6 text-[10px] text-center text-muted-foreground font-medium">
                {h}h
              </div>
            ))}
          </div>
          
          <div className="space-y-1">
            {DAYS.map((day, dIdx) => (
              <div key={day} className="flex items-center gap-1 group">
                <div className="w-8 text-[11px] font-bold text-muted-foreground">{day}</div>
                {HOURS.map(hour => {
                    const count = getCellData(dIdx, hour);
                    return (
                        <TooltipProvider key={hour}>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <div 
                                        className={`w-6 h-6 rounded-[4px] transition-all hover:ring-2 hover:ring-blue-400 cursor-pointer ${getIntensityColor(count)}`}
                                    />
                                </TooltipTrigger>
                                <TooltipContent>
                                    <div className="text-xs font-bold">
                                        {day}, {hour}:00
                                        <div className="text-blue-200 font-normal">Errors: {count}</div>
                                    </div>
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                    );
                })}
              </div>
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
};

export default PeakErrorHeatmap;
