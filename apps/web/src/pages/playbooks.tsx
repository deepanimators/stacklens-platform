import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ShieldCheck, Wrench } from "lucide-react";
import AdaptiveLayout from "@/components/adaptive-layout";
import { useToast } from "@/hooks/use-toast";
import { authenticatedRequest, authManager } from "@/lib/auth";

// Playbook editor v0 (kiosk self-healing POC, plan §6 phase 3).

interface Playbook {
  id: number;
  name: string;
  incident_type: string;
  scenario: string | null;
  action: string;
  approval_mode: "auto" | "approval" | "never";
  requires_payment_lock: boolean;
  correlation_delay_sec: number;
  max_attempts: number;
  cooldown_sec: number;
  result_timeout_sec: number;
  approval_timeout_min: number;
  payment_retry_sec: number;
  enabled: boolean;
  dry_run: boolean;
  updated_at: string;
  updated_by_name: string | null;
  runs_7d: number;
}

type Editable = Pick<
  Playbook,
  | "enabled"
  | "dry_run"
  | "approval_mode"
  | "requires_payment_lock"
  | "correlation_delay_sec"
  | "cooldown_sec"
  | "result_timeout_sec"
  | "approval_timeout_min"
  | "payment_retry_sec"
>;

const EDITABLE: Array<keyof Editable> = [
  "enabled",
  "dry_run",
  "approval_mode",
  "requires_payment_lock",
  "correlation_delay_sec",
  "cooldown_sec",
  "result_timeout_sec",
  "approval_timeout_min",
  "payment_retry_sec",
];

const MODE_LABEL: Record<string, string> = { auto: "Automatic", approval: "Needs approval", never: "Alert only" };
const ACTION_LABEL: Record<string, string> = {
  restart_app: "Restart the kiosk app",
  restart_spooler: "Restart the print spooler",
  clear_print_queue: "Clear the print queue",
  none: "No action",
};

const NUMBERS: Array<{ key: keyof Editable; label: string; unit: string; help: string }> = [
  { key: "correlation_delay_sec", label: "Correlation delay", unit: "s", help: "Wait for other kiosks in the store before acting" },
  { key: "cooldown_sec", label: "Cooldown", unit: "s", help: "Minimum gap between runs on one kiosk" },
  { key: "result_timeout_sec", label: "Result deadline", unit: "s", help: "No result by then → outcome unknown, escalate" },
  { key: "approval_timeout_min", label: "Approval expires", unit: "min", help: "Unanswered approvals escalate" },
  { key: "payment_retry_sec", label: "Payment retry window", unit: "s", help: "How long to wait for an open payment" },
];

function PlaybookCard({ p, isAdmin }: { p: Playbook; isAdmin: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Editable>(p);
  useEffect(() => setDraft(p), [p]);
  const changed = EDITABLE.filter((k) => draft[k] !== p[k]);
  const save = useMutation({
    mutationFn: () =>
      authenticatedRequest("PATCH", `/api/recovery/playbooks/${p.id}`, Object.fromEntries(changed.map((k) => [k, draft[k]]))),
    onSuccess: () => {
      toast({ title: `Saved: ${p.name}` });
      queryClient.invalidateQueries({ queryKey: ["/api/recovery/playbooks"] });
    },
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  const set = <K extends keyof Editable>(k: K, v: Editable[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const restarts = p.action !== "none";

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1">
          <CardTitle className="text-base">
            {p.scenario ? `${p.scenario} · ` : ""}
            {p.name}
          </CardTitle>
          <CardDescription>
            When: {p.incident_type.replace(/_/g, " ")} · Action: {ACTION_LABEL[p.action] ?? p.action} · {p.runs_7d} decision(s) in 7 days
          </CardDescription>
        </div>
        <div className="flex flex-wrap justify-end gap-1">
          {!p.enabled ? (
            <Badge variant="outline">Off</Badge>
          ) : p.dry_run ? (
            <Badge className="border-0 bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100">Dry run</Badge>
          ) : (
            <Badge className="border-0 bg-emerald-600 text-white">Live</Badge>
          )}
          <Badge variant="secondary">{MODE_LABEL[p.approval_mode]}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm">
            <span>Enabled</span>
            <Switch checked={draft.enabled} disabled={!isAdmin} onCheckedChange={(v) => set("enabled", v)} />
          </label>
          <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm">
            <span title="Record what it would do, send nothing">Dry run</span>
            <Switch checked={draft.dry_run} disabled={!isAdmin} onCheckedChange={(v) => set("dry_run", v)} />
          </label>
          <div className="space-y-1 text-sm">
            <Label>Mode</Label>
            <Select value={draft.approval_mode} disabled={!isAdmin} onValueChange={(v) => set("approval_mode", v as Editable["approval_mode"])}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(restarts ? ["auto", "approval", "never"] : ["never"]).map((m) => (
                  <SelectItem key={m} value={m}>
                    {MODE_LABEL[m]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2 rounded-md border p-3 text-sm" title="Maintenance lock and independent payment check">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>
              Payment safeguard: <strong>{draft.requires_payment_lock ? "on" : "off"}</strong>
              {restarts && <span className="block text-xs text-muted-foreground">Required for any restart</span>}
            </span>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {NUMBERS.map((n) => (
            <div key={n.key} className="space-y-1 text-sm">
              <Label htmlFor={`${p.id}-${n.key}`}>
                {n.label} ({n.unit})
              </Label>
              <Input
                id={`${p.id}-${n.key}`}
                type="number"
                min={0}
                value={String(draft[n.key])}
                disabled={!isAdmin}
                onChange={(e) => set(n.key, Number(e.target.value) as never)}
              />
              <p className="text-xs text-muted-foreground">{n.help}</p>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            One attempt per incident (fixed for the POC). Last changed {new Date(p.updated_at).toLocaleString()}
            {p.updated_by_name ? ` by ${p.updated_by_name}` : ""}.
          </span>
          {isAdmin && (
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" disabled={changed.length === 0 || save.isPending} onClick={() => setDraft(p)}>
                Undo
              </Button>
              <Button size="sm" disabled={changed.length === 0 || save.isPending} onClick={() => save.mutate()}>
                Save
              </Button>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export default function PlaybooksPage() {
  const user = authManager.getUser();
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";
  const { data, isLoading, error } = useQuery<{ playbooks: Playbook[] }>({
    queryKey: ["/api/recovery/playbooks"],
    queryFn: () => authenticatedRequest("GET", "/api/recovery/playbooks"),
  });
  const live = (data?.playbooks ?? []).filter((p) => p.enabled && !p.dry_run && p.approval_mode !== "never").length;

  return (
    <AdaptiveLayout title="Playbooks" subtitle="What StackLens may do on a kiosk when a fault is confirmed">
      <div className="container mx-auto space-y-6 p-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Wrench className="h-5 w-5" /> Recovery playbooks
            </CardTitle>
            <CardDescription>
              {live === 0
                ? "Recovery is off: every playbook is in dry run or alert only, so StackLens records what it would do and sends nothing."
                : `${live} playbook(s) can send commands to kiosks.`}{" "}
              Every command is signed, expires after 60 s and runs once. The kiosk re-checks the fault, takes the maintenance lock and confirms no payment
              is open before it acts. A store-wide fault holds all automatic actions in that store.
            </CardDescription>
          </CardHeader>
        </Card>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : error ? (
          <p className="text-sm text-destructive">Couldn't load playbooks: {(error as Error).message}</p>
        ) : (
          (data?.playbooks ?? []).map((p) => <PlaybookCard key={p.id} p={p} isAdmin={isAdmin} />)
        )}
      </div>
    </AdaptiveLayout>
  );
}
