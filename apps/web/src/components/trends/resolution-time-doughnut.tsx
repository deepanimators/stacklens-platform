import React from "react";
import { Doughnut } from "react-chartjs-2";

interface ResolutionTimeDoughnutProps {
  distribution: Record<string, number>;
  averageTime: number;
  totalResolved: number;
}

const ResolutionTimeDoughnut: React.FC<ResolutionTimeDoughnutProps> = ({ 
  distribution,
  averageTime,
  totalResolved
}) => {
  return (
    <>
      <div className="h-64">
        <Doughnut
          data={{
            labels: Object.keys(distribution),
            datasets: [
              {
                data: Object.values(distribution),
                backgroundColor: [
                  "#22c55e",
                  "#3b82f6",
                  "#f59e42",
                  "#ef4444",
                  "#8b5cf6",
                ],
                borderWidth: 2,
                borderColor: "#ffffff",
              },
            ],
          }}
          options={{
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: { position: "bottom" },
              tooltip: {
                callbacks: {
                  label: (context) => {
                    const percentage = totalResolved > 0 
                      ? ((context.parsed / totalResolved) * 100).toFixed(1) 
                      : "0.0";
                    return `${context.label}: ${context.parsed} errors (${percentage}%)`;
                  },
                },
              },
            },
          }}
        />
      </div>
      <div className="mt-4 text-center">
        <div className="text-2xl font-bold">
          {averageTime.toFixed(1)}h
        </div>
        <div className="text-sm text-muted-foreground">
          Average Resolution Time
        </div>
      </div>
    </>
  );
};

export default ResolutionTimeDoughnut;
