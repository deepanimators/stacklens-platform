import { Fragment, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChevronDown, ChevronRight, Copy, MonitorSmartphone, Plus } from "lucide-react";
import { Link } from "wouter";
import AdaptiveLayout from "@/components/adaptive-layout";
import { useToast } from "@/hooks/use-toast";
import { authenticatedRequest, authManager } from "@/lib/auth";

// Fleet overview v0 for the kiosk self-healing POC (plan §6, phase 1).

interface FleetKiosk {
  id: number;
  kiosk_number: string;
  kiosk_name: string | null;
  status: "online" | "degraded" | "offline" | "unknown" | null;
  status_changed_at: string | null;
  last_seen_at: string | null;
  agent_version: string | null;
  enrolled_at: string | null;
  store_number: string | null;
  store_name: string | null;
  telemetry_at: string | null;
  cpu: number | null;
  mem: number | null;
  disk: number | null;
  net_ok: boolean | null;
  app_ready: boolean | null;
  app_health_ms: number | null;
  printer_state: string | null;
  spooler_state: string | null;
  lock_state: string | null;
}

interface DeviceEvent {
  event_id: string;
  type: string;
  severity: string | null;
  delivery: "live" | "replayed";
  observed_at: string;
  payload: Record<string, unknown> | null;
}

interface StoreRow {
  id: number;
  storeNumber: string;
  storeName?: string | null;
  name?: string | null;
}

const STATUS_STYLE: Record<string, string> = {
  online: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300",
  degraded: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  offline: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300",
  unknown: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
};

function ago(iso: string | null, now: number): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const pct = (v: number | null) => (v === null || v === undefined ? "–" : `${Math.round(v)}%`);

function StatusBadge({ status }: { status: string | null }) {
  const s = status ?? "unknown";
  return <Badge className={`${STATUS_STYLE[s] ?? STATUS_STYLE.unknown} border-0 capitalize`}>{s}</Badge>;
}

function describeEvent(e: DeviceEvent): string {
  const p = e.payload ?? {};
  if (e.type === "status_change") return `Status ${p.from ?? "?"} → ${p.to ?? "?"} (${p.reason ?? ""})`;
  if (e.type === "app_error") return String(p.line ?? p.message ?? "Kiosk app error");
  if (e.type === "command_result")
    return `Command ${p.command_id} (${p.action ?? "?"}): ${p.status}${p.reason ? `, ${String(p.reason).replace(/_/g, " ")}` : ""}`;
  if (e.type === "lock_found_on_startup") return `Maintenance lock found after the agent restarted (${p.state ?? "held"})`;
  return p.message ? String(p.message) : JSON.stringify(p);
}

function KioskEvents({ kioskId }: { kioskId: number }) {
  const { data, isLoading } = useQuery<{ events: DeviceEvent[] }>({
    queryKey: ["/api/fleet/kiosks", kioskId, "events"],
    queryFn: () => authenticatedRequest("GET", `/api/fleet/kiosks/${kioskId}/events`),
    refetchInterval: 10_000,
  });
  if (isLoading) return <p className="text-sm text-muted-foreground">Loading events…</p>;
  const events = data?.events ?? [];
  if (events.length === 0) return <p className="text-sm text-muted-foreground">No events yet.</p>;
  return (
    <ul className="space-y-1 text-sm">
      {events.slice(0, 15).map((e) => (
        <li key={e.event_id} className="flex gap-3">
          <span className="w-44 shrink-0 text-muted-foreground">{new Date(e.observed_at).toLocaleString()}</span>
          <span className="w-28 shrink-0 font-mono text-xs leading-5">{e.type}</span>
          <span className="min-w-0 flex-1 break-words">{describeEvent(e)}</span>
          {e.delivery === "replayed" && (
            <Badge variant="outline" className="shrink-0">replayed</Badge>
          )}
        </li>
      ))}
    </ul>
  );
}

interface UnmappedSource {
  external_store: string | null;
  external_kiosk: string | null;
  source_types: string[];
  events: number;
  last_seen: string;
  latest_message: string | null;
}

const SOURCE_LABEL: Record<string, string> = {
  pos_api: "POS API",
  log_watcher: "Log watcher",
  simulation: "Simulation",
  upload: "Upload",
};

/**
 * Events from the POS API, log watcher and uploads whose store/kiosk names don't match an enrolled
 * kiosk (plan §3, T12). An admin maps each name pair once; later events then reach that kiosk.
 */
function UnmappedSources({ kiosks, isAdmin, now }: { kiosks: FleetKiosk[]; isAdmin: boolean; now: number }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState<Record<string, string>>({});
  const { data } = useQuery<{ unmapped: UnmappedSource[] }>({
    queryKey: ["/api/fleet/unmapped-sources"],
    queryFn: () => authenticatedRequest("GET", "/api/fleet/unmapped-sources"),
    refetchInterval: 30_000,
  });
  const map = useMutation({
    mutationFn: (v: { row: UnmappedSource; kioskId: number }) =>
      authenticatedRequest("POST", "/api/fleet/source-mappings", {
        sourceType: "any",
        externalStore: v.row.external_store,
        externalKiosk: v.row.external_kiosk,
        kioskId: v.kioskId,
      }),
    onSuccess: (r: { eventsAttached: number }) => {
      toast({ title: "Mapped", description: `${r.eventsAttached} saved event(s) attached. New events go to this kiosk.` });
      queryClient.invalidateQueries({ queryKey: ["/api/fleet/unmapped-sources"] });
    },
    onError: (err: Error) => toast({ title: "Couldn't save mapping", description: err.message, variant: "destructive" }),
  });

  const rows = data?.unmapped ?? [];
  if (rows.length === 0) return null;
  const keyOf = (r: UnmappedSource) => `${r.external_store ?? ""}|${r.external_kiosk ?? ""}`;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Unmapped events</CardTitle>
        <CardDescription>
          Events from the POS API, log watcher or uploads whose store and kiosk names don't match an enrolled kiosk.
          They're saved, but don't reach a kiosk or raise alerts until they're mapped. Mapping never triggers a recovery
          action.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="whitespace-nowrap">Store sent</TableHead>
                <TableHead className="whitespace-nowrap">Kiosk sent</TableHead>
                <TableHead>Source</TableHead>
                <TableHead className="text-right">Events</TableHead>
                <TableHead className="whitespace-nowrap">Last seen</TableHead>
                <TableHead className="whitespace-nowrap">Latest message</TableHead>
                {isAdmin && <TableHead className="min-w-[260px] whitespace-nowrap">Map to kiosk</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => {
                const key = keyOf(r);
                return (
                  <TableRow key={key}>
                    <TableCell className="font-mono text-xs">{r.external_store ?? <span className="text-muted-foreground">none</span>}</TableCell>
                    <TableCell className="font-mono text-xs">{r.external_kiosk ?? <span className="text-muted-foreground">none</span>}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{r.source_types.map((s) => SOURCE_LABEL[s] ?? s).join(", ")}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.events}</TableCell>
                    <TableCell className="whitespace-nowrap">{ago(r.last_seen, now)}</TableCell>
                    <TableCell className="max-w-[320px] truncate text-xs" title={r.latest_message ?? ""}>
                      {r.latest_message ?? "–"}
                    </TableCell>
                    {isAdmin && (
                      <TableCell>
                        <div className="flex gap-2">
                          <Select value={choice[key] ?? ""} onValueChange={(v) => setChoice({ ...choice, [key]: v })}>
                            <SelectTrigger className="h-8 w-[170px]">
                              <SelectValue placeholder="Choose kiosk" />
                            </SelectTrigger>
                            <SelectContent>
                              {kiosks.map((k) => (
                                <SelectItem key={k.id} value={String(k.id)}>
                                  {k.store_number ? `${k.store_number} / ` : ""}
                                  {k.kiosk_number}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <Button
                            size="sm"
                            disabled={!choice[key] || map.isPending}
                            onClick={() => map.mutate({ row: r, kioskId: Number(choice[key]) })}
                          >
                            Map
                          </Button>
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

export default function FleetPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const user = authManager.getUser();
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";

  const [expanded, setExpanded] = useState<number | null>(null);
  const [enrolOpen, setEnrolOpen] = useState(false);
  const [form, setForm] = useState({ storeNumber: "", kioskNumber: "", kioskName: "" });
  const [issued, setIssued] = useState<{ token: string; kioskNumber: string; expiresAt: string } | null>(null);

  const { data, isLoading, error, dataUpdatedAt } = useQuery<{ kiosks: FleetKiosk[]; server_time: string }>({
    queryKey: ["/api/fleet/kiosks"],
    queryFn: () => authenticatedRequest("GET", "/api/fleet/kiosks"),
    refetchInterval: 10_000,
  });

  const { data: stores } = useQuery<StoreRow[]>({
    queryKey: ["/api/stores"],
    queryFn: () => authenticatedRequest("GET", "/api/stores"),
    enabled: enrolOpen,
  });

  const createToken = useMutation({
    mutationFn: () =>
      authenticatedRequest("POST", "/api/fleet/enrolment-tokens", {
        storeNumber: form.storeNumber,
        kioskNumber: form.kioskNumber.trim(),
        ...(form.kioskName.trim() ? { kioskName: form.kioskName.trim() } : {}),
      }),
    onSuccess: (result) => {
      setIssued(result);
      queryClient.invalidateQueries({ queryKey: ["/api/fleet/kiosks"] });
    },
    onError: (err: Error) => toast({ title: "Couldn't create token", description: err.message, variant: "destructive" }),
  });

  const kiosks = data?.kiosks ?? [];
  const now = data?.server_time ? new Date(data.server_time).getTime() + (Date.now() - dataUpdatedAt) : Date.now();
  const counts = useMemo(() => {
    const c = { online: 0, degraded: 0, offline: 0, unknown: 0 } as Record<string, number>;
    // Only kiosks with an enrolled agent have a status.
    for (const k of kiosks) {
      if (!k.enrolled_at) continue;
      c[k.status ?? "unknown"] = (c[k.status ?? "unknown"] ?? 0) + 1;
    }
    return c;
  }, [kiosks]);

  const serverUrl = window.location.origin;
  const agentCommand = issued
    ? `stacklens-agent enroll --server ${serverUrl} --token ${issued.token}`
    : "";

  const closeEnrol = () => {
    setEnrolOpen(false);
    setIssued(null);
    setForm({ storeNumber: "", kioskNumber: "", kioskName: "" });
  };

  return (
    <AdaptiveLayout title="Fleet" subtitle="Kiosks running the StackLens edge agent">
      <div className="container mx-auto space-y-6 p-6">
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {(["online", "degraded", "offline", "unknown"] as const).map((s) => (
            <Card key={s}>
              <CardContent className="flex items-center justify-between p-4">
                <span className="text-sm capitalize text-muted-foreground">{s}</span>
                <span className="text-2xl font-semibold tabular-nums">{counts[s] ?? 0}</span>
              </CardContent>
            </Card>
          ))}
        </div>

        <Card>
          <CardHeader className="flex flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <MonitorSmartphone className="h-5 w-5" /> Kiosks
              </CardTitle>
              <CardDescription>
                {kiosks.filter((k) => !k.enrolled_at).length > 0 &&
                  `${kiosks.filter((k) => !k.enrolled_at).length} kiosk(s) have no agent yet. `}
                Status comes from live heartbeats only. Offline means no live heartbeat for 3 intervals. Refreshes every 10 s.
              </CardDescription>
            </div>
            {isAdmin && (
              <Button onClick={() => setEnrolOpen(true)}>
                <Plus className="mr-2 h-4 w-4" /> Enrol kiosk
              </Button>
            )}
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : error ? (
              <p className="text-sm text-destructive">Couldn't load kiosks: {(error as Error).message}</p>
            ) : kiosks.length === 0 ? (
              <p className="text-sm text-muted-foreground">No kiosks yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <Table className="whitespace-nowrap">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-8" />
                      <TableHead>Store</TableHead>
                      <TableHead>Kiosk</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Last live heartbeat</TableHead>
                      <TableHead>App</TableHead>
                      <TableHead className="text-right">CPU</TableHead>
                      <TableHead className="text-right">Memory</TableHead>
                      <TableHead className="text-right">Disk</TableHead>
                      <TableHead>Printer</TableHead>
                      <TableHead>Agent</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {kiosks.map((k) => {
                      const enrolled = !!k.enrolled_at;
                      const open = expanded === k.id;
                      return (
                        <Fragment key={k.id}>
                          <TableRow
                            className={enrolled ? "cursor-pointer" : "opacity-60"}
                            onClick={() => enrolled && setExpanded(open ? null : k.id)}
                          >
                            <TableCell>
                              {enrolled && (open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />)}
                            </TableCell>
                            <TableCell>{k.store_number ?? "–"}</TableCell>
                            <TableCell>
                              <div className="font-medium">
                                {enrolled ? (
                                  <Link href={`/fleet/${k.id}`} onClick={(e) => e.stopPropagation()} className="underline-offset-2 hover:underline">
                                    {k.kiosk_number}
                                  </Link>
                                ) : (
                                  k.kiosk_number
                                )}
                              </div>
                              {k.kiosk_name && <div className="text-xs text-muted-foreground">{k.kiosk_name}</div>}
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-wrap gap-1">
                                {enrolled ? <StatusBadge status={k.status} /> : <Badge variant="outline">no agent</Badge>}
                                {(k.lock_state === "stacklens" || k.lock_state === "unknown") && (
                                  <Badge className="border-0 bg-red-600 text-white" title="StackLens holds the maintenance lock; see the kiosk page">
                                    out of service
                                  </Badge>
                                )}
                              </div>
                            </TableCell>
                            <TableCell className="whitespace-nowrap">{enrolled ? ago(k.last_seen_at, now) : "–"}</TableCell>
                            <TableCell>
                              {k.app_ready === null || k.app_ready === undefined ? "–" : k.app_ready ? "Ready" : "Not ready"}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{pct(k.cpu)}</TableCell>
                            <TableCell className="text-right tabular-nums">{pct(k.mem)}</TableCell>
                            <TableCell className="text-right tabular-nums">{pct(k.disk)}</TableCell>
                            <TableCell>{k.printer_state ?? "–"}</TableCell>
                            <TableCell className="font-mono text-xs">{k.agent_version ?? "–"}</TableCell>
                          </TableRow>
                          {open && (
                            <TableRow>
                              <TableCell />
                              <TableCell colSpan={10} className="whitespace-normal bg-muted/40">
                                <KioskEvents kioskId={k.id} />
                              </TableCell>
                            </TableRow>
                          )}
                        </Fragment>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        <UnmappedSources kiosks={kiosks.filter((k) => k.enrolled_at)} isAdmin={isAdmin} now={now} />
      </div>

      <Dialog open={enrolOpen} onOpenChange={(o) => (o ? setEnrolOpen(true) : closeEnrol())}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Enrol a kiosk</DialogTitle>
            <DialogDescription>
              Creates a one-time enrolment token. The agent uses it once to get its own device key.
            </DialogDescription>
          </DialogHeader>

          {!issued ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Store</Label>
                <Select value={form.storeNumber} onValueChange={(v) => setForm({ ...form, storeNumber: v })}>
                  <SelectTrigger>
                    <SelectValue placeholder="Choose a store" />
                  </SelectTrigger>
                  <SelectContent>
                    {(Array.isArray(stores) ? stores : []).map((s) => (
                      <SelectItem key={s.id} value={s.storeNumber}>
                        {s.storeNumber}
                        {s.storeName || s.name ? ` – ${s.storeName ?? s.name}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="kiosk-number">Kiosk number</Label>
                <Input
                  id="kiosk-number"
                  placeholder="e.g. 1234-04"
                  value={form.kioskNumber}
                  onChange={(e) => setForm({ ...form, kioskNumber: e.target.value })}
                />
                <p className="text-xs text-muted-foreground">An existing kiosk number links the agent to that kiosk.</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="kiosk-name">Name (optional)</Label>
                <Input
                  id="kiosk-name"
                  value={form.kioskName}
                  onChange={(e) => setForm({ ...form, kioskName: e.target.value })}
                />
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={closeEnrol}>Cancel</Button>
                <Button
                  disabled={!form.storeNumber || !form.kioskNumber.trim() || createToken.isPending}
                  onClick={() => createToken.mutate()}
                >
                  Create token
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm">
                Run this on kiosk <span className="font-medium">{issued.kioskNumber}</span> before{" "}
                {new Date(issued.expiresAt).toLocaleString()}. The token works once and isn't shown again.
              </p>
              <div className="flex items-start gap-2">
                <code className="min-w-0 flex-1 break-all rounded bg-muted p-3 text-xs">{agentCommand}</code>
                <Button
                  size="icon"
                  variant="outline"
                  aria-label="Copy command"
                  onClick={() => {
                    navigator.clipboard?.writeText(agentCommand);
                    toast({ title: "Copied" });
                  }}
                >
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
              <DialogFooter>
                <Button onClick={closeEnrol}>Done</Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </AdaptiveLayout>
  );
}
