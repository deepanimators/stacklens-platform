import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import RFB from "@novnc/novnc/core/rfb.js";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Lock, Monitor, ShieldCheck } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { authenticatedRequest } from "@/lib/auth";

/**
 * Remote desktop to a Windows kiosk (plan §6 phase 4d, D10). StackLens brokers the session: a
 * technician with a fresh authenticator code asks from an open incident; the kiosk takes the payment
 * lock and confirms payments are idle; the agent's outbound tunnel and this browser viewer meet at
 * the StackLens relay. The viewer token lives only in this component's memory.
 */

interface RemoteState {
  env_on: boolean;
  switch_on: boolean;
  enabled: boolean;
  max_minutes: number;
  may_connect: boolean;
  mfa: { enrolled: boolean };
}
export interface RemoteSessionRow {
  id: number;
  status: string;
  reason: string;
  created_at: string;
  ended_at: string | null;
  end_reason: string | null;
  max_minutes: number;
  requested_by: string | null;
}
interface SessionView extends RemoteSessionRow {
  kiosk_number: string;
  begin_at: string | null;
  agent_connected_at: string | null;
  viewer_connected_at: string | null;
  ends_at: string | null;
  bytes_to_viewer: number;
  bytes_from_viewer: number;
  lock: { state_after?: string } | null;
  payment_check: { state?: string } | null;
  validation: { ok?: boolean } | null;
}

const STATUS_STYLE: Record<string, string> = {
  requested: "bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100",
  connecting: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200",
  active: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  ending: "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200",
  ended: "bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100",
  refused: "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200",
  failed: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
};

export const REMOTE_REASON: Record<string, string> = {
  ended_by_technician: "ended by the technician",
  ended_by_admin: "ended by an admin",
  viewer_closed: "the viewer was closed",
  viewer_never_joined: "no viewer joined",
  time_limit: "the time limit passed",
  time_limit_on_kiosk: "the time limit passed",
  switched_off: "remote desktop was switched off",
  kiosk_closed_tunnel: "the kiosk closed the tunnel",
  screen_server_closed: "the kiosk's screen server closed",
  tunnel_closed: "the tunnel closed",
  payment_open: "a payment was open",
  payment_unverified: "payments couldn't be checked",
  lock_held_by_other_owner: "another lock was held",
  lock_unconfirmed: "the lock couldn't be confirmed",
  kiosk_out_of_service: "the kiosk is held out of service",
  remote_desktop_not_enabled_on_kiosk: "the kiosk isn't opted in to remote desktop",
  validation_failed: "the kiosk failed its health check afterwards (it stays out of service)",
  kiosk_did_not_answer: "the kiosk didn't answer",
  no_result_from_kiosk: "no result from the kiosk",
  relay_lost_session: "the server restarted",
  payment_source_not_configured: "the kiosk has no payment source configured",
};
export const remoteReason = (r: string | null | undefined) =>
  !r ? "" : REMOTE_REASON[r] ?? REMOTE_REASON[r.split(":")[0]] ?? r.replace(/^begin_no_go:/, "server said no: ").replace(/_/g, " ");

export function RemoteDesktopSection({ incidentId, kioskNumber, resolved, sessions }: {
  incidentId: number; kioskNumber: string | null; resolved: boolean; sessions: RemoteSessionRow[] | undefined;
}) {
  const { data: st } = useQuery<RemoteState>({
    queryKey: ["/api/remote-sessions/state"],
    queryFn: () => authenticatedRequest("GET", "/api/remote-sessions/state"),
    refetchInterval: 30000,
  });
  const [asking, setAsking] = useState(false);
  const [live, setLive] = useState<{ id: number; token: string } | null>(null);
  const past = sessions ?? [];
  if (!kioskNumber || !st) return null;
  if (!st.enabled && past.length === 0) return null;
  const open = past.find((s) => ["requested", "connecting", "active", "ending"].includes(s.status));
  const offReason = !st.env_on ? "STACKLENS_REMOTE_DESKTOP isn't on" : !st.switch_on ? "switched off on the Playbooks page" : "";

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Monitor className="h-4 w-4" /> Remote desktop
        </h3>
        {!resolved && st.may_connect && (
          <Button size="sm" variant="outline" disabled={!st.enabled || !!open} title={offReason || (open ? `Session #${open.id} is open` : undefined)}
            onClick={() => setAsking(true)}>
            <Monitor className="mr-1 h-3.5 w-3.5" /> Connect to {kioskNumber}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {!st.enabled
          ? `Off (${offReason}).`
          : !st.may_connect
            ? "Only technicians and admins can connect."
            : `See and control the kiosk's screen for up to ${st.max_minutes} min. Payments stay blocked for the whole session, and the kiosk is checked before it goes back into service.`}
      </p>
      {past.length > 0 && (
        <ul className="space-y-1 text-xs">
          {past.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-2">
              <Badge className={`border-0 ${STATUS_STYLE[s.status] ?? ""}`}>{s.status}</Badge>
              <span>#{s.id} · {s.requested_by ?? "?"} · {new Date(s.created_at).toLocaleTimeString()}</span>
              <span className="text-muted-foreground">“{s.reason}”{s.end_reason ? ` · ${remoteReason(s.end_reason)}` : ""}</span>
            </li>
          ))}
        </ul>
      )}
      {asking && (
        <RequestDialog incidentId={incidentId} kioskNumber={kioskNumber} state={st} onClose={() => setAsking(false)}
          onStarted={(id, token) => { setAsking(false); setLive({ id, token }); }} />
      )}
      {live && <ViewerDialog id={live.id} token={live.token} incidentId={incidentId} onClose={() => setLive(null)} />}
    </section>
  );
}

function RequestDialog({ incidentId, kioskNumber, state, onClose, onStarted }: {
  incidentId: number; kioskNumber: string; state: RemoteState; onClose: () => void; onStarted: (id: number, token: string) => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [code, setCode] = useState("");
  const [enrol, setEnrol] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const enrolled = state.mfa.enrolled;

  const startEnrol = useMutation({
    mutationFn: () => authenticatedRequest("POST", "/api/remote-sessions/mfa/enroll"),
    onSuccess: (r) => setEnrol(r),
    onError: (e: Error) => toast({ title: "Couldn't start setup", description: e.message, variant: "destructive" }),
  });
  const confirm = useMutation({
    mutationFn: () => authenticatedRequest("POST", "/api/remote-sessions/mfa/confirm", { code }),
    onSuccess: () => {
      toast({ title: "Authenticator set up", description: "Use the next code to connect." });
      setEnrol(null);
      setCode("");
      queryClient.invalidateQueries({ queryKey: ["/api/remote-sessions/state"] });
    },
    onError: (e: Error) => toast({ title: "Not set up", description: e.message, variant: "destructive" }),
  });
  const request = useMutation({
    mutationFn: () => authenticatedRequest("POST", "/api/remote-sessions", { incident_id: incidentId, reason, code }),
    onSuccess: (r: { session_id: number; viewer_token: string }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/incidents", incidentId] });
      onStarted(r.session_id, r.viewer_token);
    },
    onError: (e: Error) => toast({ title: "Not connected", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Monitor className="h-5 w-5" /> Remote desktop to {kioskNumber}</DialogTitle>
          <DialogDescription>
            The kiosk stops taking payments for the session. It starts only if no payment is open, and goes back into service only after a health check.
          </DialogDescription>
        </DialogHeader>
        {!enrolled ? (
          <div className="space-y-3 text-sm">
            <p className="flex items-center gap-2 font-medium"><ShieldCheck className="h-4 w-4" /> Set up an authenticator app first</p>
            <p className="text-muted-foreground">Each session needs a fresh code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).</p>
            {!enrol ? (
              <Button size="sm" onClick={() => startEnrol.mutate()} disabled={startEnrol.isPending}>Start setup</Button>
            ) : (
              <>
                <p>Add this key to the app (time-based, 6 digits):</p>
                <p className="break-all rounded bg-muted p-2 font-mono text-sm tracking-wider">{enrol.secret.replace(/(.{4})/g, "$1 ").trim()}</p>
                <p className="text-xs text-muted-foreground">Or open this link on the phone: <span className="break-all font-mono">{enrol.otpauth_uri}</span></p>
                <Label htmlFor="mfa-confirm">Code from the app</Label>
                <div className="flex gap-2">
                  <Input id="mfa-confirm" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
                  <Button onClick={() => confirm.mutate()} disabled={code.length !== 6 || confirm.isPending}>Confirm</Button>
                </div>
              </>
            )}
          </div>
        ) : (
          <form className="space-y-3 text-sm" onSubmit={(e) => { e.preventDefault(); request.mutate(); }}>
            <div className="space-y-1">
              <Label htmlFor="rd-reason">Why do you need the session?</Label>
              <Textarea id="rd-reason" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder="For example: app frozen on the payment screen; diagnostics didn't show why" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rd-code">Authenticator code</Label>
              <Input id="rd-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
            </div>
            <Button type="submit" className="w-full" disabled={reason.trim().length < 5 || code.length !== 6 || request.isPending}>
              <Lock className="mr-1 h-4 w-4" /> Lock payments and connect
            </Button>
            <p className="text-xs text-muted-foreground">Up to {state.max_minutes} min. Your name, the reason and every step are recorded on the incident.</p>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function size(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const STEP_TEXT: Record<string, string> = {
  requested: "Waiting for the kiosk: it takes the payment lock and checks no payment is open…",
  connecting: "Payments locked. The kiosk is opening its tunnel…",
  active: "Connected",
  ending: "Ending: the kiosk is checking its health before it goes back into service…",
};

function ViewerDialog({ id, token, incidentId, onClose }: { id: number; token: string; incidentId: number; onClose: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  // A callback ref: the dialog mounts its content after the first render, so a plain ref is still
  // empty when the effect first runs and the viewer would never connect.
  const [screen, setScreen] = useState<HTMLDivElement | null>(null);
  const rfb = useRef<any>(null);
  const [viewerState, setViewerState] = useState("connecting");
  const [now, setNow] = useState(Date.now());
  const { data: s } = useQuery<SessionView>({
    queryKey: ["/api/remote-sessions", id],
    queryFn: () => authenticatedRequest("GET", `/api/remote-sessions/${id}`),
    refetchInterval: 1500,
  });
  const done = s && ["ended", "refused", "failed"].includes(s.status);

  useEffect(() => {
    if (!screen || rfb.current) return;
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const r = new RFB(screen, `${proto}://${window.location.host}/api/remote-sessions/${id}/view`, {
      wsProtocols: ["binary", `stacklens.token.${token}`],
    });
    r.scaleViewport = true;
    r.resizeSession = false;
    r.viewOnly = false;
    r.addEventListener("connect", () => setViewerState("connected"));
    r.addEventListener("disconnect", () => setViewerState("disconnected"));
    r.addEventListener("securityfailure", () => setViewerState("refused"));
    rfb.current = r;
    return () => {
      try {
        r.disconnect();
      } catch {
        /* already closed */
      }
    };
  }, [screen, id, token]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (done) {
      queryClient.invalidateQueries({ queryKey: ["/api/incidents", incidentId] });
      try {
        rfb.current?.disconnect();
      } catch {
        /* closed */
      }
    }
  }, [done, incidentId, queryClient]);

  const end = useMutation({
    mutationFn: () => authenticatedRequest("POST", `/api/remote-sessions/${id}/end`),
    onError: (e: Error) => toast({ title: "Couldn't end the session", description: e.message, variant: "destructive" }),
  });
  const close = () => {
    if (!done) end.mutate();
    onClose();
  };
  const left = s?.ends_at ? Math.max(0, Math.round((new Date(s.ends_at).getTime() - now) / 1000)) : null;

  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className="flex h-[92vh] max-w-[96vw] flex-col gap-2 p-3 sm:max-w-[96vw]">
        <DialogHeader className="space-y-1">
          <DialogTitle className="flex flex-wrap items-center gap-2 text-base">
            <Monitor className="h-4 w-4" /> Remote desktop · {s?.kiosk_number ?? "…"} · session #{id}
            {s && <Badge className={`border-0 ${STATUS_STYLE[s.status] ?? ""}`}>{s.status}</Badge>}
            {left !== null && !done && <span className="text-sm font-normal text-muted-foreground">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} left</span>}
          </DialogTitle>
          <DialogDescription>
            {done
              ? `Session ${s!.status}${s!.end_reason ? `: ${remoteReason(s!.end_reason)}` : ""}.${s!.validation ? s!.validation.ok ? " The kiosk passed its health check and is back in service." : " The kiosk failed its health check and stays out of service." : ""}`
              : s?.status === "active" && viewerState === "connected"
                ? "You're controlling the kiosk. Payments are blocked until you end the session."
                : STEP_TEXT[s?.status ?? "requested"]}
          </DialogDescription>
        </DialogHeader>
        <div ref={setScreen} className="min-h-0 flex-1 overflow-hidden rounded-md border bg-black" data-testid="remote-screen" />
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            {s ? `${size(s.bytes_to_viewer)} from the kiosk · ${size(s.bytes_from_viewer)} of input · ` : ""}
            No clipboard or file transfer. Every session is recorded on the incident.
          </span>
          {done ? (
            <Button size="sm" onClick={onClose}>Close</Button>
          ) : (
            <Button size="sm" variant="destructive" onClick={() => end.mutate()} disabled={end.isPending || s?.status === "ending"}>End session</Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------- kill switch (Playbooks page) ----------

export function RemoteDesktopSwitchCard({ isAdmin }: { isAdmin: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data } = useQuery<RemoteState>({
    queryKey: ["/api/remote-sessions/state"],
    queryFn: () => authenticatedRequest("GET", "/api/remote-sessions/state"),
    refetchInterval: 15000,
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => authenticatedRequest("PUT", "/api/remote-sessions/switch", { enabled }),
    onSuccess: (r: RemoteState) => {
      toast({ title: r.switch_on ? "Remote desktop switched on" : "Remote desktop switched off", description: r.switch_on ? undefined : "Open sessions end now." });
      queryClient.invalidateQueries({ queryKey: ["/api/remote-sessions/state"] });
    },
    onError: (e: Error) => toast({ title: "Not changed", description: e.message, variant: "destructive" }),
  });
  if (!data) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Monitor className="h-5 w-5" /> Remote desktop
          <Badge variant={data.enabled ? "default" : "secondary"}>{data.enabled ? "on" : "off"}</Badge>
        </CardTitle>
        <CardDescription>
          Technicians and admins can see and control a kiosk's screen from an open incident, after an authenticator code. Payments stay blocked for the
          session, it ends after {data.max_minutes} min at most, and the kiosk goes back into service only after a health check. Each kiosk must opt in
          (<span className="font-mono">remote_desktop</span> in agent.json).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <div className="flex items-center gap-3">
          <Switch checked={data.switch_on} disabled={!isAdmin || toggle.isPending} onCheckedChange={(v) => toggle.mutate(v)} />
          <span>{data.switch_on ? "Allowed" : "Switched off"}: off ends open sessions and refuses new ones.</span>
        </div>
        {!data.env_on && <p className="text-muted-foreground">Also needs STACKLENS_REMOTE_DESKTOP=on in the server's environment.</p>}
      </CardContent>
    </Card>
  );
}
