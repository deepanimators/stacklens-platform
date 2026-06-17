import React from "react";
import { useQuery } from "@tanstack/react-query";
import { authenticatedRequest } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Bar } from "react-chartjs-2";
import { Loader2, TrendingUp } from "lucide-react";
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  Title,
  Tooltip,
  Legend,
} from "chart.js";

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarElement,
  Title,
  Tooltip,
  Legend
);

interface AffectedStoresTrendProps {
  timeRange: string;
}

const AffectedStoresTrend: React.FC<AffectedStoresTrendProps> = ({ timeRange }) => {
  const { data: trendData, isLoading } = useQuery({
    queryKey: ["/api/analytics/affected-stores-trend", timeRange],
    queryFn: async () => {
      try {
        return await authenticatedRequest("GET", `/api/analytics/affected-stores-trend?timeRange=${timeRange}`);
      } catch (error) {
        console.error("Trend fetch error:", error);
        return null;
      }
    },
    refetchInterval: 60000,
  });

  if (isLoading) {
    return (
      <Card className="h-[300px] flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </Card>
    );
  }

  const data = trendData?.data || [];
  
  const chartData = {
    labels: data.map((d: any) => {
      const date = new Date(d.timestamp);
      return timeRange === '24h' ? date.getHours() + ':00' : date.toLocaleDateString();
    }),
    datasets: [
      {
        label: "Affected Stores",
        data: data.map((d: any) => d.affectedStores),
        backgroundColor: "rgba(59, 130, 246, 0.6)",
        borderColor: "rgb(59, 130, 246)",
        borderWidth: 1,
        yAxisID: 'y',
      },
      {
        label: "Total Errors",
        data: data.map((d: any) => d.totalErrors),
        backgroundColor: "rgba(239, 68, 68, 0.4)",
        borderColor: "rgb(239, 68, 68)",
        borderWidth: 1,
        yAxisID: 'y1',
      }
    ],
  };

  const options = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        position: 'top' as const,
      },
      tooltip: {
        callbacks: {
          afterBody: (context: any) => {
            const index = context[0].dataIndex;
            const item = data[index];
            if (item && item.stores && item.stores.length > 0) {
              return `\nStores: ${item.stores.join(', ')}`;
            }
            return '';
          }
        }
      }
    },
    scales: {
      y: {
        type: 'linear' as const,
        display: true,
        position: 'left' as const,
        title: {
          display: true,
          text: 'Stores'
        },
        beginAtZero: true,
        ticks: {
          stepSize: 1
        }
      },
      y1: {
        type: 'linear' as const,
        display: true,
        position: 'right' as const,
        title: {
          display: true,
          text: 'Errors'
        },
        grid: {
          drawOnChartArea: false,
        },
        beginAtZero: true
      },
    },
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-blue-500" />
          Stores Affected Trend
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="h-[250px]">
          {data.length > 0 ? (
            <Bar data={chartData} options={options} />
          ) : (
            <div className="h-full flex items-center justify-center text-muted-foreground italic text-sm">
              No trend data available for this timeframe
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
};

export default AffectedStoresTrend;
