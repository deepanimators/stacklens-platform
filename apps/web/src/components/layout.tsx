import { ReactNode } from "react";
import TopNav from "@/components/top-nav";
import Sidebar from "@/components/sidebar";
import { VersionFooter } from "@/components/version-footer";
import { useLayout } from "@/contexts/layout-context";

interface LayoutProps {
  children: ReactNode;
}

export default function Layout({ children }: LayoutProps) {
  const { layoutType } = useLayout();

  return (
    <div className="min-h-screen bg-background flex">
      {/* Sidebar Layout */}
      {layoutType === "sidebar" && (
        <div className="flex w-full">
          <Sidebar />
          <div className="flex-1 flex flex-col">
            <TopNav />
            <main className="flex-1 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 w-full">
              {children}
            </main>
            <VersionFooter />
          </div>
        </div>
      )}

      {/* Top Navigation Layout */}
      {layoutType === "topnav" && (
        <div className="flex flex-col w-full">
          <TopNav />
          <main className="flex-1 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 w-full">
            {children}
          </main>
          <VersionFooter />
        </div>
      )}
    </div>
  );
}