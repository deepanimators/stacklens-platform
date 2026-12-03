import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronDown, Compass, RefreshCw, Stethoscope } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { authenticatedRequest } from "@/lib/auth";

// Remote support on the incident (kiosk self-healing POC, plan §6 phase 4): the AI incident brief,
// the support snapshot with Refresh diagnostics, and the operator's confirmed outcome.

export interface BriefEvidence {
  id: string;
  kind: string;
  at: string | null;
  text: string;
}
export interface BriefClaim {
  text: string;
  evidence: string[];
}
export interface IncidentBrief {
  source: string;
  generated_at: string;
  likely_cause: (BriefClaim & { confidence: "high" | "medium" | "low" }) | null;
  alternatives: BriefClaim[];
  missing_evidence: string[];
  next_check: (BriefClaim & { who: string }) | null;
  thin_evidence: boolean;
  dropped_claims: number;
  runbook: { incident_type: string; version: number; title: string } | null;
  evidence: BriefEvidence[];
  ai_error?: string;
  arm?: "ai" | "rules";
}

const RATING_LABEL: Record<string, string> = {
  helpful: "Helpful",
  wrong_cause: "Wrong cause",
  unsafe_next_step: "Next step unsafe",
  not_useful: "Not useful",
};

export interface SupportSnapshot {
  scope: "kiosk" | "store";
  store_kiosks?: Array<{ id: number; kiosk_number: string; status: string; last_seen_at: string | null; app_version: string | null; screen_state: string | null; lock_state: string | null }>;
  kiosk?: {
    id: number;
    kiosk_number: string;
    status: string;
    last_seen_at: string | null;
    agent_version: string | null;
    app_version: string | null;
    app_version_at: string | null;
    screen_state: string | null;
    screen_state_at: string | null;
    lock_state: string | null;
    payment_state: string | null;
    payment_state_at: string | null;
  } | null;
  live_sample?: {
    observed_at: string;
    cpu: number | null;
    mem: number | null;
    disk: number | null;
    net_ok: boolean | null;
    app_ready: boolean | null;
    app_health_ms: number | null;
    printer_state: string | null;
    spooler_state: string | null;
    age_sec: number | null;
    stale: boolean;
  } | null;
  replayed_recently?: { observed_at: string; received_at: string; n: number } | null;
  diagnostics?: { id: number; status: string; created_at: string; requested_by: string | null; result_received_at: string | null; diagnostics: Record<string, any> } | null;
  diagnostics_requests?: Array<{ id: number; status: string; skip_reason: string | null; created_at: string; requested_by: string | null; step_status: string; result_received_at: string | null }>;
  error_timeline?: Array<{ observed_at: string; delivery: string; line: string | null }>;
  playbook?: { name: string; scenario: string | null; action: string; approval_mode: string; enabled: boolean; dry_run: boolean } | null;
}

const WHO_LABEL: Record<string, string> = {
  stacklens: "StackLens (playbook)",
  operator: "Support operator",
  store_staff: "Store staff",
  technician: "Technician",
};

const CONFIDENCE_STYLE: Record<string, string> = {
  high: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  medium: "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200",
  low: "bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100",
};

function ago(iso: string | null | undefined): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 90) return `${s} s ago`;
  if (s < 90 * 60) return `${Math.round(s / 60)} min ago`;
  if (s < 48 * 3600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

const pct = (v: unknown) => (typeof v === "number" ? `${Math.round(v)}%` : "–");

function Cites({ ids, onPick }: { ids: string[]; onPick: (id: string) => void }) {
  return (
    <span className="ml-1 inline-flex flex-wrap gap-1 align-middle">
      {ids.map((e) => (
        <button
          key={e}
          type="button"
          onClick={() => onPick(e)}
          className="rounded bg-muted px-1 font-mono text-[11px] text-muted-foreground hover:bg-muted/70 hover:text-foreground"
          title="Show this evidence"
        >
          {e}
        </button>
      ))}
    </span>
  );
}

// ---------- the brief ----------

export function BriefSection({ incidentId, brief, status, legacyRca, resolved, myRating }: {
  incidentId: number;
  brief: IncidentBrief | null;
  status: string;
  legacyRca: Record<string, any> | null;
  resolved: boolean;
  myRating?: string | null;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const rate = useMutation({
    mutationFn: (rating: string) => authenticatedRequest("POST", `/api/incidents/${incidentId}/brief-feedback`, { rating }),
    onSuccess: () => {
      toast({ title: "Thanks: feedback saved", description: "It's counted in the rules-vs-AI comparison on Kiosk analytics." });
      queryClient.invalidateQueries({ queryKey: ["/api/incidents", incidentId] });
    },
    onError: (e: Error) => toast({ title: "Feedback not saved", description: e.message, variant: "destructive" }),
  });
  const [picked, setPicked] = useState<string | null>(null);
  const [showEvidence, setShowEvidence] = useState(false);
  const regenerate = useMutation({
    mutationFn: () => authenticatedRequest("POST", `/api/incidents/${incidentId}/brief`),
    onSuccess: () => {
      toast({ title: "Brief requested" });
      queryClient.invalidateQueries({ queryKey: ["/api/incidents", incidentId] });
    },
    onError: (e: Error) => toast({ title: "Couldn't request a brief", description: e.message, variant: "destructive" }),
  });
  const pick = (id: string) => {
    setPicked(id);
    setShowEvidence(true);
    setTimeout(() => document.getElementById(`ev-${incidentId}-${id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 50);
  };
  const working = status === "pending" || status === "running";

  if (!brief) {
    return (
      <section>
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
          <Compass className="h-4 w-4" /> Incident brief
        </h3>
        {legacyRca?.rootCause ? (
          <div className="space-y-1 text-sm">
            <p>{legacyRca.rootCause}</p>
            <p className="text-xs text-muted-foreground">AI suggestion from before incident briefs (source {legacyRca.source}); advisory only.</p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{working ? "Gathering evidence…" : status === "failed" ? "Couldn't build a brief." : resolved ? "No brief: the incident resolved first." : "Not built yet."}</p>
        )}
      </section>
    );
  }

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Compass className="h-4 w-4" /> Incident brief
          <span className="font-normal text-muted-foreground">· advisory</span>
        </h3>
        {!resolved && (
          <Button size="sm" variant="ghost" disabled={regenerate.isPending || working} onClick={() => regenerate.mutate()}>
            <RefreshCw className={`mr-1 h-3.5 w-3.5 ${working ? "animate-spin" : ""}`} /> {working ? "Updating" : "Rebuild"}
          </Button>
        )}
      </div>

      {brief.thin_evidence && (
        <p className="rounded-md border border-amber-200 bg-amber-50 p-2 text-xs dark:border-amber-900 dark:bg-amber-950/40">
          Thin evidence: treat the likely cause as a guess and start with the next check.
        </p>
      )}

      <div className="space-y-1 text-sm">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Likely cause</p>
        {brief.likely_cause ? (
          <div>
            <Badge className={`mr-2 border-0 ${CONFIDENCE_STYLE[brief.likely_cause.confidence]}`}>{brief.likely_cause.confidence}</Badge>
            {brief.likely_cause.text}
            <Cites ids={brief.likely_cause.evidence} onPick={pick} />
          </div>
        ) : (
          <p className="text-muted-foreground">The evidence doesn't point to a cause yet.</p>
        )}
      </div>

      {brief.next_check && (
        <div className="rounded-md border p-3 text-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Next safe check · {WHO_LABEL[brief.next_check.who] ?? brief.next_check.who}</p>
          <p className="mt-1">
            {brief.next_check.text}
            <Cites ids={brief.next_check.evidence} onPick={pick} />
          </p>
        </div>
      )}

      {brief.alternatives.length > 0 && (
        <div className="text-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Other possible causes</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {brief.alternatives.map((a, i) => (
              <li key={i}>
                {a.text}
                <Cites ids={a.evidence} onPick={pick} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {brief.missing_evidence.length > 0 && (
        <div className="text-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Missing evidence</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
            {brief.missing_evidence.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        </div>
      )}

      <Collapsible open={showEvidence} onOpenChange={setShowEvidence}>
        <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showEvidence ? "" : "-rotate-90"}`} />
          Evidence ({brief.evidence.length})
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ol className="mt-2 space-y-1 text-xs">
            {brief.evidence.map((e) => (
              <li
                key={e.id}
                id={`ev-${incidentId}-${e.id}`}
                className={`flex gap-2 rounded px-1 py-0.5 ${picked === e.id ? "bg-amber-100 dark:bg-amber-900/40" : ""}`}
              >
                <span className="w-7 shrink-0 font-mono text-muted-foreground">{e.id}</span>
                <span className="w-20 shrink-0 text-muted-foreground">{e.kind}</span>
                <span className="break-words">
                  {e.text}
                  {e.at && <span className="text-muted-foreground"> · {new Date(e.at).toLocaleString()}</span>}
                </span>
              </li>
            ))}
          </ol>
        </CollapsibleContent>
      </Collapsible>

      <p className="text-xs text-muted-foreground">
        {brief.source === "rules" ? "Built by StackLens rules from the evidence above" : `Written by ${brief.source} from the evidence above`}
        {brief.runbook ? `, with runbook "${brief.runbook.title}" v${brief.runbook.version}` : ""} · {ago(brief.generated_at)}.
        {brief.dropped_claims > 0 && ` ${brief.dropped_claims} claim(s) without evidence were left out.`}
        {brief.ai_error && ` The AI rewrite failed (${brief.ai_error}), so this is the rules version.`} It never starts, approves or blocks an action.
      </p>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground">Was this brief useful?</span>
        {Object.entries(RATING_LABEL).map(([k, label]) => (
          <Button
            key={k}
            size="sm"
            variant={myRating === k ? "default" : "outline"}
            className="h-7 px-2 text-xs"
            disabled={rate.isPending}
            onClick={() => rate.mutate(k)}
          >
            {label}
          </Button>
        ))}
      </div>
    </section>
  );
}

// ---------- the support snapshot ----------

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}

export function SupportSection({ incidentId, support, resolved }: { incidentId: number; support: SupportSnapshot | null; resolved: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const refresh = useMutation({
    mutationFn: () => authenticatedRequest("POST", `/api/incidents/${incidentId}/diagnostics`),
    onSuccess: (r: any) => {
      toast({
        title: r?.reused ? "Diagnostics already on the way" : "Diagnostics requested",
        description: r?.kiosk_online === false ? "The kiosk is offline: the request expires unless it reconnects within 2 minutes." : "The kiosk runs read-only checks; nothing on it changes.",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/incidents", incidentId] });
    },
    onError: (e: Error) => toast({ title: "Couldn't request diagnostics", description: e.message, variant: "destructive" }),
  });
  if (!support) return null;

  if (support.scope === "store") {
    return (
      <section>
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
          <Stethoscope className="h-4 w-4" /> Kiosks in this store
        </h3>
        <ul className="space-y-1 text-sm">
          {(support.store_kiosks ?? []).map((k) => (
            <li key={k.id} className="flex items-center justify-between gap-2">
              <span>
                {k.kiosk_number}
                {k.app_version && <span className="text-muted-foreground"> · v{k.app_version}</span>}
              </span>
              <div className="text-muted-foreground">
                <Badge variant={k.status === "offline" ? "destructive" : "secondary"} className="mr-2">
                  {k.status}
                </Badge>
                last contact {ago(k.last_seen_at)}
              </div>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-muted-foreground">Open a kiosk's incident or page to refresh its diagnostics.</p>
      </section>
    );
  }

  const k = support.kiosk;
  const live = support.live_sample;
  const diag = support.diagnostics;
  const d = diag?.diagnostics ?? null;
  const pending = (support.diagnostics_requests ?? []).find((r) => ["queued", "running"].includes(r.status));
  const lastFailed = (support.diagnostics_requests ?? [])[0];
  const online = k?.status === "online" || k?.status === "degraded";

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Stethoscope className="h-4 w-4" /> Kiosk now
        </h3>
        {!resolved && (
          <Button size="sm" variant="outline" disabled={refresh.isPending || !!pending} onClick={() => refresh.mutate()}>
            <RefreshCw className={`mr-1 h-3.5 w-3.5 ${pending ? "animate-spin" : ""}`} />
            {pending ? "Collecting…" : "Refresh diagnostics"}
          </Button>
        )}
      </div>

      {k && (
        <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
          <Row label="Status">
            <Badge variant={online ? "secondary" : "destructive"} className="mr-2">
              {k.status}
            </Badge>
            last live contact {ago(k.last_seen_at)}
          </Row>
          <Row label="App">
            {k.app_version ? `version ${k.app_version}` : "version not reported"}
            {k.screen_state && (
              <span className="text-muted-foreground">
                {" "}
                · screen <strong className="text-foreground">{k.screen_state.replace(/_/g, " ")}</strong> ({ago(k.screen_state_at)})
              </span>
            )}
          </Row>
          {live && (
            <Row label={live.stale ? "Last live sample" : "Live sample"}>
              {live.stale && (
                <Badge variant="outline" className="mr-2 border-amber-400 text-amber-700 dark:text-amber-300">
                  not live · {ago(live.observed_at)}
                </Badge>
              )}
              app {live.app_ready === null ? "–" : live.app_ready ? "ready" : "not ready"} · CPU {pct(live.cpu)} · memory {pct(live.mem)} · disk {pct(live.disk)}
              {live.printer_state && ` · printer ${live.printer_state}`}
              {live.spooler_state && ` · spooler ${live.spooler_state}`}
              {live.net_ok === false && " · network check failing"}
            </Row>
          )}
          {support.replayed_recently && (
            <Row label="Backlog">
              <span className="text-muted-foreground">
                {support.replayed_recently.n} sample(s) from while it was offline arrived {ago(support.replayed_recently.received_at)}: history, not current state.
              </span>
            </Row>
          )}
          <Row label="Payment lock">
            {k.lock_state ?? "–"}
            {k.payment_state && <span className="text-muted-foreground"> · payment {k.payment_state} ({ago(k.payment_state_at)})</span>}
          </Row>
          {support.playbook && (
            <Row label="Playbook">
              {support.playbook.scenario ? `${support.playbook.scenario} · ` : ""}
              {support.playbook.name} ·{" "}
              {!support.playbook.enabled ? "off" : support.playbook.dry_run ? "dry run" : support.playbook.approval_mode === "never" ? "alert only" : support.playbook.approval_mode === "auto" ? "automatic" : "needs approval"}
            </Row>
          )}
        </dl>
      )}

      {!online && !d && (
        <p className="text-sm text-muted-foreground">The kiosk is offline, so diagnostics can't run until it reconnects. The values above are its last known state.</p>
      )}
      {lastFailed && lastFailed.status === "failed" && !pending && (
        <p className="text-xs text-muted-foreground">
          The last diagnostics request didn't complete ({(lastFailed.skip_reason ?? "").replace(/_/g, " ")}), {ago(lastFailed.created_at)}.
        </p>
      )}

      {d && <DiagnosticsPanel d={d} requestedBy={diag?.requested_by ?? null} />}

      {(support.error_timeline ?? []).length > 0 && (
        <div className="text-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">App errors, last 24 h</p>
          <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
            {support.error_timeline!.map((e, i) => (
              <li key={i} className="flex gap-2">
                <span className="shrink-0 text-muted-foreground">{new Date(e.observed_at).toLocaleTimeString()}</span>
                {e.delivery === "replayed" && <span className="shrink-0 text-amber-600">replayed</span>}
                <span className="break-words">{e.line}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** One diagnostics result, as collected by the agent's read-only checks. */
export function DiagnosticsPanel({ d, requestedBy }: { d: Record<string, any>; requestedBy: string | null }) {
  const [showLog, setShowLog] = useState(false);
  // The agent sends the lines oldest first; show the newest at the top, where they're seen first.
  const logLines: string[] = [...(d?.log?.lines ?? [])].reverse();
  return (
    <div className="space-y-2 rounded-md border p-3 text-sm">
          <p className="text-xs text-muted-foreground">
            Diagnostics collected {ago(d.collected_at)}
            {requestedBy ? ` · asked by ${requestedBy}` : ""} · agent {d.agent?.version} · {d.redactions ?? 0} redaction(s) on the kiosk
          </p>
          <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1">
            <Row label="App">
              {d.app?.configured === false
                ? "health check not set up"
                : `${d.app?.ready ? "ready" : "not ready"}${typeof d.app?.health_ms === "number" && d.app.health_ms >= 0 ? ` (${d.app.health_ms} ms)` : ""}`}
              {d.app?.screen_state && ` · screen ${String(d.app.screen_state).replace(/_/g, " ")}`}
              {d.app?.transaction_state && ` · ${String(d.app.transaction_state).replace(/_/g, " ")}`}
            </Row>
            {d.app?.processes && (
              <Row label="Processes">
                {Object.entries(d.app.processes as Record<string, boolean>)
                  .map(([n, up]) => `${n} ${up ? "running" : "not running"}`)
                  .join(" · ")}
              </Row>
            )}
            <Row label="System">
              CPU {pct(d.system?.cpu)} · memory {pct(d.system?.mem)} · disk {pct(d.system?.disk)} · server {d.system?.server_reachable ? "reachable" : "not reachable"}
            </Row>
            <Row label="Printing">
              {d.printers?.printer_state ? `printer ${d.printers.printer_state}` : "no printer state"}
              {d.printers?.spooler_state && ` · spooler ${d.printers.spooler_state}`}
              {Object.entries((d.printers?.queues ?? {}) as Record<string, any>).map(([p, q]) => (
                <span key={p}> · {p}: {q.readable ? `${q.job_count} job(s)` : "queue unreadable"}</span>
              ))}
            </Row>
            {d.payment && (
              <Row label="Payment source">
                {d.payment.error ? "unreachable" : `${d.payment.state}, ${d.payment.open_transactions} open`}
                {d.payment.lock_held !== undefined && ` · lock ${d.payment.lock_held ? (d.payment.lock_ours ? "held by StackLens" : "held by someone else") : "free"}`}
              </Row>
            )}
            <Row label="Agent">
              up {Math.round((d.agent?.uptime_sec ?? 0) / 60)} min · {d.agent?.buffered_items ?? 0} item(s) waiting to send
              {d.agent?.journalled_locks ? ` · ${d.agent.journalled_locks} journalled lock(s)` : ""}
            </Row>
          </dl>
          {logLines.length > 0 && (
            <Collapsible open={showLog} onOpenChange={setShowLog}>
              <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showLog ? "" : "-rotate-90"}`} />
                Last {logLines.length} log lines, newest first (card and personal data removed on the kiosk){d.log?.truncated ? ", shortened" : ""}
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ul className="mt-2 max-h-64 space-y-0.5 overflow-y-auto rounded bg-muted p-2 font-mono text-[11px]">
                  {logLines.map((l, i) => (
                    <li key={i} className="break-words">
                      {l}
                    </li>
                  ))}
                </ul>
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
  );
}

// ---------- the confirmed outcome ----------

const OUTCOME_LABEL: Record<string, string> = {
  fixed: "Fixed by the action taken",
  not_fixed: "The action didn't fix it",
  self_resolved: "Cleared by itself",
  other: "Other",
};

export function OutcomeSection({ incidentId, recorded }: {
  incidentId: number;
  recorded: { confirmed_cause: string | null; action_taken: string | null; outcome: string | null; outcome_at: string | null; outcome_by: string | null };
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [cause, setCause] = useState(recorded.confirmed_cause ?? "");
  const [action, setAction] = useState(recorded.action_taken ?? "");
  const [outcome, setOutcome] = useState(recorded.outcome ?? "");
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      authenticatedRequest("POST", `/api/incidents/${incidentId}/outcome`, { confirmed_cause: cause.trim(), action_taken: action.trim(), outcome }),
    onSuccess: () => {
      toast({ title: "Outcome recorded", description: "Later briefs can learn from it." });
      setEditing(false);
      queryClient.invalidateQueries({ queryKey: ["/api/incidents", incidentId] });
    },
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });

  if (recorded.outcome && !editing) {
    return (
      <section className="text-sm">
        <div className="mb-1 flex items-center justify-between">
          <h3 className="text-sm font-semibold">Confirmed outcome</h3>
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            Edit
          </Button>
        </div>
        <p>
          <strong>Cause:</strong> {recorded.confirmed_cause}
        </p>
        {recorded.action_taken && (
          <p>
            <strong>Action:</strong> {recorded.action_taken}
          </p>
        )}
        <p>
          <strong>Result:</strong> {OUTCOME_LABEL[recorded.outcome] ?? recorded.outcome}
        </p>
        <p className="text-xs text-muted-foreground">
          Recorded by {recorded.outcome_by ?? "an operator"} {ago(recorded.outcome_at)}.
        </p>
      </section>
    );
  }

  const submit = () => {
    if (cause.trim().length < 3) return setError("Describe the cause you confirmed (at least 3 characters).");
    if (!outcome) return setError("Choose what happened.");
    setError(null);
    save.mutate();
  };

  return (
    <section className="space-y-2 text-sm">
      <h3 className="text-sm font-semibold">Confirmed outcome</h3>
      <p className="text-xs text-muted-foreground">What it really was and what fixed it. Later briefs cite these, and the dry-run report uses them.</p>
      <div className="space-y-1">
        <Label htmlFor={`cause-${incidentId}`}>Confirmed cause</Label>
        <Input id={`cause-${incidentId}`} value={cause} maxLength={300} onChange={(e) => { setCause(e.target.value); setError(null); }} placeholder="e.g. receipt paper ran out" />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`action-${incidentId}`}>Action taken</Label>
        <Input id={`action-${incidentId}`} value={action} maxLength={300} onChange={(e) => setAction(e.target.value)} placeholder="e.g. store staff replaced the roll" />
      </div>
      <div className="space-y-1">
        <Label>Result</Label>
        <Select value={outcome} onValueChange={(v) => { setOutcome(v); setError(null); }}>
          <SelectTrigger>
            <SelectValue placeholder="Choose" />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(OUTCOME_LABEL).map(([v, l]) => (
              <SelectItem key={v} value={v}>
                {l}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {error && <p className="text-[13px] text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={save.isPending} onClick={submit}>
          Save outcome
        </Button>
        {editing && (
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        )}
      </div>
    </section>
  );
}
