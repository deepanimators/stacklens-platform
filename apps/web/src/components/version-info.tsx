"use client";

import React, { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Info,
  GitBranch,
  Calendar,
  GitCommit,
  TrendingUp,
  Code2,
  Zap,
  Clock,
  Target,
  Brain,
  Cpu,
  ShieldCheck,
  Layers,
  Sparkles,
  Milestone,
  CheckCircle2,
  Rocket,
  Activity,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useVersionData } from "@/hooks/useVersionData";

interface VersionInfoProps {
  trigger?: React.ReactNode;
  className?: string;
}

export function VersionInfoModal({ trigger, className }: VersionInfoProps) {
  const [activeTab, setActiveTab] = useState("overview");
  const { versionData, loading, error } = useVersionData();

  if (loading) {
    return (
      <Button variant="outline" size="sm" className={className} disabled>
        <Activity className="w-4 h-4 mr-2 animate-spin" />
        Loading...
      </Button>
    );
  }

  if (error || !versionData) {
    return (
      <Button variant="outline" size="sm" className={className} disabled>
        <Info className="w-4 h-4 mr-2" />
        v0.9.8
      </Button>
    );
  }

  const defaultTrigger = (
    <Button variant="outline" size="sm" className={className}>
      <GitBranch className="w-4 h-4 mr-2" />
      v{versionData.version}
    </Button>
  );

  return (
    <Dialog>
      <DialogTrigger asChild>
        {trigger || defaultTrigger}
      </DialogTrigger>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-hidden p-0 gap-0">
        <DialogHeader className="p-6 pb-2">
          <DialogTitle className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="p-2 bg-primary/10 rounded-lg">
                <GitBranch className="w-5 h-5 text-primary" />
              </div>
              <div>
                <div className="text-2xl font-bold">StackLens AI Platform</div>
                <div className="text-sm text-muted-foreground font-normal">Version {versionData.version} (Build {versionData.commitHash})</div>
              </div>
            </div>
            <Badge variant="outline" className="text-sm font-mono h-7">
              {versionData.releaseDate}
            </Badge>
          </DialogTitle>
        </DialogHeader>
        
        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full flex flex-col">
          <div className="px-6 border-b">
            <TabsList className="w-full justify-start h-12 bg-transparent p-0 gap-6">
              <TabsTrigger 
                value="overview" 
                className="data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none px-0 h-12 transition-none"
              >
                Overview
              </TabsTrigger>
              <TabsTrigger 
                value="phases" 
                className="data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none px-0 h-12 transition-none"
              >
                Development
              </TabsTrigger>
              <TabsTrigger 
                value="roadmap" 
                className="data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none px-0 h-12 transition-none"
              >
                Roadmap
              </TabsTrigger>
              <TabsTrigger 
                value="intelligence" 
                className="data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none px-0 h-12 transition-none"
              >
                Intelligence
              </TabsTrigger>
              <TabsTrigger 
                value="performance" 
                className="data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none px-0 h-12 transition-none"
              >
                Performance
              </TabsTrigger>
            </TabsList>
          </div>
          
          <ScrollArea className="h-[65vh]">
            <div className="p-6">
              <TabsContent value="overview" className="mt-0 space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <Card className="bg-muted/30 border-none">
                    <CardContent className="p-4 flex flex-col items-center text-center">
                      <div className="p-3 bg-blue-500/10 rounded-full mb-3">
                        <GitCommit className="w-6 h-6 text-blue-500" />
                      </div>
                      <div className="text-3xl font-bold">{versionData.totalCommits}+</div>
                      <div className="text-sm text-muted-foreground">Git Commits</div>
                    </CardContent>
                  </Card>
                  
                  <Card className="bg-muted/30 border-none">
                    <CardContent className="p-4 flex flex-col items-center text-center">
                      <div className="p-3 bg-green-500/10 rounded-full mb-3">
                        <Calendar className="w-6 h-6 text-green-500" />
                      </div>
                      <div className="text-3xl font-bold">
                        {versionData.projectStart ? Math.floor((new Date().getTime() - new Date(versionData.projectStart).getTime()) / (1000 * 60 * 60 * 24)) : 0}
                      </div>
                      <div className="text-sm text-muted-foreground">Days in Development</div>
                    </CardContent>
                  </Card>
                  
                  <Card className="bg-muted/30 border-none">
                    <CardContent className="p-4 flex flex-col items-center text-center">
                      <div className="p-3 bg-purple-500/10 rounded-full mb-3">
                        <Code2 className="w-6 h-6 text-purple-500" />
                      </div>
                      <div className="text-3xl font-bold">{versionData.statistics?.totalLines || "0"}</div>
                      <div className="text-sm text-muted-foreground">Lines of Code</div>
                    </CardContent>
                  </Card>
                </div>

                <div className="space-y-4">
                  <h3 className="text-base font-semibold flex items-center gap-2">
                    <Zap className="w-5 h-5 text-primary" />
                    Latest Version Highlights
                  </h3>
                  <div className="space-y-3">
                    {(versionData.recentChanges || []).slice(0, 1).map((change, index) => (
                      <div key={index} className="rounded-xl border bg-card p-4">
                        <div className="flex items-center justify-between mb-3">
                          <Badge variant="secondary" className="rounded-md text-sm">v{change.version}</Badge>
                          <span className="text-sm text-muted-foreground">{change.date}</span>
                        </div>
                        <ul className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2">
                          {(change.changes || []).map((item, i) => (
                            <li key={i} className="flex items-start gap-2 text-base text-muted-foreground">
                              <CheckCircle2 className="w-5 h-5 text-green-500 mt-0.5 flex-shrink-0" />
                              {item}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="space-y-4">
                  <h3 className="text-base font-semibold flex items-center gap-2">
                    <Milestone className="w-5 h-5 text-primary" />
                    Key Milestones
                  </h3>
                  <div className="space-y-4">
                    {(versionData.developmentMilestones || []).map((milestone, i) => (
                      <div key={i} className="flex gap-4">
                        <div className="flex flex-col items-center">
                          <div className="w-2.5 h-2.5 rounded-full bg-primary" />
                          {i !== (versionData.developmentMilestones || []).length - 1 && (
                            <div className="w-0.5 grow bg-border my-1" />
                          )}
                        </div>
                        <div className="pb-4">
                          <div className="text-base font-semibold text-primary mb-0.5">{milestone.date}</div>
                          <div className="text-lg font-bold mb-1">{milestone.milestone}</div>
                          <div className="text-base text-muted-foreground leading-relaxed">{milestone.description}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </TabsContent>
              
              <TabsContent value="phases" className="mt-0 space-y-4">
                <div className="relative pl-6 space-y-6 before:absolute before:left-[11px] before:top-2 before:bottom-2 before:w-0.5 before:bg-border">
                  {Object.entries(versionData.phases || {}).toReversed().map(([version, phase], idx) => (
                    <div key={version} className="relative">
                      <div className="absolute -left-[24px] top-1.5 w-4 h-4 rounded-full border-2 border-primary bg-background flex items-center justify-center">
                        {idx === 0 && <div className="w-2 h-2 rounded-full bg-primary animate-pulse" />}
                      </div>
                      <Card className="overflow-hidden border-none shadow-sm bg-muted/20">
                        <CardHeader className="p-4 pb-2 bg-muted/40 flex flex-row items-center justify-between">
                          <div className="space-y-1">
                            <CardTitle className="text-base font-bold flex items-center gap-2">
                              {phase.version} - {phase.description}
                            </CardTitle>
                            <div className="text-xs text-muted-foreground font-mono uppercase tracking-wider">
                              Range: {phase.commitRange}
                            </div>
                          </div>
                          <Badge variant="outline" className="text-xs h-6 bg-background">
                            {phase.date}
                          </Badge>
                        </CardHeader>
                        <CardContent className="p-4 pt-3">
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-1.5 text-base text-muted-foreground">
                            {(phase.features || []).map((feature, i) => (
                              <div key={i} className="flex items-start gap-2">
                                <span className="text-primary mt-0.5">•</span>
                                <span>{feature}</span>
                              </div>
                            ))}
                          </div>
                        </CardContent>
                      </Card>
                    </div>
                  ))}
                </div>
              </TabsContent>
              
              <TabsContent value="roadmap" className="mt-0 space-y-6">
                <Card className="bg-primary/5 border-primary/20">
                  <CardHeader className="p-4 pb-2">
                    <CardTitle className="text-base flex items-center gap-2">
                      <Rocket className="w-5 h-5 text-primary" />
                      Upcoming Innovations
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="p-4 pt-2">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {(versionData.upcomingFeatures || []).map((feature, i) => (
                        <div key={i} className="flex items-center gap-2 p-3 rounded-lg bg-background border text-lg">
                          <Clock className="w-5 h-5 text-orange-500" />
                          {feature}
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>

                <div className="space-y-4">
                  {Object.entries(versionData.roadmap || {}).map(([version, item]) => (
                    <Card key={version} className="relative overflow-hidden">
                      <div className="absolute left-0 top-0 bottom-0 w-1 bg-orange-500" />
                      <CardHeader className="p-4 pb-2 flex flex-row items-center justify-between">
                        <CardTitle className="text-base font-bold flex items-center gap-2">
                          <Target className="w-5 h-5 text-orange-500" />
                          Release v{version}
                        </CardTitle>
                        <Badge variant="outline" className="text-sm text-orange-600 border-orange-200 dark:border-orange-800 bg-orange-50/50">
                          Target: {item.targetDate}
                        </Badge>
                      </CardHeader>
                      <CardContent className="p-4 pt-0">
                        <p className="text-base text-muted-foreground mb-4">{item.description}</p>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          {(item.features || []).map((f, i) => (
                            <div key={i} className="flex items-start gap-2 text-base p-2 rounded bg-muted/30">
                              <CheckCircle2 className="w-4 h-4 text-orange-500 mt-0.5" />
                              {f}
                            </div>
                          ))}
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </TabsContent>
              
              <TabsContent value="intelligence" className="mt-0 space-y-6">
                {versionData.intelligence && (
                  <div className="space-y-6">
                    <Card className="border-none bg-gradient-to-br from-purple-500/5 to-blue-500/5 shadow-none">
                      <CardHeader className="p-4 pb-0">
                        <CardTitle className="text-lg font-bold flex items-center gap-2 text-purple-600 dark:text-purple-400">
                          <Brain className="w-5 h-5" />
                          Architecture: {versionData.intelligence.title}
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="p-4 space-y-6">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                          <div className="space-y-3">
                            <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                              <Sparkles className="w-3.5 h-3.5" />
                              Strategic Highlights
                            </h4>
                            <div className="grid gap-2">
                              {(versionData.intelligence.highlights || []).map((h, i) => (
                                <div key={i} className="text-sm flex items-start gap-2 p-2.5 rounded-lg bg-background border shadow-sm">
                                  <div className="w-1.5 h-1.5 rounded-full bg-purple-500 mt-1.5" />
                                  {h}
                                </div>
                              ))}
                            </div>
                          </div>

                          <div className="space-y-3">
                            <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                              <Layers className="w-3.5 h-3.5" />
                              Intelligence Core
                            </h4>
                            <div className="grid gap-2">
                              {(versionData.intelligence.features || []).map((f, i) => (
                                <div key={i} className="text-sm flex items-start gap-2 p-2.5 rounded-lg bg-background border shadow-sm">
                                  <div className="w-1.5 h-1.5 rounded-full bg-blue-500 mt-1.5" />
                                  {f}
                                </div>
                              ))}
                            </div>
                          </div>
                        </div>

                        <Separator />

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                          <Card className="bg-muted/30 border-none">
                            <CardHeader className="p-3 pb-2">
                              <CardTitle className="text-[10px] font-bold uppercase text-muted-foreground flex items-center gap-2">
                                <Cpu className="w-3 h-3" />
                                Technology Stack
                              </CardTitle>
                            </CardHeader>
                            <CardContent className="p-3 pt-0">
                              <div className="grid grid-cols-2 gap-y-2 text-sm">
                                <span className="text-muted-foreground">Frontend</span>
                                <span className="font-medium">{versionData.intelligence.buildDetails.frontend}</span>
                                <span className="text-muted-foreground">Backend</span>
                                <span className="font-medium">{versionData.intelligence.buildDetails.backend}</span>
                                <span className="text-muted-foreground">Data Store</span>
                                <span className="font-medium">{versionData.intelligence.buildDetails.database}</span>
                                <span className="text-muted-foreground">AI Routing</span>
                                <span className="font-medium text-purple-600 dark:text-purple-400">{versionData.intelligence.buildDetails.aiProvider}</span>
                              </div>
                            </CardContent>
                          </Card>

                          <div className="space-y-3">
                            <div className="p-3 rounded-xl border bg-background/50">
                              <div className="text-xs font-bold uppercase text-primary mb-1">Retrieval (RAG)</div>
                              <p className="text-sm text-muted-foreground leading-relaxed">{versionData.intelligence.aiTuning.ragImplementation}</p>
                            </div>
                            <div className="p-3 rounded-xl border bg-background/50">
                              <div className="text-xs font-bold uppercase text-purple-600 mb-1">Fallback Management</div>
                              <p className="text-sm text-muted-foreground leading-relaxed">{versionData.intelligence.aiTuning.fallbackLogic}</p>
                            </div>
                          </div>
                        </div>

                        <div className="p-4 rounded-xl bg-green-500/5 border border-green-500/20">
                          <div className="text-xs font-bold uppercase text-green-600 mb-1">Feedback & Tuning</div>
                          <p className="text-sm text-muted-foreground leading-relaxed italic">{versionData.intelligence.aiTuning.learningMechanism}</p>
                        </div>
                      </CardContent>
                    </Card>
                  </div>
                )}
              </TabsContent>

              <TabsContent value="performance" className="mt-0 space-y-6">
                <Card className="border-none bg-muted/20">
                  <CardHeader className="p-4 pb-2">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <TrendingUp className="w-4 h-4 text-primary" />
                      Precision Benchmarks
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="p-4 pt-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                      {Object.entries(versionData.statistics?.performanceMetrics || {}).map(([metric, value]) => (
                        <div key={metric} className="p-3 rounded-xl bg-background border shadow-sm">
                          <div className="text-xs uppercase font-bold text-muted-foreground mb-1">
                            {metric.replace(/([A-Z])/g, ' $1')}
                          </div>
                          <div className="text-base font-bold text-primary">{value}</div>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>

                <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                  <div className="p-4 rounded-xl border bg-background text-center">
                    <div className="text-4xl font-black text-green-600 mb-1">{versionData.statistics?.testCoverage}</div>
                    <div className="text-sm text-muted-foreground font-medium">Test Coverage</div>
                  </div>
                  <div className="p-4 rounded-xl border bg-background text-center">
                    <div className="text-4xl font-black text-blue-600 mb-1">{versionData.statistics?.totalLines.split('+')[0]}</div>
                    <div className="text-sm text-muted-foreground font-medium">Lines of Code</div>
                  </div>
                  <div className="p-4 rounded-xl border bg-background text-center">
                    <div className="text-4xl font-black text-purple-600 mb-1">{versionData.totalCommits}</div>
                    <div className="text-sm text-muted-foreground font-medium">Git Commits</div>
                  </div>
                </div>

                <Card className="bg-muted/10 border-dashed">
                  <CardContent className="p-4 text-center text-sm text-muted-foreground italic">
                    Benchmarks are calculated based on standardized local infrastructure (16GB RAM, 8-Core CPU) at 0.9.8 stable build.
                  </CardContent>
                </Card>
              </TabsContent>
            </div>
          </ScrollArea>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

// Compact version info component for display in footers/headers
export function VersionInfoBadge({ className }: { className?: string }) {
  const { versionData, loading } = useVersionData();
  
  if (loading || !versionData) {
    return (
      <Badge variant="outline" className={cn("cursor-pointer animate-pulse", className)}>
        <GitBranch className="w-3 h-3 mr-1" />
        v...
      </Badge>
    );
  }

  return (
    <VersionInfoModal
      className={className}
      trigger={
        <Badge variant="outline" className={cn("cursor-pointer hover:bg-muted font-mono transition-colors", className)}>
          <GitBranch className="w-3 h-3 mr-1 text-primary" />
          v{versionData.version}
        </Badge>
      }
    />
  );
}