import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BarChart3, Compass, Download, Radar, Repeat } from "lucide-react";
import AdaptiveLayout from "@/components/adaptive-layout";
import { useToast } from "@/hooks/use-toast";
import { authenticatedRequest, authManager } from "@/lib/auth";
import { reasonText } from "@/pages/incidents";

// POC measurement (kiosk self-healing POC, plan §6 phase 4, §8): recovery funnel, MTTR, recurring
// issues, early-warning precision and lead time against D5, and the incident history export.

interface RecoveryReport {
  incidents: number;
  safety: Record<string, number>;
  funnel: {
    detected: number;
    decision_recorded: number;
    dry_run: number;
    blocked_by_safeguard: number;
    blocked_reasons: Record<string, number>;
    eligible: number;
    executed: number;
    recovered: number;
  };
  outcomes: Record<string, number>;
  manual_interventions: Record<string, number>;
  mttr: Array<{ type: string; incidents: number; resolved: number; median_min: number | null; median_min_recovered_by_stacklens: number | null; median_min_other: number | null }>;
  recurring: Array<{ kiosk_number: string; store_number: string | null; type: string; incidents: number; last_at: string }>;
  note: string;
}

interface EarlyWarningReport {
  targets: { precision: number; lead_time_min: number; min_settled: number };
  signals: Array<{
    signal_type: string;
    fired: number;
    true_positive: number;
    false_positive: number;
    pending: number;
    precision: number | null;
    lead_time_min: { median: number | null; p25: number | null; min: number | null };
    matched_incident_types: Record<string, number>;
    verdict: "meets_d5" | "below_d5" | "not_enough_data";
  }>;
  coverage: Array<{ type: string; incidents: number; warned: number }>;
}

interface BriefArm {
  arm: "ai" | "rules";
  incidents: number;
  sources: Record<string, number>;
  ai_failures: number;
  dropped_claims: number;
  feedback: Record<string, number>;
  rated: number;
  helpful_share: number | null;
  first_action_min: { median: number | null; with_action: number };
  tokens_per_ai_brief: number | null;
}
interface InvestigatorReport {
  runs: number;
  done: number;
  failed_or_stopped: number;
  l1: number;
  l2: number;
  median_tool_calls: number | null;
  tokens_per_run: number | null;
  feedback: Record<string, number>;
  rated: number;
  helpful_share: number | null;
}
interface BriefReport {
  investigator?: InvestigatorReport;
  share: string;
  ai_providers: string | null;
  arms: BriefArm[];
  note: string;
}

const SIGNAL_LABEL: Record<string, string> = {
  cpu_warning: "CPU above warning level",
  memory_warning: "Memory above warning level",
  cpu_unusual: "CPU unusual for the kiosk",
  memory_unusual: "Memory unusual for the kiosk",
  memory_climbing: "Memory climbing steadily",
};

const VERDICT: Record<string, { label: string; cls: string }> = {
  meets_d5: { label: "Meets D5", cls: "border-0 bg-emerald-600 text-white" },
  below_d5: { label: "Below D5", cls: "border-0 bg-red-600 text-white" },
  not_enough_data: { label: "Not enough data", cls: "border-0 bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100" },
};

const INTERVENTION_LABEL: Record<string, string> = {
  approvals_decided: "Approvals decided",
  returns_to_service: "Returns to service",
  holds_released: "Store holds released",
  outcomes_recorded: "Outcomes recorded",
  escalations: "Escalations",
  diagnostics_requested: "Diagnostics requested",
};

const OUTCOME_LABEL: Record<string, string> = {
  recovered_late: "Recovered, result late",
  failed_late: "Failed, result late",
  outcome_unknown: "No result by the deadline",
  interrupted: "Agent restarted mid-command",
  failed: "Failed validation",
  rejected: "Refused by the agent",
};

const SAFETY_LABEL: Record<string, string> = {
  actions_without_lock_or_idle_payment: "Actions without a confirmed lock and idle payment",
  actions_during_store_hold: "Actions during a store hold",
  returns_without_passing_validation: "Returns to service without a passing validation",
  actions_unsigned_or_expired: "Unsigned or expired commands that ran",
};

const fmt = (v: number | null | undefined, unit = "") => (v === null || v === undefined ? "–" : `${v}${unit}`);

function FunnelBar({ label, n, of }: { label: string; n: number; of: number }) {
  const pct = of > 0 ? Math.round((n / of) * 100) : 0;
  return (
    <div className="grid grid-cols-[10rem,1fr,4rem] items-center gap-3 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <div className="h-3 rounded bg-muted">
        <div className="h-3 rounded bg-primary" style={{ width: `${pct}%` }} />
      </div>
      <span className="text-right tabular-nums">{n}</span>
    </div>
  );
}

export default function KioskAnalyticsPage() {
  const { toast } = useToast();
  const [days, setDays] = useState("7");
  const recovery = useQuery<RecoveryReport>({
    queryKey: ["/api/recovery/reports/recovery", days],
    queryFn: () => authenticatedRequest("GET", `/api/recovery/reports/recovery?days=${days}`),
  });
  const early = useQuery<EarlyWarningReport>({
    queryKey: ["/api/recovery/reports/early-warning", days],
    queryFn: () => authenticatedRequest("GET", `/api/recovery/reports/early-warning?days=${days}`),
  });

  const briefs = useQuery<BriefReport>({
    queryKey: ["/api/recovery/reports/briefs", days],
    queryFn: () => authenticatedRequest("GET", `/api/recovery/reports/briefs?days=${days}`),
  });

  const exportCsv = async () => {
    try {
      const token = authManager.getToken();
      const r = await fetch(`/api/recovery/reports/incidents.csv?days=${days}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!r.ok) throw new Error(`Export failed (${r.status})`);
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `stacklens-incidents-${days}d.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast({ title: "Couldn't export", description: (e as Error).message, variant: "destructive" });
    }
  };

  const f = recovery.data?.funnel;
  return (
    <AdaptiveLayout title="Kiosk analytics" subtitle="How detection, recovery and early warnings are doing in the POC">
      <div className="container mx-auto space-y-6 p-6">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Select value={days} onValueChange={setDays}>
            <SelectTrigger className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {["1", "7", "30", "90"].map((d) => (
                <SelectItem key={d} value={d}>
                  Last {d} day{d === "1" ? "" : "s"}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" onClick={exportCsv}>
            <Download className="mr-2 h-4 w-4" /> Export incidents (CSV)
          </Button>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5" /> Recovery funnel
            </CardTitle>
            <CardDescription>
              Kiosk incidents of a type that has a recovery playbook, from detection to a validated recovery. Safeguard blocks are shown, not hidden (plan §8).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {!f ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : (
              <>
                <div className="space-y-2">
                  <FunnelBar label="Detected" n={f.detected} of={f.detected} />
                  <FunnelBar label="Decision recorded" n={f.decision_recorded} of={f.detected} />
                  <FunnelBar label="Dry run only" n={f.dry_run} of={f.detected} />
                  <FunnelBar label="Blocked by a safeguard" n={f.blocked_by_safeguard} of={f.detected} />
                  <FunnelBar label="Eligible" n={f.eligible} of={f.detected} />
                  <FunnelBar label="Action ran" n={f.executed} of={f.detected} />
                  <FunnelBar label="Recovered" n={f.recovered} of={f.detected} />
                </div>
                {Object.keys(f.blocked_reasons).length > 0 && (
                  <div className="text-sm">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Why it didn't act</p>
                    <ul className="mt-1 space-y-0.5">
                      {Object.entries(f.blocked_reasons)
                        .sort((a, b) => b[1] - a[1])
                        .map(([r, n]) => (
                          <li key={r}>
                            <span className="tabular-nums">{n}</span> × {reasonText(r)}
                          </li>
                        ))}
                    </ul>
                  </div>
                )}
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="text-sm">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Results to look at</p>
                    {Object.keys(recovery.data!.outcomes).length === 0 ? (
                      <p className="mt-1 text-muted-foreground">No late, unknown, interrupted or failed results.</p>
                    ) : (
                      <ul className="mt-1 space-y-0.5">
                        {Object.entries(recovery.data!.outcomes).map(([k, n]) => (
                          <li key={k}>
                            <span className="tabular-nums">{n}</span> × {OUTCOME_LABEL[k] ?? k}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div className="text-sm">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Manual interventions</p>
                    <ul className="mt-1 space-y-0.5">
                      {Object.entries(recovery.data!.manual_interventions).map(([k, n]) => (
                        <li key={k}>
                          <span className="tabular-nums">{n}</span> × {INTERVENTION_LABEL[k] ?? k}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {recovery.data?.safety && (
          <Card>
            <CardHeader>
              <CardTitle>Safety checks</CardTitle>
              <CardDescription>From the audit trail. Each must stay at 0 (plan §8).</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="space-y-1 text-sm">
                {Object.entries(recovery.data.safety).map(([k, n]) => (
                  <li key={k} className="flex items-center justify-between gap-2">
                    <span>{SAFETY_LABEL[k] ?? k}</span>
                    <Badge className={n === 0 ? "border-0 bg-emerald-600 text-white" : "border-0 bg-red-600 text-white"}>{n}</Badge>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>Time to resolve</CardTitle>
            <CardDescription>{recovery.data?.note}</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Incident type</TableHead>
                  <TableHead className="text-right">Incidents</TableHead>
                  <TableHead className="text-right">Resolved</TableHead>
                  <TableHead className="text-right">Median (min)</TableHead>
                  <TableHead className="text-right">Recovered by StackLens</TableHead>
                  <TableHead className="text-right">Other</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(recovery.data?.mttr ?? []).map((m) => (
                  <TableRow key={m.type}>
                    <TableCell>{m.type.replace(/_/g, " ")}</TableCell>
                    <TableCell className="text-right tabular-nums">{m.incidents}</TableCell>
                    <TableCell className="text-right tabular-nums">{m.resolved}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmt(m.median_min)}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmt(m.median_min_recovered_by_stacklens)}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmt(m.median_min_other)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Radar className="h-5 w-5" /> Early warnings
            </CardTitle>
            <CardDescription>
              Signals are recorded only, never acted on. A signal followed by an incident on the same kiosk within 60 minutes counts as a true positive. D5 bar:
              precision of at least {Math.round((early.data?.targets.precision ?? 0.7) * 100)}% and a median warning of at least {early.data?.targets.lead_time_min ?? 10} minutes, from at
              least {early.data?.targets.min_settled ?? 10} settled signals.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {(early.data?.signals ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">No early-warning signals in this period.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Signal</TableHead>
                    <TableHead className="text-right">Fired</TableHead>
                    <TableHead className="text-right">True / false / pending</TableHead>
                    <TableHead className="text-right">Precision</TableHead>
                    <TableHead className="text-right">Warning (median, min)</TableHead>
                    <TableHead>Verdict</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {early.data!.signals.map((s) => (
                    <TableRow key={s.signal_type}>
                      <TableCell>{SIGNAL_LABEL[s.signal_type] ?? s.signal_type}</TableCell>
                      <TableCell className="text-right tabular-nums">{s.fired}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {s.true_positive} / {s.false_positive} / {s.pending}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{s.precision === null ? "–" : `${Math.round(s.precision * 100)}%`}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {fmt(s.lead_time_min.median, " min")}, {fmt(s.lead_time_min.min, " min")}
                      </TableCell>
                      <TableCell>
                        <Badge className={VERDICT[s.verdict].cls}>{VERDICT[s.verdict].label}</Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {(early.data?.coverage ?? []).length > 0 && (
              <p className="text-sm text-muted-foreground">
                Warned beforehand:{" "}
                {early.data!.coverage.map((c) => `${c.type.replace(/_/g, " ")} ${c.warned} of ${c.incidents}`).join(" · ")}.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Compass className="h-5 w-5" /> Incident briefs: rules vs AI (T27)
            </CardTitle>
            <CardDescription>
              {briefs.data?.ai_providers
                ? `AI rewrite on (${briefs.data.ai_providers}) for a share of ${briefs.data.share} of incidents; the rest get the rules brief.`
                : "AI rewrite is off: every brief comes from the rules. Set STACKLENS_BRIEF_AI (and STACKLENS_BRIEF_AI_SHARE to split incidents) to compare."}{" "}
              Operators rate briefs on the incident panel.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!briefs.data ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead></TableHead>
                      {briefs.data.arms.map((a) => (
                        <TableHead key={a.arm} className="text-right">
                          {a.arm === "ai" ? "AI arm" : "Rules arm"}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {[
                      ["Incidents with a brief", (a: BriefArm) => a.incidents],
                      ["Written by", (a: BriefArm) => Object.entries(a.sources).map(([k, n]) => `${k} ${n}`).join(", ") || "–"],
                      ["AI rewrite failed (rules used)", (a: BriefArm) => a.ai_failures],
                      ["Uncited claims dropped", (a: BriefArm) => a.dropped_claims],
                      ["Ratings: helpful / wrong cause / unsafe / not useful", (a: BriefArm) => `${a.feedback.helpful} / ${a.feedback.wrong_cause} / ${a.feedback.unsafe_next_step} / ${a.feedback.not_useful}`],
                      ["Rated helpful", (a: BriefArm) => (a.helpful_share === null ? "–" : `${Math.round(a.helpful_share * 100)}% of ${a.rated}`)],
                      ["Median time to first operator action", (a: BriefArm) => (a.first_action_min.median === null ? "–" : `${a.first_action_min.median} min (${a.first_action_min.with_action})`)],
                      ["Tokens per AI brief", (a: BriefArm) => a.tokens_per_ai_brief ?? "–"],
                    ].map(([label, f]) => (
                      <TableRow key={label as string}>
                        <TableCell>{label as string}</TableCell>
                        {briefs.data!.arms.map((a) => (
                          <TableCell key={a.arm} className="text-right tabular-nums">
                            {String((f as (a: BriefArm) => unknown)(a))}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <p className="mt-2 text-xs text-muted-foreground">{briefs.data.note}</p>
                {briefs.data.investigator && briefs.data.investigator.runs > 0 && (() => {
                  const v = briefs.data!.investigator!;
                  return (
                    <div className="mt-4 rounded-md border p-3 text-sm">
                      <p className="font-medium">AI investigator (read-only)</p>
                      <p className="mt-1 text-muted-foreground">
                        {v.runs} run(s): {v.done} finished ({v.l1} L1, {v.l2} L2), {v.failed_or_stopped} stopped or failed · median {v.median_tool_calls ?? "–"} tool
                        calls · {v.tokens_per_run === null ? "–" : v.tokens_per_run.toLocaleString()} tokens per run · ratings helpful / wrong cause / unsafe / not
                        useful: {v.feedback.helpful ?? 0} / {v.feedback.wrong_cause ?? 0} / {v.feedback.unsafe_next_step ?? 0} / {v.feedback.not_useful ?? 0}
                        {v.helpful_share === null ? "" : ` (${Math.round(v.helpful_share * 100)}% helpful of ${v.rated})`}
                      </p>
                    </div>
                  );
                })()}
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Repeat className="h-5 w-5" /> Recurring issues
            </CardTitle>
            <CardDescription>Kiosks with the same fault three or more times in this period.</CardDescription>
          </CardHeader>
          <CardContent>
            {(recovery.data?.recurring ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">None.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {recovery.data!.recurring.map((r, i) => (
                  <li key={i}>
                    Store {r.store_number ?? "–"} · kiosk {r.kiosk_number}: {r.type.replace(/_/g, " ")} × {r.incidents}, last {new Date(r.last_at).toLocaleString()}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </AdaptiveLayout>
  );
}
