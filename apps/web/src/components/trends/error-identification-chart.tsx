import React from "react";
import { Line } from "react-chartjs-2";

interface ErrorIdentificationChartProps {
  data: any[];
}

const ErrorIdentificationChart: React.FC<ErrorIdentificationChartProps> = ({ data }) => {
  return (
    <Line
      data={{
        labels: data.map((item: any) => item.period),
        datasets: [
          {
            label: "ML Detected",
            data: data.map((item: any) => item.detection_methods?.ml_detected || 0),
            borderColor: "#3b82f6",
            backgroundColor: "rgba(59,130,246,0.1)",
            fill: true,
            tension: 0.4,
          },
          {
            label: "Pattern Matched",
            data: data.map((item: any) => item.detection_methods?.pattern_matched || 0),
            borderColor: "#10b981",
            backgroundColor: "rgba(16,185,129,0.1)",
            fill: true,
            tension: 0.4,
          },
          {
            label: "AI Suggested",
            data: data.map((item: any) => item.detection_methods?.ai_suggested || 0),
            borderColor: "#8b5cf6",
            backgroundColor: "rgba(139,92,246,0.1)",
            fill: true,
            tension: 0.4,
          },
          {
            label: "User Reported",
            data: data.map((item: any) => item.detection_methods?.user_reported || 0),
            borderColor: "#f59e42",
            backgroundColor: "rgba(245,158,66,0.1)",
            fill: true,
            tension: 0.4,
          },
        ],
      }}
      options={{
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: "top" },
          tooltip: {
            mode: "index",
            intersect: false,
          },
        },
        scales: {
          x: {
            display: true,
            title: {
              display: true,
              text: "Time Period",
            },
          },
          y: {
            beginAtZero: true,
            title: {
              display: true,
              text: "Number of Errors",
            },
          },
        },
        interaction: {
          mode: "nearest",
          axis: "x",
          intersect: false,
        },
      }}
    />
  );
};

export default ErrorIdentificationChart;
