import React from "react";
import { useQuery } from "@tanstack/react-query";
import { authenticatedRequest } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Loader2, Brain, Zap, ShieldCheck, Target } from "lucide-react";

const AIPerformanceMetrics: React.FC = () => {
  const { data: aiMetrics, isLoading } = useQuery({
    queryKey: ["/api/analytics/ai-performance"],
    queryFn: async () => {
      const res = await authenticatedRequest("GET", "/api/analytics/ai-performance?timeRange=24h");
      return res.data;
    },
    refetchInterval: 60000,
  });

  if (isLoading) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map(i => (
          <Card key={i} className="h-32 flex items-center justify-center">
            <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
          </Card>
        ))}
      </div>
    );
  }

  const metrics = [
    {
      title: "Avg Response Time",
      value: `${aiMetrics?.avgResponseTime || 0}ms`,
      description: "Latency for AI analysis calls",
      icon: <Clock className="w-5 h-5 text-blue-500" />,
      color: "text-blue-500"
    },
    {
      title: "Fallback Rate",
      value: `${(aiMetrics?.fallbackRate || 0).toFixed(1)}%`,
      description: "Analyses using backup heuristics",
      icon: <Zap className="w-5 h-5 text-yellow-500" />,
      color: "text-yellow-500"
    },
    {
      title: "Coverage Rate",
      value: `${(aiMetrics?.coverageRate || 0).toFixed(1)}%`,
      description: "% of errors analyzed by AI",
      icon: <ShieldCheck className="w-5 h-5 text-green-500" />,
      color: "text-green-500"
    },
    {
        title: "Total AI Analyses",
        value: aiMetrics?.totalAnalyses || 0,
        description: "Successfully processed events",
        icon: <Target className="w-5 h-5 text-purple-500" />,
        color: "text-purple-500"
    }
  ];

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 font-inter">
      {metrics.map((m, i) => (
        <Card key={i} className="bg-white/50 dark:bg-slate-900/50 backdrop-blur-sm border-none shadow-sm">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">{m.title}</CardTitle>
            {m.icon}
          </CardHeader>
          <CardContent>
            <div className={`text-2xl font-bold ${m.color}`}>{m.value}</div>
            <p className="text-[10px] text-muted-foreground mt-1 capitalize">{m.description}</p>
          </CardContent>
        </Card>
      ))}
    </div>
  );
};

// Help helper for Clock icon since it was used in metrics but not imported
const Clock = ({ className }: { className?: string }) => (
    <svg 
        xmlns="http://www.w3.org/2000/svg" 
        width="24" 
        height="24" 
        viewBox="0 0 24 24" 
        fill="none" 
        stroke="currentColor" 
        strokeWidth="2" 
        strokeLinecap="round" 
        strokeLinejoin="round" 
        className={className}
    >
        <circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
    </svg>
);

export default AIPerformanceMetrics;
