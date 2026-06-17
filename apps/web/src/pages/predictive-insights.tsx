import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  Brain, 
  Activity, 
  TrendingUp, 
  Zap, 
  Shield, 
  Cpu, 
  Network, 
  Workflow, 
  Play, 
  Square,
  ChevronRight,
  MessageSquare,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Sparkles,
  Target,
  Link,
  Book
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useQuery } from '@tanstack/react-query';
import { authenticatedRequest } from '@/lib/auth';
import AdaptiveLayout from "@/components/adaptive-layout";

// --- Types ---

interface Agent {
  id: string;
  name: string;
  role: string;
  status: 'idle' | 'analyzing' | 'training' | 'validating';
  progress: number;
  lastAction: string;
}

interface CausalNode {
  id: string;
  label: string;
  fullLabel?: string;
  type: 'error' | 'log' | 'pattern' | 'service' | 'cause' | 'effect' | 'event' | 'dependency' | 'knowledge';
  category?: string;
  severity?: string;
  timestamp?: string;
  x: number;
  y: number;
  z?: number; // Depth for 3D simulation
}

interface CausalLink {
  source: string;
  target: string;
  strength: number;
}

interface LogEntry {
  id: string;
  timestamp: string;
  agent: string;
  message: string;
  type: 'info' | 'success' | 'warning' | 'error';
}

interface AgentStatus {
  id: string;
  name: string;
  status: 'IDLE' | 'BUSY' | 'RETRAINING';
  task: string;
  confidence: number;
}

interface DashboardStats {
  accuracy: number;
  confidence: number;
  recall: number;
  leadTime: string;
  accuracyTrend: string;
  confidenceTrend: string;
  recallTrend: string;
  leadTimeTrend: string;
}

// --- Constants ---

const INITIAL_AGENTS: Agent[] = [
  { id: 'a1', name: 'LogAnalyzer-01', role: 'Context Extraction', status: 'idle', progress: 0, lastAction: 'Standing by' },
  { id: 'a2', name: 'PatternMiner-04', role: 'Clustering', status: 'idle', progress: 0, lastAction: 'Standing by' },
  { id: 'a3', name: 'Correlation-X', role: 'Causal Inference', status: 'idle', progress: 0, lastAction: 'Standing by' },
  { id: 'a4', name: 'Predictor-Beta', role: 'Model Training', status: 'idle', progress: 0, lastAction: 'Standing by' },
  { id: 'a5', name: 'Validator-Prime', role: 'Benchmark Verification', status: 'idle', progress: 0, lastAction: 'Standing by' },
];

const CAUSAL_NODES: CausalNode[] = [
  { id: 'n1', label: 'DB Connection Latency', type: 'cause', severity: 'medium', x: 20, y: 30 },
  { id: 'n2', label: 'Pool Exhaustion', type: 'cause', severity: 'high', x: 40, y: 10 },
  { id: 'n3', label: 'HTTP 504 Gateway Timeout', type: 'event', severity: 'critical', x: 60, y: 40 },
  { id: 'n4', label: 'Service Restart', type: 'effect', severity: 'high', x: 80, y: 20 },
  { id: 'n5', label: 'Transaction Rollback', type: 'effect', severity: 'medium', x: 80, y: 60 },
  { id: 'n6', label: 'API Rate Limiting', type: 'cause', severity: 'medium', x: 10, y: 70 },
  { id: 'n7', label: 'Auth Middleware Delay', type: 'cause', severity: 'low', x: 40, y: 80 },
];

const CAUSAL_LINKS: CausalLink[] = [
  { source: 'n1', target: 'n3', strength: 0.8 },
  { source: 'n2', target: 'n3', strength: 0.9 },
  { source: 'n3', target: 'n4', strength: 0.7 },
  { source: 'n3', target: 'n5', strength: 0.6 },
  { source: 'n6', target: 'n2', strength: 0.5 },
  { source: 'n7', target: 'n3', strength: 0.4 },
];

// --- Sub-components ---

const BenchmarkCard = ({ title, value, icon: Icon, trend, color }: { title: string, value: string, icon: React.ElementType, trend: string, color: string }) => (
  <Card className="bg-card/50 backdrop-blur-sm hover:border-primary/50 transition-colors">
    <CardContent className="p-6 flex items-center space-x-4">
      <div className={`p-3 rounded-xl bg-muted/50 ${color}`}>
        <Icon className="h-6 w-6" />
      </div>
      <div>
        <p className="text-sm font-medium text-muted-foreground">{title}</p>
        <p className="text-2xl font-bold">{value}</p>
      </div>
    </CardContent>
  </Card>
);

export default function PredictiveInsights() {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [selectedNode, setSelectedNode] = useState<CausalNode | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isTraining, setIsTraining] = useState(false);
  const [agents, setAgents] = useState([
    { id: 'p-beta', name: 'Predictor-Beta', status: 'active', progress: 65, lastAction: 'Analyzing causal paths' },
    { id: 'c-x', name: 'Correlation-X', status: 'idle', progress: 100, lastAction: 'Validation complete' },
    { id: 'v-prime', name: 'Validator-Prime', status: 'active', progress: 42, lastAction: 'Verifying graph integrity' }
  ]);
  const { data: statsData } = useQuery<DashboardStats>({
    queryKey: ["/api/dashboard/stats"],
    queryFn: () => authenticatedRequest("GET", "/api/dashboard/stats"),
    refetchInterval: 5000,
  });

  // Fetch Causal Graph data
  const { data: graphData } = useQuery<{ nodes: any[], links: any[] }>({
    queryKey: ["/api/predictive/causal-graph"],
    queryFn: () => authenticatedRequest("GET", "/api/predictive/causal-graph"),
    refetchInterval: 10000, // Refresh graph every 10s
  });

  const [benchmarks, setBenchmarks] = useState({
    accuracy: 94.2,
    confidence: 88.7,
    recall: 91.5,
    leadTime: '12.4s'
  });

  const [causalNodes, setCausalNodes] = useState<CausalNode[]>([]);
  const [causalLinks, setCausalLinks] = useState<CausalLink[]>([]);

  // Sync benchmarks with real data
  useEffect(() => {
    if (statsData) {
      setBenchmarks(prev => ({
        ...prev,
        accuracy: (statsData as any).mlAccuracy * 100 || prev.accuracy,
        confidence: ((statsData as any).mlConfidence || 0.887) * 100,
        recall: ((statsData as any).recall || 0.915) * 100,
      }));
    }
  }, [statsData]);

  // Sync causal graph with real data
  useEffect(() => {
    if (graphData && graphData.nodes) {
      // Map backend nodes to an organic radial/force-inspired layout
      const mappedNodes = graphData.nodes.map((node, index) => {
        const angle = (index / (graphData.nodes.length || 1)) * 2 * Math.PI;
        const radius = 25 + Math.random() * 15; 
        const depth = node.z !== undefined ? node.z : (Math.sin(index * 1.5) * 20); // Simulated Z
        
        // Ensure x and y are always valid numbers
        const x = 50 + Math.cos(angle) * (radius + depth * 0.2);
        const y = 50 + Math.sin(angle) * (radius + depth * 0.2);

        return {
          ...node,
          x: isNaN(x) ? 50 : x,
          y: isNaN(y) ? 50 : y,
          z: isNaN(depth) ? 0 : depth
        };
      });
      setCausalNodes(mappedNodes);
      setCausalLinks(graphData.links || []);
    } else {
      // Fallback/Initial mock nodes if no data found
      setCausalNodes(CAUSAL_NODES);
      setCausalLinks(CAUSAL_LINKS);
    }
  }, [graphData]);

  // --- Swarm Simulation Logic ---
  useEffect(() => {
    let interval: any;
    if (isTraining) {
      // Clear logs when starting
      setLogs([]);
      
      const mockLogs: string[] = [
        "Analyzing ingress traffic for causal patterns...",
        "Correlation-X: Detected latent dependency on Storage-S3",
        "Swarm Intelligence: Clustering error vectors for Store-881",
        "Predictor-Beta: Retraining causal model with 300 new events",
        "Validator-Prime: Benchmarking graph consistency against Knowledge Base",
        "Inferred root cause: DB Connection Pool exhaustion (88% confidence)",
        "Mitigation suggested: Scale connection pool to 50 active nodes",
        "Agent-04: Mapping error propagation from API-Gateway to Auth-Service",
        "Swarm: Knowledge Graph updated with 12 new causal edges",
        "Causal path identified: Store-991 -> Latency -> HTTP-504"
      ];

      let logIndex = 0;
      interval = setInterval(() => {
        if (logIndex < mockLogs.length) {
          const newLog: LogEntry = {
            id: `log-${Date.now()}-${logIndex}`,
            timestamp: new Date().toLocaleTimeString(),
            agent: INITIAL_AGENTS[logIndex % INITIAL_AGENTS.length].name,
            message: mockLogs[logIndex],
            type: (logIndex % 4 === 0) ? 'info' : (logIndex % 3 === 0) ? 'success' : 'warning'
          };
          setLogs(prev => [newLog, ...prev].slice(0, 15));
          logIndex++;
          
          // Also update agent progress
          setAgents(prev => prev.map(a => ({
            ...a,
            progress: Math.min(100, a.progress + Math.random() * 5),
            status: 'active'
          })));
        } else {
          // Reset progress when done or keep it?
          // For infinite feel, maybe loop or just stop
        }
      }, 2000);
    } else {
      setAgents(prev => prev.map(a => ({ ...a, status: 'idle', progress: 0 })));
    }
    return () => clearInterval(interval);
  }, [isTraining]);

  // --- Simulation Logic ---

  const handleNodeDragEnd = (nodeId: string, info: any) => {
    setIsDragging(false);
    // Find the container element to get its width/height for accurate coordinate mapping
    const container = document.querySelector('.graph-container');
    const width = container?.clientWidth || 800; // Fallback to 800
    const height = container?.clientHeight || 500; // Fallback to 500
    
    // Convert pixel offset to viewBox 100x100 points
    const deltaX = (info.offset.x / width) * 100;
    const deltaY = (info.offset.y / height) * 100;

    setCausalNodes(prev => prev.map(n => {
      if (n.id === nodeId) {
        return {
          ...n,
          x: Math.max(5, Math.min(95, n.x + deltaX)),
          y: Math.max(5, Math.min(95, n.y + deltaY))
        };
      }
      return n;
    }));
  };

  const getNodeColor = (type: string) => {
    switch (type) {
      case 'error': return '#ef4444';
      case 'log': return '#3b82f6';
      case 'pattern': return '#a855f7';
      case 'service': return '#10b981';
      case 'cause': return '#f97316';
      case 'effect': return '#06b6d4';
      case 'dependency': return '#94a3b8';
      case 'knowledge': return '#f472b6';
      default: return '#64748b';
    }
  };

  const getNodeIcon = (type: string) => {
    switch (type) {
      case 'error': return AlertTriangle;
      case 'log': return Activity;
      case 'pattern': return Sparkles;
      case 'service': return Cpu;
      case 'dependency': return Link;
      case 'knowledge': return Book;
      default: return Target;
    }
  };

  return (
    <AdaptiveLayout>
      <div className="space-y-6">
        {/* Header Section */}
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight bg-gradient-to-r from-primary to-blue-600 bg-clip-text text-transparent">
              Predictive Insights v2.0
            </h1>
            <p className="text-muted-foreground mt-1">
              Autonomous Agentic GraphRAG System for Causal Error Intelligence
            </p>
          </div>
          <div className="flex items-center space-x-3">
            <Button 
              size="lg" 
              variant={isTraining ? "destructive" : "default"}
              onClick={() => setIsTraining(!isTraining)}
              className="rounded-full px-8 shadow-lg shadow-primary/20 transition-all active:scale-95"
            >
              {isTraining ? (
                <>
                  <Square className="mr-2 h-4 w-4 fill-current" />
                  Stop Training
                </>
              ) : (
                <>
                  <Play className="mr-2 h-4 w-4 fill-current" />
                  Initialize Swarm
                </>
              )}
            </Button>
            {isTraining && (
              <div className="flex items-center space-x-2 px-4 py-2 bg-primary/10 rounded-full animate-pulse border border-primary/20">
                <Sparkles className="h-4 w-4 text-primary" />
                <span className="text-xs font-semibold text-primary">SWARM ACTIVE</span>
              </div>
            )}
          </div>
        </div>

        {/* Top Stats Grid */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[
            { label: 'Model Accuracy', value: `${benchmarks.accuracy.toFixed(2)}%`, icon: Target, color: 'text-green-500' },
            { label: 'Agent Confidence', value: `${benchmarks.confidence.toFixed(2)}%`, icon: Shield, color: 'text-blue-500' },
            { label: 'RAG Recall', value: `${benchmarks.recall.toFixed(2)}%`, icon: Network, color: 'text-purple-500' },
            { label: 'Prediction Lead', value: benchmarks.leadTime, icon: Clock, color: 'text-orange-500' },
          ].map((stat, i) => (
            <Card key={i} className="bg-card/50 backdrop-blur-sm hover:border-primary/50 transition-colors">
              <CardContent className="p-6 flex items-center space-x-4">
                <div className={`p-3 rounded-xl bg-muted/50 ${stat.color}`}>
                  <stat.icon className="h-6 w-6" />
                </div>
                <div>
                  <p className="text-sm font-medium text-muted-foreground">{stat.label}</p>
                  <p className="text-2xl font-bold">{stat.value}</p>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Main Visualizer: Causal Knowledge Graph */}
          <Card className="lg:col-span-2 overflow-hidden border-2 border-primary/10">
            <CardHeader className="border-b bg-muted/30">
              <div className="flex justify-between items-center">
                <div>
                  <CardTitle className="text-lg flex items-center">
                    <Workflow className="mr-2 h-5 w-5 text-primary" />
                    Causal Knowledge Graph (GraphRAG)
                  </CardTitle>
                  <CardDescription>Visualizing agent-inferred relationships and error propagation</CardDescription>
                </div>
                <Badge variant="outline" className="bg-background/50">
                  {causalNodes.length} Nodes • {causalLinks.length} Edges
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="p-0 bg-slate-950 relative h-[600px] group graph-container">
              <div className="absolute inset-0 overflow-hidden">
                <svg viewBox="0 0 100 100" className="w-full h-full">
                  {/* Connections */}
                  {causalLinks.map((link, i) => {
                    const source = causalNodes.find(n => n.id === link.source)!;
                    const target = causalNodes.find(n => n.id === link.target)!;
                    if (!source || !target) return null;
                    
                    const isRelevant = selectedNode && (selectedNode.id === link.source || selectedNode.id === link.target);

                    return (
                      <motion.line
                        key={`link-${i}`}
                        x1={source.x} y1={source.y}
                        x2={target.x} y2={target.y}
                        stroke={isRelevant ? "rgba(255, 255, 255, 0.6)" : "rgba(255, 255, 255, 0.1)"}
                        strokeWidth={isRelevant ? 0.8 : 0.4}
                        initial={{ pathLength: 0 }}
                        animate={{ pathLength: 1 }}
                        transition={{ duration: 1 }}
                      />
                    );
                  })}
                  
                  {/* Nodes with Depth Simulation & Interactivity */}
                  {causalNodes.filter(n => n.x !== undefined && n.y !== undefined).sort((a, b) => (a.z || 0) - (b.z || 0)).map((node) => {
                    const zScale = Math.max(0.5, 1 + (node.z || 0) / 100);
                    const opacity = Math.min(1, Math.max(0.2, 0.4 + ((node.z || 0) + 20) / 40));
                    const baseRadius = (['error', 'event'].includes(node.type)) ? 4 : 3;
                    const isSelected = selectedNode?.id === node.id;
                    const color = getNodeColor(node.type);
                    
                    // Final safety check for radius
                    const finalRadius = (isNaN(baseRadius * zScale) || baseRadius * zScale <= 0) ? 3 : (baseRadius * zScale);
                    
                    return (
                      <motion.g 
                        key={node.id}
                        drag
                        dragMomentum={false}
                        dragConstraints={{ left: 0, right: 100, top: 0, bottom: 100 }}
                        onDragStart={() => setIsDragging(true)}
                        onDragEnd={(e, info) => handleNodeDragEnd(node.id, info)}
                        onTap={() => !isDragging && setSelectedNode(node)}
                        className="cursor-grab active:cursor-grabbing z-10"
                      >
                        <motion.circle
                          cx={node.x}
                          cy={node.y}
                          r={finalRadius}
                          fill={color}
                          fillOpacity={opacity}
                          stroke={isSelected ? "white" : "none"}
                          strokeWidth={isSelected ? 1 : 0}
                          whileHover={{ r: finalRadius * 1.3, fillOpacity: 1 }}
                          animate={isSelected ? { r: [finalRadius, finalRadius * 1.2, finalRadius] } : {}}
                          transition={isSelected ? { duration: 2, repeat: Infinity } : {}}
                        />
                        {isTraining && (
                          <motion.circle
                            cx={node.x} cy={node.y} r={baseRadius * zScale}
                            fill="none"
                            stroke={color}
                            strokeWidth={0.1}
                            strokeOpacity={opacity * 0.5}
                            animate={{ r: [baseRadius * zScale, baseRadius * zScale * 3], opacity: [opacity, 0] }}
                            transition={{ duration: 2, repeat: Infinity }}
                          />
                        )}
                        <text 
                          x={node.x} 
                          y={node.y + (6 * zScale)} 
                          fontSize={2.2 * zScale} 
                          fill="white" 
                          fillOpacity={opacity}
                          textAnchor="middle"
                          className="pointer-events-none font-semibold select-none shadow-black drop-shadow-lg"
                        >
                          {node.label}
                        </text>
                      </motion.g>
                    );
                  })}
                </svg>
              </div>

              {/* Node Details Panel */}
              <AnimatePresence>
                {selectedNode && (
                  <motion.div
                    initial={{ x: 300, opacity: 0 }}
                    animate={{ x: 0, opacity: 1 }}
                    exit={{ x: 300, opacity: 0 }}
                    className="absolute top-0 right-0 h-full w-64 bg-background/80 backdrop-blur-xl border-l border-white/10 p-4 shadow-2xl z-20 flex flex-col"
                  >
                    <div className="flex justify-between items-center mb-4">
                      <h3 className="font-bold text-sm uppercase flex items-center gap-2">
                        {React.createElement(getNodeIcon(selectedNode.type), { className: "h-4 w-4" })}
                        {selectedNode.type} Details
                      </h3>
                      <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setSelectedNode(null)}>
                        <ChevronRight className="h-4 w-4" />
                      </Button>
                    </div>

                    <ScrollArea className="flex-1 -mx-2 px-2">
                      <div className="space-y-4 py-2">
                        <div>
                          <label className="text-[10px] text-muted-foreground uppercase font-bold">Label</label>
                          <p className="text-sm font-medium leading-tight">{selectedNode.label}</p>
                        </div>

                        {selectedNode.fullLabel && selectedNode.fullLabel !== selectedNode.label && (
                          <div>
                            <label className="text-[10px] text-muted-foreground uppercase font-bold">Full Message</label>
                            <p className="text-[11px] leading-relaxed break-words">{selectedNode.fullLabel}</p>
                          </div>
                        )}

                        <div className="flex gap-4">
                          <div className="flex-1">
                            <label className="text-[10px] text-muted-foreground uppercase font-bold">Severity</label>
                            <Badge variant="outline" className="mt-1 block w-fit">
                              {selectedNode.severity || 'info'}
                            </Badge>
                          </div>
                          <div className="flex-1">
                            <label className="text-[10px] text-muted-foreground uppercase font-bold">Category</label>
                            <p className="text-xs mt-1 capitalize">{selectedNode.category || 'N/A'}</p>
                          </div>
                        </div>

                        {selectedNode.timestamp && (
                          <div>
                            <label className="text-[10px] text-muted-foreground uppercase font-bold">Detected At</label>
                            <p className="text-xs font-mono">{new Date(selectedNode.timestamp).toLocaleString()}</p>
                          </div>
                        )}

                        <div className="pt-2">
                          <Button size="sm" className="w-full text-xs h-8">
                            View Related Logs
                          </Button>
                        </div>
                      </div>
                    </ScrollArea>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Legend Overlay */}
              <div className="absolute bottom-4 left-4 flex flex-col gap-2">
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[9px] text-white/50 bg-black/60 p-2.5 rounded-lg border border-white/10 backdrop-blur-md">
                  <div className="flex items-center gap-1.5"><div className="w-2 h-2 rounded-full" style={{backgroundColor: getNodeColor('error')}} /> Error Node</div>
                  <div className="flex items-center gap-1.5"><div className="w-2 h-2 rounded-full" style={{backgroundColor: getNodeColor('log')}} /> Log Source</div>
                  <div className="flex items-center gap-1.5"><div className="w-2 h-2 rounded-full" style={{backgroundColor: getNodeColor('pattern')}} /> AI Pattern</div>
                  <div className="flex items-center gap-1.5"><div className="w-2 h-2 rounded-full" style={{backgroundColor: getNodeColor('service')}} /> Service</div>
                  <div className="flex items-center gap-1.5"><div className="w-2 h-2 rounded-full" style={{backgroundColor: getNodeColor('dependency')}} /> Dependency</div>
                  <div className="flex items-center gap-1.5"><div className="w-2 h-2 rounded-full" style={{backgroundColor: getNodeColor('knowledge')}} /> Knowledge</div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Side Panel: Agent Swarm */}
          <div className="space-y-6">
            <Card className="h-[280px] border-2 border-primary/10">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold flex items-center">
                  <Cpu className="mr-2 h-4 w-4 text-primary" />
                  Active Agent Swarm
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ScrollArea className="h-[200px] pr-4">
                  <div className="space-y-4">
                    {agents.map((agent) => (
                      <div key={agent.id} className="space-y-1">
                        <div className="flex justify-between items-center text-xs">
                          <span className="font-semibold">{agent.name}</span>
                          <span className={`${agent.status === 'idle' ? 'text-muted-foreground' : 'text-primary font-bold animate-pulse'}`}>
                            {agent.status.toUpperCase()}
                          </span>
                        </div>
                        <Progress value={agent.progress} className="h-1.5" />
                        <div className="text-[10px] text-muted-foreground flex items-center">
                          <ChevronRight className="h-3 w-3" />
                          {agent.lastAction}
                        </div>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              </CardContent>
            </Card>

            <Card className="h-[314px] border-2 border-primary/10">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold flex items-center">
                  <MessageSquare className="mr-2 h-4 w-4 text-primary" />
                  Swarm Activity Log
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ScrollArea className="h-[230px]">
                  <AnimatePresence initial={false}>
                    <div className="space-y-2">
                      {logs.length === 0 ? (
                        <div className="flex flex-col items-center justify-center h-[200px] text-muted-foreground opacity-30">
                          <Activity className="h-10 w-10 mb-2" />
                          <p className="text-sm">Waiting for swarm initiation...</p>
                        </div>
                      ) : (
                        logs.map((log) => (
                          <motion.div
                            key={log.id}
                            initial={{ opacity: 0, x: -10 }}
                            animate={{ opacity: 1, x: 0 }}
                            className="text-[11px] leading-relaxed p-2 rounded bg-muted/30 border-l-2 border-primary/50"
                          >
                            <div className="flex justify-between mb-1">
                              <span className="font-bold text-primary">{log.agent}</span>
                              <span className="text-[9px] opacity-50">{log.timestamp}</span>
                            </div>
                            <div className="flex items-start gap-1.5">
                              {log.type === 'success' && <CheckCircle2 className="h-3 w-3 text-green-500 mt-0.5" />}
                              {log.type === 'warning' && <AlertTriangle className="h-3 w-3 text-orange-500 mt-0.5" />}
                              {log.type === 'info' && <Zap className="h-3 w-3 text-blue-500 mt-0.5" />}
                              <div className="flex-1">{log.message}</div>
                            </div>
                          </motion.div>
                        ))
                      )}
                    </div>
                  </AnimatePresence>
                </ScrollArea>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </AdaptiveLayout>
  );
}
