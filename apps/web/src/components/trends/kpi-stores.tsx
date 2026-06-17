import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { authenticatedRequest } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Store, Loader2, AlertCircle } from "lucide-react";

interface KpiStoresProps {
  timeframe: string;
}

const KpiStores: React.FC<KpiStoresProps> = ({ timeframe }) => {
  const [showPopup, setShowPopup] = useState(false);

  const { data: kpiData, isLoading } = useQuery({
    queryKey: ["/api/analytics/business-kpis/stores", timeframe],
    queryFn: async () => {
      try {
        return await authenticatedRequest("GET", `/api/analytics/business-kpis?timeRange=${timeframe}&category=stores`);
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

  const stores = kpiData?.data?.stores || { total: 0, affected: 0, affectedStoreList: [] };
  const total = stores.total || 0;
  const affected = stores.affected || 0;
  const affectedStoreList: { storeNumber: string; name: string }[] = stores.affectedStoreList || [];

  return (
    <Card className="relative">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">Stores Affected</CardTitle>
        <Store className="h-4 w-4 text-blue-500" />
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">{affected} / {total}</div>
        <p
          className="text-xs text-muted-foreground mt-1 relative inline-block"
          onMouseEnter={() => affected > 0 && setShowPopup(true)}
          onMouseLeave={() => setShowPopup(false)}
        >
          <span className={`${affected > 0 ? "text-red-500 font-medium cursor-pointer underline decoration-dotted" : "text-green-500"}`}>
            {affected > 0 ? `${affected} store${affected > 1 ? "s" : ""}` : "No stores"}
          </span>
          {" "}reporting issues

          {/* Hover Popup */}
          {showPopup && affectedStoreList.length > 0 && (
            <div
              className="absolute z-50 bottom-full mb-2 left-0 min-w-[200px] max-w-[280px] bg-popover border border-border rounded-lg shadow-xl p-3 text-left animate-in fade-in-0 zoom-in-95"
              style={{ pointerEvents: "none" }}
            >
              <div className="flex items-center gap-2 mb-2 pb-2 border-b border-border">
                <AlertCircle className="h-3.5 w-3.5 text-red-500 flex-shrink-0" />
                <span className="text-xs font-semibold text-foreground">Affected Stores</span>
              </div>
              <ul className="space-y-1">
                {affectedStoreList.map((store, idx) => (
                  <li key={idx} className="flex items-center gap-2 text-xs">
                    <span className="w-2 h-2 rounded-full bg-red-500 flex-shrink-0" />
                    <span className="font-medium text-foreground">{store.name}</span>
                    {store.storeNumber && (
                      <span className="text-muted-foreground ml-auto">#{store.storeNumber}</span>
                    )}
                  </li>
                ))}
              </ul>
              {/* Popup arrow */}
              <div className="absolute -bottom-[5px] left-4 w-2 h-2 bg-popover border-r border-b border-border rotate-45" />
            </div>
          )}
        </p>
      </CardContent>
    </Card>
  );
};

export default KpiStores;
