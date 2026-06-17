
import React from "react";
import { useQuery } from "@tanstack/react-query";
import { authenticatedRequest } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { 
  Activity, 
  AlertCircle, 
  CheckCircle2, 
  Clock, 
  AlertTriangle,
  Info,
  Loader2, 
  XCircle 
} from "lucide-react";
import { 
  Tooltip, 
  TooltipContent, 
  TooltipProvider, 
  TooltipTrigger 
} from "@/components/ui/tooltip";

const KioskHealthGrid: React.FC = () => {
  const { data: healthData, isLoading } = useQuery({
    queryKey: ["/api/analytics/kiosk-health"],
    queryFn: async () => {
      const res = await authenticatedRequest("GET", "/api/analytics/kiosk-health");
      return res.data;
    },
    refetchInterval: 30000,
  });

  if (isLoading) {
    return (
      <div className="flex justify-center items-center h-48">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const getStatusIcon = (status: string) => {
    switch (status) {
      case "healthy": return <CheckCircle2 className="w-4 h-4 text-green-500" />;
      case "warning": return <AlertCircle className="w-4 h-4 text-yellow-500" />;
      case "critical": return <XCircle className="w-4 h-4 text-red-500" />;
      default: return null;
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case "healthy": return "bg-green-500/10 text-green-500 border-green-500/20";
      case "warning": return "bg-yellow-500/10 text-yellow-500 border-yellow-500/20";
      case "critical": return "bg-red-500/10 text-red-500 border-red-500/20";
      default: return "";
    }
  };

  return (
    <Card className="col-span-full font-inter">
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <div className="space-y-1">
          <CardTitle className="text-xl font-bold flex items-center gap-2">
            <Activity className="w-5 h-5 text-blue-500" />
            Kiosk Health Monitor
          </CardTitle>
          <p className="text-sm text-muted-foreground">Real-time health status and error impact across all kiosks</p>
        </div>
        <div className="flex items-center gap-2">
          <CardTitle className="text-sm font-medium">System Health Score</CardTitle>
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger>
                <Info className="h-4 w-4 text-muted-foreground cursor-help" />
              </TooltipTrigger>
              <TooltipContent className="max-w-xs transition-all duration-200">
                <p className="text-xs">
                  Calculated based on recent error frequency and heartbeat stability. 
                  <br /><br />
                  • 90-100: Healthy
                  <br />• 70-89: Warning
                  <br />• Below 70: Critical
                </p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-4 mt-4">
          {healthData?.map((kiosk: any) => (
            <TooltipProvider key={kiosk.kioskNumber}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <div 
                    className={`flex flex-col items-center p-3 rounded-xl border transition-all hover:scale-105 cursor-default ${getStatusColor(kiosk.status)}`}
                  >
                    <div className="mb-2">{getStatusIcon(kiosk.status)}</div>
                    <span className="text-xs font-bold truncate w-full text-center">
                      K#{kiosk.kioskNumber}
                    </span>
                    <div className="text-[10px] mt-1 opacity-80">
                      Score: {kiosk.healthScore}
                    </div>
                  </div>
                </TooltipTrigger>
                <TooltipContent className="p-3 w-64 bg-slate-900 text-white border-slate-800">
                  <div className="space-y-2">
                    <div className="flex justify-between items-center border-bottom pb-1 mb-1">
                      <span className="font-bold text-sm">Kiosk {kiosk.kioskNumber}</span>
                      <Badge className={kiosk.status === 'healthy' ? 'bg-green-600' : kiosk.status === 'warning' ? 'bg-yellow-600' : 'bg-red-600'}>
                        {kiosk.status?.toUpperCase() || 'UNKNOWN'}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                      <span className="text-slate-400">Health Score:</span>
                      <span className="font-medium text-right">{kiosk.healthScore}/100</span>
                      <span className="text-slate-400">Recent Errors:</span>
                      <span className="font-medium text-right text-red-400">{kiosk.recentErrors}</span>
                      <span className="text-slate-400">Last Heartbeat:</span>
                      <span className="font-medium text-right">
                        {kiosk.lastHeartbeat ? new Date(kiosk.lastHeartbeat).toLocaleTimeString() : 'Never'}
                      </span>
                    </div>
                  </div>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          ))}
        </div>
      </CardContent>
    </Card>
  );
};

export default KioskHealthGrid;
