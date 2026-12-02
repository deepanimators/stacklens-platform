import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRoute } from "wouter";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Activity, ArrowLeft, KeyRound, Lock, Radar, RefreshCw, Stethoscope, Wrench } from "lucide-react";
import AdaptiveLayout from "@/components/adaptive-layout";
import { useToast } from "@/hooks/use-toast";
import { authenticatedRequest, authManager } from "@/lib/auth";
import { SeverityBadge, duration, reasonText } from "@/pages/incidents";
import { DiagnosticsPanel } from "@/components/incident-support";

// Device detail for one kiosk (kiosk self-healing POC, phases 2 and 3).

interface KioskDetail {
  kiosk: {
    id: number;
    kiosk_number: string;
    kiosk_name: string | null;
    status: string | null;
    last_seen_at: string | null;
    agent_version: string | null;
    app_version: string | null;
    app_version_at: string | null;
    screen_state: string | null;
    screen_state_at: string | null;
    enrolled_at: string | null;
    clock_offset_ms: number | null;
    hardware: Record<string, any> | null;
    store_number: string | null;
    store_name: string | null;
    profile: string | null;
    interval_sec: number | null;
    payment_state: string | null;
    payment_state_at: string | null;
    lock_state: string | null;
    maintenance_until: string | null;
    breaker_open_at: string | null;
    breaker_reason: string | null;
    last_validation: { ok: boolean; checks: Record<string, unknown> } | null;
    last_validation_at: string | null;
    command_active: boolean;
  };
  baselines?: Array<{ metric: "cpu" | "mem"; mean: number; sd: number; n: number; first_at: string | null; last_at: string | null; warm: boolean }>;
  signals?: Array<{ signal_type: string; score: number | null; fired_at: string; outcome: string | null; lead_time_sec: number | null; matched_incident_id: number | null; details: Record<string, any> | null }>;
  recoveries: Array<{
    id: number;
    kind: string;
    incident_id: number | null;
    status: string;
    skip_reason: string | null;
    created_at: string;
    playbook: string | null;
  }>;
  telemetry: Array<{
    observed_at: string;
    delivery: "live" | "replayed";
    cpu: number | null;
    mem: number | null;
    disk: number | null;
    net_ok: boolean | null;
    app_ready: boolean | null;
    app_health_ms: number | null;
    printer_state: string | null;
    spooler_state: string | null;
    extra: { print_jobs?: { count: number; oldest_age_sec: number } } | null;
  }>;
  incidents: Array<{
    id: number;
    type: string;
    severity: string;
    status: string;
    title: string;
    opened_at: string;
    resolved_at: string | null;
    occurred_offline: boolean;
    parent_incident_id: number | null;
  }>;
  server_time: string;
}

// Payment state and lock as the agent last read them from the independent payment source (plan §3).
const PAYMENT_LABEL: Record<string, string> = { idle: "Idle", in_progress: "Payment in progress", unreachable: "Unreachable" };
const LOCK_LABEL: Record<string, string> = { none: "none", stacklens: "held by StackLens", other: "held by someone else", unknown: "can't be read" };

const STATUS_STYLE: Record<string, string> = {
  online: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300",
  degraded: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  offline: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300",
  unknown: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
};

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const VALIDATION_FRESH_MS = 60_000;

/**
 * Recovery controls (plan §3, §5 rules 1, 5 and 17): Return to service after a fresh validation,
 * the circuit breaker, and a maintenance window that pauses automatic recovery.
 */
interface DiagnosticsRequest {
  id: number;
  status: string;
  skip_reason: string | null;
  created_at: string;
  requested_by: string | null;
  result_received_at: string | null;
  diagnostics?: Record<string, any> | null;
}

interface HeartbeatFeed {
  interval_sec: number;
  status: string | null;
  last_seen_at: string | null;
  server_time: string;
  items: Array<{
    kind: "heartbeat" | "sample";
    observed_at: string;
    received_at: string;
    delivery: "live" | "replayed";
    seq: number | null;
    boot_id: string | null;
    cpu: number | null;
    mem: number | null;
    app_ready: boolean | null;
    printer_state: string | null;
  }>;
}

type FeedRow =
  | { type: "item"; item: HeartbeatFeed["items"][number] }
  | { type: "gap"; seconds: number }
  | { type: "restart" };

/** Live feed of heartbeats and health samples, refreshed every 3 s, with gaps and agent restarts marked. */
function HeartbeatCard({ kioskId }: { kioskId: number }) {
  const [paused, setPaused] = useState(false);
  const { data } = useQuery<HeartbeatFeed>({
    queryKey: ["/api/fleet/kiosks", kioskId, "heartbeats"],
    queryFn: () => authenticatedRequest("GET", `/api/fleet/kiosks/${kioskId}/heartbeats?limit=60`),
    refetchInterval: paused ? false : 3000,
  });
  const rows: FeedRow[] = [];
  if (data) {
    const intervalMs = data.interval_sec * 1000;
    let prevBeat: HeartbeatFeed["items"][number] | null = null;
    for (const item of data.items) {
      if (item.kind === "heartbeat") {
        if (prevBeat) {
          // Newest first: prevBeat is later than this one.
          const gap = new Date(prevBeat.observed_at).getTime() - new Date(item.observed_at).getTime();
          if (prevBeat.boot_id && item.boot_id && prevBeat.boot_id !== item.boot_id) rows.push({ type: "restart" });
          else if (gap > 2.5 * intervalMs) rows.push({ type: "gap", seconds: Math.round(gap / 1000) });
        }
        prevBeat = item;
      }
      rows.push({ type: "item", item });
    }
  }
  const beats = data?.items.filter((i) => i.kind === "heartbeat" && i.delivery === "live") ?? [];
  const delays = beats.map((b) => new Date(b.received_at).getTime() - new Date(b.observed_at).getTime()).filter((d) => d >= 0);
  const avgDelay = delays.length ? Math.round(delays.reduce((a, b) => a + b, 0) / delays.length) : null;
  const sinceLast = data?.last_seen_at ? Math.round((new Date(data.server_time).getTime() - new Date(data.last_seen_at).getTime()) / 1000) : null;
  const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2">
            <Activity className={`h-5 w-5 ${!paused && sinceLast !== null && sinceLast <= (data?.interval_sec ?? 15) * 2 ? "text-emerald-600" : ""}`} /> Heartbeats
          </CardTitle>
          <CardDescription>
            The agent sends a heartbeat and a health sample every {data?.interval_sec ?? "–"} s. Only live ones count for status; replayed ones arrived late
            after an outage and are history.
          </CardDescription>
        </div>
        <Button size="sm" variant="outline" onClick={() => setPaused((p) => !p)}>
          {paused ? "Resume" : "Pause"}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {!data ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <span>
                Last live heartbeat: <strong>{sinceLast === null ? "never" : `${sinceLast} s ago`}</strong>
              </span>
              <span>
                Status: <strong>{data.status ?? "unknown"}</strong>
              </span>
              <span>
                Average delivery delay: <strong>{avgDelay === null ? "–" : `${avgDelay} ms`}</strong>
              </span>
              <span className="text-muted-foreground">{paused ? "Paused" : "Updating every 3 s"}</span>
            </div>
            <div className="max-h-80 overflow-y-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-muted text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-1.5 font-medium">Time</th>
                    <th className="px-3 py-1.5 font-medium">Type</th>
                    <th className="px-3 py-1.5 font-medium">Arrived</th>
                    <th className="px-3 py-1.5 text-right font-medium">Seq</th>
                    <th className="px-3 py-1.5 text-right font-medium">Delay</th>
                    <th className="px-3 py-1.5 font-medium">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) =>
                    r.type === "gap" ? (
                      <tr key={i} className="bg-amber-50 dark:bg-amber-950/40">
                        <td colSpan={6} className="px-3 py-1 text-xs text-amber-800 dark:text-amber-200">
                          No heartbeat for {r.seconds} s
                        </td>
                      </tr>
                    ) : r.type === "restart" ? (
                      <tr key={i} className="bg-sky-50 dark:bg-sky-950/40">
                        <td colSpan={6} className="px-3 py-1 text-xs text-sky-800 dark:text-sky-200">
                          Agent restarted (new boot id)
                        </td>
                      </tr>
                    ) : (
                      <tr key={i} className="border-t">
                        <td className="px-3 py-1 tabular-nums">{time(r.item.observed_at)}</td>
                        <td className="px-3 py-1">{r.item.kind === "heartbeat" ? "Heartbeat" : "Health sample"}</td>
                        <td className="px-3 py-1">
                          {r.item.delivery === "live" ? (
                            <Badge variant="secondary">live</Badge>
                          ) : (
                            <Badge variant="outline" className="border-amber-400 text-amber-700 dark:text-amber-300">
                              replayed
                            </Badge>
                          )}
                        </td>
                        <td className="px-3 py-1 text-right tabular-nums">{r.item.seq ?? "–"}</td>
                        <td className="px-3 py-1 text-right tabular-nums">
                          {Math.max(0, new Date(r.item.received_at).getTime() - new Date(r.item.observed_at).getTime())} ms
                        </td>
                        <td className="px-3 py-1 text-xs text-muted-foreground">
                          {r.item.kind === "sample"
                            ? [
                                r.item.app_ready === null ? null : r.item.app_ready ? "app ready" : "app NOT ready",
                                r.item.cpu === null ? null : `CPU ${Math.round(r.item.cpu)}%`,
                                r.item.mem === null ? null : `mem ${Math.round(r.item.mem)}%`,
                                r.item.printer_state ? `printer ${r.item.printer_state}` : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")
                            : `boot ${r.item.boot_id?.slice(0, 8) ?? "–"}`}
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

const SIGNAL_TEXT: Record<string, string> = {
  cpu_warning: "CPU above warning level",
  memory_warning: "Memory above warning level",
  cpu_unusual: "CPU unusual for this kiosk",
  memory_unusual: "Memory unusual for this kiosk",
  memory_climbing: "Memory climbing steadily",
};

/** S5: this kiosk's normal CPU and memory, recent early warnings, and device key rotation. */
function BaselineCard({ data, isAdmin }: { data: KioskDetail; isAdmin: boolean }) {
  const { toast } = useToast();
  const rotate = useMutation({
    mutationFn: () => authenticatedRequest("POST", `/api/recovery/kiosks/${data.kiosk.id}/rotate-key`),
    onSuccess: () => toast({ title: "Device key rotation requested", description: "The agent rotates at its next config check; its current key keeps working until then." }),
    onError: (e: Error) => toast({ title: "Couldn't request rotation", description: e.message, variant: "destructive" }),
  });
  const b = data.baselines ?? [];
  const signals = data.signals ?? [];
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2">
            <Radar className="h-5 w-5" /> Normal levels and early warnings
          </CardTitle>
          <CardDescription>Learned from this kiosk's own live samples over 7 days; used once 24 hours of data exist. Early warnings are recorded, never acted on.</CardDescription>
        </div>
        {isAdmin && (
          <Button size="sm" variant="outline" disabled={rotate.isPending} onClick={() => rotate.mutate()}>
            <KeyRound className="mr-1 h-3.5 w-3.5" /> Rotate device key
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {b.length === 0 ? (
          <p className="text-muted-foreground">No baseline yet.</p>
        ) : (
          <ul className="space-y-1">
            {b.map((x) => (
              <li key={x.metric}>
                {x.metric === "cpu" ? "CPU" : "Memory"}: normally {Math.round(x.mean)}% (± {Math.round(x.sd)}) from {x.n} samples{" "}
                {x.warm ? <Badge variant="secondary">in use</Badge> : <Badge variant="outline">warming up</Badge>}
              </li>
            ))}
          </ul>
        )}
        {signals.length > 0 && (
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Recent early warnings</p>
            <ul className="mt-1 space-y-0.5">
              {signals.map((s, i) => (
                <li key={i}>
                  {new Date(s.fired_at).toLocaleString()} · {SIGNAL_TEXT[s.signal_type] ?? s.signal_type}
                  {s.details?.pct_per_hour ? ` (+${s.details.pct_per_hour} points/hour, limit in ~${s.details.minutes_to_limit} min)` : ""}
                  {s.details?.top_processes?.mem?.[0] && s.signal_type.startsWith("memory") ? ` · top: ${s.details.top_processes.mem[0].name}` : ""}
                  {s.details?.top_processes?.cpu?.[0] && s.signal_type.startsWith("cpu") ? ` · top: ${s.details.top_processes.cpu[0].name}` : ""}
                  <span className="text-muted-foreground">
                    {" "}
                    ·{" "}
                    {s.outcome === "true_positive"
                      ? `incident #${s.matched_incident_id} followed ${Math.round((s.lead_time_sec ?? 0) / 60)} min later`
                      : s.outcome === "false_positive"
                        ? "nothing followed"
                        : "waiting"}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Refresh diagnostics: read-only checks on the kiosk (plan §6 phase 4). */
function DiagnosticsCard({ kioskId, online }: { kioskId: number; online: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data } = useQuery<{ requests: DiagnosticsRequest[] }>({
    queryKey: ["/api/recovery/kiosks", kioskId, "diagnostics"],
    queryFn: () => authenticatedRequest("GET", `/api/recovery/kiosks/${kioskId}/diagnostics`),
    refetchInterval: 4000,
  });
  const ask = useMutation({
    mutationFn: () => authenticatedRequest("POST", `/api/recovery/kiosks/${kioskId}/diagnostics`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/recovery/kiosks", kioskId, "diagnostics"] }),
    onError: (e: Error) => toast({ title: "Couldn't request diagnostics", description: e.message, variant: "destructive" }),
  });
  const latest = data?.requests?.[0];
  const pending = latest && ["queued", "running"].includes(latest.status);
  const lastCollected = data?.requests?.find((r) => r.diagnostics);
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2">
            <Stethoscope className="h-5 w-5" /> Diagnostics
          </CardTitle>
          <CardDescription>Read-only checks on the kiosk. Nothing on it changes, and card and personal data are removed before anything leaves it.</CardDescription>
        </div>
        <Button size="sm" variant="outline" disabled={ask.isPending || !!pending} onClick={() => ask.mutate()}>
          <RefreshCw className={`mr-1 h-3.5 w-3.5 ${pending ? "animate-spin" : ""}`} /> {pending ? "Collecting…" : "Refresh diagnostics"}
        </Button>
      </CardHeader>
      <CardContent className="space-y-2">
        {!online && <p className="text-sm text-muted-foreground">The kiosk is offline: a request waits up to 2 minutes for it to reconnect, then expires.</p>}
        {latest && latest.status === "failed" && (
          <p className="text-sm text-muted-foreground">The last request didn't complete: {reasonText(latest.skip_reason)}.</p>
        )}
        {latest && latest.status === "skipped" && (
          <p className="text-sm text-muted-foreground">The last request didn't complete: {reasonText(latest.skip_reason)}.</p>
        )}
        {lastCollected?.diagnostics ? (
          <DiagnosticsPanel d={lastCollected.diagnostics} requestedBy={lastCollected.requested_by} />
        ) : (
          !pending && <p className="text-sm text-muted-foreground">No diagnostics collected yet.</p>
        )}
      </CardContent>
    </Card>
  );
}

function RecoveryCard({ data }: { data: KioskDetail }) {
  const k = data.kiosk;
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const user = authManager.getUser();
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/fleet/kiosks", k.id, "detail"] });
  const act = useMutation({
    mutationFn: ({ method, path, body }: { method: string; path: string; body?: Record<string, any>; done: string }) =>
      authenticatedRequest(method, `/api/recovery/kiosks/${k.id}/${path}`, body ?? {}),
    onSuccess: (_d, v) => {
      toast({ title: v.done });
      refresh();
    },
    onError: (e: Error) => toast({ title: "Not done", description: e.message, variant: "destructive" }),
  });

  const outOfService = k.lock_state === "stacklens" || k.lock_state === "unknown";
  const validationAge = k.last_validation_at ? new Date(data.server_time).getTime() - new Date(k.last_validation_at).getTime() : Infinity;
  const fresh = validationAge <= VALIDATION_FRESH_MS;
  const canReturn = outOfService && k.last_validation?.ok === true && fresh && !k.command_active;
  const inMaintenance = k.maintenance_until && new Date(k.maintenance_until).getTime() > new Date(data.server_time).getTime();
  const failing = Object.entries(k.last_validation?.checks ?? {})
    .filter(([, v]) => v === false || (typeof v === "string" && v !== "idle") || (typeof v === "object" && v && Object.values(v).includes(false)))
    .map(([name]) => name.replace(/_/g, " "));

  return (
    <Card className={outOfService ? "border-red-300 dark:border-red-900" : undefined}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Wrench className="h-5 w-5" /> Recovery
        </CardTitle>
        <CardDescription>Automatic actions on this kiosk and what's blocking them.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {outOfService && (
          <div className="rounded-md border border-red-200 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950/40">
            <p className="flex items-center gap-1 font-medium">
              <Lock className="h-4 w-4" /> Out of service: StackLens holds the maintenance lock{k.lock_state === "unknown" ? " (or can't confirm it's gone)" : ""}.
            </p>
            <p className="mt-1 text-muted-foreground">
              New payments are refused until it's released. Only Return to service releases it, and only after a passing validation from the kiosk less than 60 s
              old.
            </p>
            <p className="mt-2">
              Latest validation:{" "}
              {k.last_validation_at
                ? `${k.last_validation?.ok ? "passing" : `failing (${failing.join(", ") || "see the kiosk"})`}, ${duration(k.last_validation_at, data.server_time)} ago`
                : "none yet"}
              {k.command_active ? " · an action is in progress" : ""}
            </p>
            {isAdmin && (
              <Button
                size="sm"
                className="mt-2"
                disabled={!canReturn || act.isPending}
                onClick={() => act.mutate({ method: "POST", path: "return-to-service", done: "Return to service sent to the kiosk" })}
              >
                Return to service
              </Button>
            )}
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <p className="text-muted-foreground">Circuit breaker</p>
            {k.breaker_open_at ? (
              <>
                <p className="font-medium text-red-700 dark:text-red-300">Open: automatic actions stopped</p>
                <p className="text-xs text-muted-foreground">{k.breaker_reason}</p>
                {isAdmin && (
                  <Button size="sm" variant="outline" className="mt-1" disabled={act.isPending}
                    onClick={() => act.mutate({ method: "POST", path: "reset-breaker", done: "Circuit breaker reset" })}>
                    Reset
                  </Button>
                )}
              </>
            ) : (
              <p className="font-medium">Closed</p>
            )}
          </div>
          <div>
            <p className="text-muted-foreground">Maintenance window</p>
            <p className="font-medium">{inMaintenance ? `Until ${new Date(k.maintenance_until!).toLocaleTimeString()}: no automatic actions` : "None"}</p>
            {isAdmin && (
              <div className="mt-1 flex gap-2">
                {inMaintenance ? (
                  <Button size="sm" variant="outline" disabled={act.isPending}
                    onClick={() => act.mutate({ method: "PUT", path: "maintenance", body: { minutes: 0 }, done: "Maintenance window ended" })}>
                    End now
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" disabled={act.isPending}
                    onClick={() => act.mutate({ method: "PUT", path: "maintenance", body: { minutes: 60 }, done: "Maintenance window set for 1 hour" })}>
                    Start for 1 hour
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>

        {data.recoveries.length > 0 && (
          <div>
            <p className="mb-1 text-muted-foreground">Recent recovery decisions</p>
            <ul className="divide-y">
              {data.recoveries.slice(0, 8).map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-2 py-1.5">
                  <Badge variant="outline">{r.status.replace(/_/g, " ")}</Badge>
                  {r.incident_id ? (
                    <Link href={`/incidents?id=${r.incident_id}`} className="hover:underline">
                      {r.kind === "return_to_service" ? "Return to service" : r.playbook}
                    </Link>
                  ) : (
                    <span>{r.kind === "return_to_service" ? "Return to service" : r.playbook}</span>
                  )}
                  {r.skip_reason && <span className="text-xs text-muted-foreground">{reasonText(r.skip_reason)}</span>}
                  <span className="ml-auto text-xs text-muted-foreground">{new Date(r.created_at).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function KioskDetailPage() {
  const pageUser = authManager.getUser();
  const isAdmin = pageUser?.role === "admin" || pageUser?.role === "super_admin";
  const [, params] = useRoute<{ id: string }>("/fleet/:id");
  const id = params ? Number(params.id) : NaN;

  const { data, isLoading, error } = useQuery<KioskDetail>({
    queryKey: ["/api/fleet/kiosks", id, "detail"],
    queryFn: () => authenticatedRequest("GET", `/api/fleet/kiosks/${id}?minutes=60`),
    enabled: Number.isInteger(id),
    refetchInterval: 10_000,
  });

  const k = data?.kiosk;
  const points = (data?.telemetry ?? [])
    .filter((t) => t.delivery === "live")
    .map((t) => ({
      t: time(t.observed_at),
      CPU: t.cpu === null ? null : Math.round(t.cpu),
      Memory: t.mem === null ? null : Math.round(t.mem),
      Disk: t.disk === null ? null : Math.round(t.disk),
    }));
  const latest = data?.telemetry.filter((t) => t.delivery === "live").at(-1);
  const replayedCount = (data?.telemetry ?? []).filter((t) => t.delivery === "replayed").length;
  const notReady = (data?.telemetry ?? []).filter((t) => t.delivery === "live" && t.app_ready === false).length;

  return (
    <AdaptiveLayout title={k ? `Kiosk ${k.kiosk_number}` : "Kiosk"} subtitle={k ? `Store ${k.store_number ?? "–"}` : undefined}>
      <div className="container mx-auto space-y-6 p-6">
        <Link href="/fleet" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
          <ArrowLeft className="h-4 w-4" /> Fleet
        </Link>

        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : error || !k ? (
          <p className="text-sm text-destructive">Couldn't load this kiosk.</p>
        ) : (
          <>
            <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-5">
              <Card>
                <CardContent className="space-y-1 p-4">
                  <p className="text-sm text-muted-foreground">Status</p>
                  <Badge className={`${STATUS_STYLE[k.status ?? "unknown"]} border-0 capitalize`}>{k.status ?? "unknown"}</Badge>
                  <p className="text-xs text-muted-foreground">
                    Last live heartbeat {k.last_seen_at ? `${duration(k.last_seen_at, data!.server_time)} ago` : "never"}
                  </p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="space-y-1 p-4">
                  <p className="text-sm text-muted-foreground">Kiosk app</p>
                  <p className="font-medium">
                    {latest?.app_ready === null || latest?.app_ready === undefined ? "–" : latest.app_ready ? "Ready" : "Not ready"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {latest?.app_health_ms != null ? `health check ${latest.app_health_ms} ms` : ""}
                    {notReady > 0 ? ` · not ready in ${notReady} checks this hour` : ""}
                  </p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="space-y-1 p-4">
                  <p className="text-sm text-muted-foreground">Printer</p>
                  <p className="font-medium">{latest?.printer_state ?? "–"}</p>
                  <p className="text-xs text-muted-foreground">
                    spooler {latest?.spooler_state ?? "–"}
                    {latest?.extra?.print_jobs
                      ? ` · ${latest.extra.print_jobs.count} job(s) queued${latest.extra.print_jobs.count ? `, oldest ${latest.extra.print_jobs.oldest_age_sec} s` : ""}`
                      : ""}
                  </p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="space-y-1 p-4">
                  <p className="text-sm text-muted-foreground">Payment source</p>
                  <p className="font-medium">{PAYMENT_LABEL[k.payment_state ?? ""] ?? k.payment_state ?? "not configured"}</p>
                  <p className="text-xs text-muted-foreground">
                    {k.lock_state ? `maintenance lock: ${LOCK_LABEL[k.lock_state] ?? k.lock_state}` : ""}
                    {k.payment_state_at ? ` · read ${duration(k.payment_state_at, data!.server_time)} ago` : ""}
                  </p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="space-y-1 p-4">
                  <p className="text-sm text-muted-foreground">Agent · app</p>
                  <p className="font-mono text-sm">
                    {k.agent_version ?? "–"} · {k.app_version ? `app ${k.app_version}` : "app version not reported"}
                  </p>
                  {k.screen_state && (
                    <p className="text-xs text-muted-foreground">
                      screen {k.screen_state.replace(/_/g, " ")}
                      {k.screen_state_at ? ` · ${duration(k.screen_state_at, data!.server_time)} ago` : ""}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {k.hardware?.os ?? ""} {k.clock_offset_ms != null ? `· clock offset ${Math.round(k.clock_offset_ms / 1000)} s` : ""}
                  </p>
                </CardContent>
              </Card>
            </div>

            <HeartbeatCard kioskId={k.id} />

            <RecoveryCard data={data!} />

            <DiagnosticsCard kioskId={k.id} online={k.status === "online" || k.status === "degraded"} />

            <BaselineCard data={data!} isAdmin={isAdmin} />

            <Card>
              <CardHeader>
                <CardTitle>Last hour</CardTitle>
                <CardDescription>
                  Live checks every {k.interval_sec ?? 15} s.
                  {replayedCount > 0 && ` ${replayedCount} replayed samples from an outage aren't plotted; they're kept for history.`}
                </CardDescription>
              </CardHeader>
              <CardContent className="h-72">
                {points.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No live data in the last hour.</p>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={points} margin={{ left: -16, right: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                      <XAxis dataKey="t" minTickGap={40} tick={{ fontSize: 12 }} />
                      <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 12 }} />
                      <Tooltip />
                      <Legend />
                      <Line type="monotone" dataKey="CPU" stroke="#2563eb" dot={false} strokeWidth={2} isAnimationActive={false} />
                      <Line type="monotone" dataKey="Memory" stroke="#d97706" dot={false} strokeWidth={2} isAnimationActive={false} />
                      <Line type="monotone" dataKey="Disk" stroke="#64748b" dot={false} strokeWidth={1.5} strokeDasharray="4 3" isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Incidents</CardTitle>
              </CardHeader>
              <CardContent>
                {data!.incidents.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No incidents.</p>
                ) : (
                  <ul className="divide-y text-sm">
                    {data!.incidents.map((i) => (
                      <li key={i.id} className="flex flex-wrap items-center gap-3 py-2">
                        <SeverityBadge severity={i.severity} />
                        <Link href={`/incidents?id=${i.parent_incident_id ?? i.id}`} className="min-w-0 flex-1 truncate hover:underline">
                          {i.title}
                        </Link>
                        {i.occurred_offline && <Badge variant="outline">while offline</Badge>}
                        <span className="text-muted-foreground">
                          {new Date(i.opened_at).toLocaleString()} · {i.resolved_at ? `resolved after ${duration(i.opened_at, i.resolved_at)}` : "active"}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </AdaptiveLayout>
  );
}
