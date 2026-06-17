import React from "react";
import { useQuery } from "@tanstack/react-query";
import { authenticatedRequest } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Loader2, Layers, Smartphone, Monitor } from "lucide-react";
import { PieChart, Pie, Cell, ResponsiveContainer, Legend, Tooltip } from "recharts";

const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#6366f1'];

const VersionDistributionChart: React.FC = () => {
  const { data: distributionData, isLoading } = useQuery({
    queryKey: ["/api/analytics/version-distribution"],
    queryFn: async () => {
      const res = await authenticatedRequest("GET", "/api/analytics/version-distribution");
      return res.data;
    },
    refetchInterval: 60000,
  });

  if (isLoading) {
    return (
      <div className="flex justify-center items-center h-64">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const appData = distributionData?.appVersions?.map((v: any, i: number) => ({
    name: v.version,
    value: v.count,
    color: COLORS[i % COLORS.length]
  })) || [];

  const osData = distributionData?.osVersions?.map((v: any, i: number) => ({
    name: v.version,
    value: v.count,
    color: COLORS[i % COLORS.length]
  })) || [];

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6 font-inter">
      <Card>
        <CardHeader className="flex flex-row items-center gap-2">
          <Smartphone className="w-5 h-5 text-blue-500" />
          <CardTitle className="text-lg font-bold">POS App Versions</CardTitle>
        </CardHeader>
        <CardContent className="h-[300px]">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={appData}
                innerRadius={60}
                outerRadius={80}
                paddingAngle={5}
                dataKey="value"
              >
                {appData.map((entry: any, index: number) => (
                  <Cell key={`cell-${index}`} fill={entry.color} />
                ))}
              </Pie>
              <Tooltip 
                contentStyle={{ backgroundColor: '#0f172a', border: 'none', borderRadius: '8px', color: '#fff' }}
                itemStyle={{ color: '#fff' }}
              />
              <Legend verticalAlign="bottom" height={36}/>
            </PieChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center gap-2">
          <Monitor className="w-5 h-5 text-purple-500" />
          <CardTitle className="text-lg font-bold">OS Distribution</CardTitle>
        </CardHeader>
        <CardContent className="h-[300px]">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={osData}
                innerRadius={60}
                outerRadius={80}
                paddingAngle={5}
                dataKey="value"
              >
                {osData.map((entry: any, index: number) => (
                  <Cell key={`cell-${index}`} fill={entry.color} />
                ))}
              </Pie>
              <Tooltip 
                contentStyle={{ backgroundColor: '#0f172a', border: 'none', borderRadius: '8px', color: '#fff' }}
                itemStyle={{ color: '#fff' }}
              />
              <Legend verticalAlign="bottom" height={36}/>
            </PieChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>
    </div>
  );
};

export default VersionDistributionChart;
