import { useState, useEffect, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { authManager } from "@/lib/auth";

// ─── Types ───────────────────────────────────────────────────────────────────

interface LocalBackup {
  filename: string;
  size: number;
  sizeFormatted: string;
  createdAt: string;
}

interface DriveFile {
  id: string;
  name: string;
  size: number;
  sizeFormatted: string;
  createdAt: string;
  driveLink: string;
}

interface DBStatus {
  database: { name: string; host: string; port: string; size: string };
  localBackups: LocalBackup[];
  googleDriveConnected: boolean;
  backupDirectory: string;
}

// ─── API helpers ──────────────────────────────────────────────────────────────

async function apiFetch(path: string, options: RequestInit = {}) {
  const headers = await authManager.getAuthHeaders();
  const res = await fetch(`/api/database${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...headers, ...(options.headers || {}) },
  });
  const json = await res.json();
  if (!json.success) throw new Error(json.error || "Request failed");
  return json;
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function DatabaseManager() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<"overview" | "local" | "drive">("overview");
  const [toast, setToast] = useState<{ msg: string; type: "success" | "error" } | null>(null);
  const [restoreConfirm, setRestoreConfirm] = useState<{ type: "local" | "drive"; id: string; name: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Queries ──────────────────────────────────────────────────────────────────

  const statusQuery = useQuery<DBStatus>({
    queryKey: ["db-status"],
    queryFn: () => apiFetch("/status").then(r => r.data),
    refetchInterval: 30000,
  });

  const driveStatusQuery = useQuery<{ connected: boolean; configured: boolean }>({
    queryKey: ["google-status"],
    queryFn: () => apiFetch("/google/status").then(r => r),
    refetchInterval: 10000,
  });

  const driveFilesQuery = useQuery<DriveFile[]>({
    queryKey: ["drive-files"],
    queryFn: () => apiFetch("/google/files").then(r => r.data),
    enabled: !!driveStatusQuery.data?.connected,
  });

  // ── Mutations ─────────────────────────────────────────────────────────────────

  const showToast = (msg: string, type: "success" | "error" = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 4000);
  };

  const backupLocal = useMutation({
    mutationFn: () => apiFetch("/backup", { method: "POST" }),
    onSuccess: (d) => { showToast(`✅ Backup created: ${d.data.filename}`); queryClient.invalidateQueries({ queryKey: ["db-status"] }); },
    onError: (e: any) => showToast(e.message, "error"),
  });

  const backupDrive = useMutation({
    mutationFn: () => apiFetch("/backup/drive", { method: "POST" }),
    onSuccess: (d) => { showToast(`✅ Uploaded to Google Drive: ${d.data.driveFileName}`); queryClient.invalidateQueries({ queryKey: ["db-status", "drive-files"] }); },
    onError: (e: any) => showToast(e.message, "error"),
  });

  const restoreLocal = useMutation({
    mutationFn: (filename: string) => apiFetch("/restore/local", { method: "POST", body: JSON.stringify({ filename }) }),
    onSuccess: () => { showToast("✅ Database restored successfully!"); setRestoreConfirm(null); },
    onError: (e: any) => { showToast(e.message, "error"); setRestoreConfirm(null); },
  });

  const restoreDrive = useMutation({
    mutationFn: ({ fileId, fileName }: { fileId: string; fileName: string }) =>
      apiFetch("/restore/drive", { method: "POST", body: JSON.stringify({ fileId, fileName }) }),
    onSuccess: () => { showToast("✅ Database restored from Google Drive!"); setRestoreConfirm(null); },
    onError: (e: any) => { showToast(e.message, "error"); setRestoreConfirm(null); },
  });

  const deleteBackup = useMutation({
    mutationFn: (filename: string) => apiFetch(`/backup/${encodeURIComponent(filename)}`, { method: "DELETE" }),
    onSuccess: () => { showToast("🗑️ Backup deleted."); queryClient.invalidateQueries({ queryKey: ["db-status"] }); },
    onError: (e: any) => showToast(e.message, "error"),
  });

  const connectDrive = () => {
    apiFetch("/google/auth-url").then(d => {
      if (d.configRequired) { showToast("Google Drive not configured. Add GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET to .env", "error"); return; }
      const popup = window.open(d.authUrl, "google-drive-auth", "width=600,height=700");
      const handler = (e: MessageEvent) => {
        if (e.data === "google-drive-connected") {
          popup?.close();
          window.removeEventListener("message", handler);
          queryClient.invalidateQueries({ queryKey: ["google-status", "db-status"] });
          showToast("✅ Google Drive connected!");
        }
      };
      window.addEventListener("message", handler);
    }).catch((e: any) => showToast(e.message, "error"));
  };

  const disconnectDrive = useMutation({
    mutationFn: () => apiFetch("/google/disconnect", { method: "POST" }),
    onSuccess: () => { showToast("Google Drive disconnected."); queryClient.invalidateQueries({ queryKey: ["google-status", "db-status"] }); },
  });

  const uploadFile = async (file: File) => {
    const headers = await authManager.getAuthHeaders();
    const form = new FormData();
    form.append("sqlFile", file);
    const res = await fetch("/api/database/restore/upload", { method: "POST", headers, body: form });
    const json = await res.json();
    if (!json.success) throw new Error(json.error);
    return json;
  };

  const uploadRestore = useMutation({
    mutationFn: uploadFile,
    onSuccess: () => showToast("✅ Database restored from uploaded file!"),
    onError: (e: any) => showToast(e.message, "error"),
  });

  const status = statusQuery.data;
  const driveConnected = driveStatusQuery.data?.connected;
  const driveConfigured = driveStatusQuery.data?.configured;
  const isBusy = backupLocal.isPending || backupDrive.isPending || restoreLocal.isPending || restoreDrive.isPending || uploadRestore.isPending;

  // ── Render ────────────────────────────────────────────────────────────────────

  return (
    <div className="min-h-[60vh] text-foreground font-sans p-2">
      {/* Header */}
      <div className="mb-8">
        <h1 className="text-2xl font-bold mb-2">
          🗄️ Database Manager
        </h1>
        <p className="text-sm text-muted-foreground">Backup, restore & manage your PostgreSQL database with Google Drive sync</p>
      </div>

      {/* Toast */}
      {toast && (
        <div className={`fixed top-5 right-6 z-[9999] px-5 py-3 rounded-lg border text-sm backdrop-blur-md max-w-[420px] ${
          toast.type === "success" 
            ? "bg-emerald-500/15 border-emerald-500 text-emerald-600 dark:text-emerald-400" 
            : "bg-red-500/15 border-red-500 text-red-600 dark:text-red-400"
        }`}>
          {toast.msg}
        </div>
      )}

      {/* Restore Confirm Modal */}
      {restoreConfirm && (
        <div className="fixed inset-0 z-[9998] bg-black/70 flex items-center justify-center">
          <div className="bg-card border border-border rounded-xl p-8 max-w-[440px] w-[90%] shadow-xl">
            <h3 className="text-amber-500 text-xl font-semibold mb-3">⚠️ Confirm Database Restore</h3>
            <p className="text-muted-foreground mb-2">This will <strong className="text-destructive">overwrite</strong> the current database with:</p>
            <div className="bg-primary/10 rounded-lg px-4 py-2.5 mb-5 text-primary text-sm font-medium">{restoreConfirm.name}</div>
            <div className="flex gap-3">
              <button onClick={() => setRestoreConfirm(null)} className="flex-1 py-2.5 rounded-lg bg-secondary text-secondary-foreground border border-border hover:bg-secondary/80 transition-colors">Cancel</button>
              <button disabled={isBusy} onClick={() => {
                if (restoreConfirm.type === "local") restoreLocal.mutate(restoreConfirm.id);
                else restoreDrive.mutate({ fileId: restoreConfirm.id, fileName: restoreConfirm.name });
              }} className="flex-1 py-2.5 rounded-lg bg-destructive text-destructive-foreground hover:bg-destructive/90 font-semibold transition-colors disabled:opacity-50">
                {isBusy ? "Restoring…" : "Yes, Restore"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DB Info Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-7">
        <InfoCard icon="💾" label="Database" value={status?.database.name || "stacklens"} sub={`${status?.database.host}:${status?.database.port}`} loading={statusQuery.isLoading} />
        <InfoCard icon="📦" label="DB Size" value={status?.database.size || "—"} sub="current size" loading={statusQuery.isLoading} />
        <InfoCard icon="🗂️" label="Local Backups" value={String(status?.localBackups.length ?? "—")} sub="stored on EC2" loading={statusQuery.isLoading} />
        <InfoCard icon={driveConnected ? "✅" : "🔗"} label="Google Drive" value={driveConnected ? "Connected" : "Not Connected"} sub={driveConfigured ? "OAuth configured" : "Setup required"} loading={driveStatusQuery.isLoading} colorClass={driveConnected ? "text-emerald-500" : "text-amber-500"} />
      </div>

      {/* Tabs */}
      <div className="flex gap-1 mb-5 bg-muted rounded-xl p-1 w-fit">
        {(["overview", "local", "drive"] as const).map(t => (
          <button 
            key={t} 
            onClick={() => setActiveTab(t)} 
            className={`px-5 py-2 rounded-lg font-medium text-sm transition-all ${
              activeTab === t 
                ? "bg-background text-foreground shadow-sm" 
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {t === "overview" ? "📊 Overview" : t === "local" ? "💾 Local Backups" : "☁️ Google Drive"}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {activeTab === "overview" && (
        <OverviewTab
          onBackupLocal={() => backupLocal.mutate()}
          onBackupDrive={() => backupDrive.mutate()}
          onUploadRestore={(file) => uploadRestore.mutate(file)}
          driveConnected={!!driveConnected}
          isBusy={isBusy}
          fileInputRef={fileInputRef}
          uploadRestore={uploadRestore}
        />
      )}

      {activeTab === "local" && (
        <LocalBackupsTab
          backups={status?.localBackups || []}
          loading={statusQuery.isLoading}
          onRestore={(b) => setRestoreConfirm({ type: "local", id: b.filename, name: b.filename })}
          onDelete={(b) => deleteBackup.mutate(b.filename)}
          isBusy={isBusy}
        />
      )}

      {activeTab === "drive" && (
        <DriveTab
          connected={!!driveConnected}
          configured={!!driveConfigured}
          files={driveFilesQuery.data || []}
          loading={driveFilesQuery.isLoading}
          onConnect={connectDrive}
          onDisconnect={() => disconnectDrive.mutate()}
          onRestore={(f) => setRestoreConfirm({ type: "drive", id: f.id, name: f.name })}
          onBackupDrive={() => backupDrive.mutate()}
          isBusy={isBusy}
        />
      )}

      {/* Hidden file input */}
      <input ref={fileInputRef} type="file" accept=".sql" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadRestore.mutate(f); e.target.value = ""; }} />
    </div>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function InfoCard({ icon, label, value, sub, loading, colorClass }: any) {
  return (
    <div className="bg-card border border-border rounded-xl p-5 backdrop-blur-sm shadow-sm">
      <div className="text-2xl mb-2">{icon}</div>
      <div className="text-muted-foreground text-xs mb-1 uppercase tracking-wider font-semibold">{label}</div>
      <div className={`text-xl font-bold ${colorClass || "text-card-foreground"}`}>{loading ? "…" : value}</div>
      <div className="text-muted-foreground text-xs mt-1">{sub}</div>
    </div>
  );
}

function OverviewTab({ onBackupLocal, onBackupDrive, onUploadRestore, driveConnected, isBusy, fileInputRef, uploadRestore }: any) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
      <ActionCard
        icon="🗄️"
        title="Create Local Backup"
        desc="Dump the PostgreSQL database to a .sql file on the EC2 server."
        buttonLabel={isBusy ? "Working…" : "Create Backup"}
        onClick={onBackupLocal}
        disabled={isBusy}
        buttonClass="bg-primary text-primary-foreground hover:bg-primary/90"
      />
      <ActionCard
        icon="☁️"
        title="Backup to Google Drive"
        desc={driveConnected ? "Create a backup and upload it directly to your Google Drive." : "Connect Google Drive first from the Drive tab."}
        buttonLabel={isBusy ? "Working…" : "Backup to Drive"}
        onClick={onBackupDrive}
        disabled={isBusy || !driveConnected}
        buttonClass="bg-blue-600 text-white hover:bg-blue-700"
      />
      <ActionCard
        icon="📤"
        title="Restore from Upload"
        desc="Upload a .sql backup file from your computer to restore the database."
        buttonLabel={uploadRestore.isPending ? "Restoring…" : "Upload & Restore"}
        onClick={() => fileInputRef.current?.click()}
        disabled={isBusy}
        buttonClass="bg-amber-600 text-white hover:bg-amber-700"
      />
    </div>
  );
}

function ActionCard({ icon, title, desc, buttonLabel, onClick, disabled, buttonClass }: any) {
  return (
    <div className="bg-card border border-border rounded-2xl p-6 backdrop-blur-sm shadow-sm flex flex-col h-full">
      <div className="text-3xl mb-3">{icon}</div>
      <h3 className="text-base font-bold text-card-foreground mb-2">{title}</h3>
      <p className="text-muted-foreground text-sm mb-5 leading-relaxed flex-grow">{desc}</p>
      <button
        onClick={onClick}
        disabled={disabled}
        className={`w-full py-3 rounded-xl font-bold text-sm transition-all ${
          disabled ? "bg-secondary text-muted-foreground cursor-not-allowed" : buttonClass
        }`}
      >
        {buttonLabel}
      </button>
    </div>
  );
}

function LocalBackupsTab({ backups, loading, onRestore, onDelete, isBusy }: any) {
  return (
    <div className="bg-card border border-border rounded-2xl overflow-hidden shadow-sm">
      <div className="px-6 py-4 border-b border-border flex justify-between items-center bg-muted/30">
        <span className="font-semibold text-card-foreground">Local Backup Files on EC2</span>
        <span className="text-primary text-sm font-medium">{backups.length} file{backups.length !== 1 ? "s" : ""}</span>
      </div>
      {loading ? (
        <div className="p-10 text-center text-muted-foreground">Loading backups…</div>
      ) : backups.length === 0 ? (
        <div className="p-10 text-center text-muted-foreground">No local backups yet. Click "Create Backup" to start.</div>
      ) : (
        <div className="divide-y divide-border">
          {backups.map((b: LocalBackup) => (
            <div key={b.filename} className="flex items-center justify-between p-4 px-6 flex-wrap gap-3 hover:bg-muted/20 transition-colors">
              <div>
                <div className="text-sm font-semibold text-foreground mb-1">📄 {b.filename}</div>
                <div className="text-xs text-muted-foreground">{new Date(b.createdAt).toLocaleString()} · {b.sizeFormatted}</div>
              </div>
              <div className="flex gap-2">
                <a href={`/api/database/download/${encodeURIComponent(b.filename)}`} className="px-3.5 py-1.5 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 text-xs text-center font-medium hover:bg-blue-500/20 transition-colors cursor-pointer">⬇ Download</a>
                <button disabled={isBusy} onClick={() => onRestore(b)} className="px-3.5 py-1.5 rounded-lg bg-primary/10 text-primary border border-primary/20 text-xs font-medium hover:bg-primary/20 transition-colors disabled:opacity-50 cursor-pointer">🔄 Restore</button>
                <button disabled={isBusy} onClick={() => onDelete(b)} className="px-3.5 py-1.5 rounded-lg bg-destructive/10 text-destructive border border-destructive/20 text-xs font-medium hover:bg-destructive/20 transition-colors disabled:opacity-50 cursor-pointer">🗑 Delete</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function DriveTab({ connected, configured, files, loading, onConnect, onDisconnect, onRestore, onBackupDrive, isBusy }: any) {
  return (
    <div className="space-y-6">
      {/* Connection Status */}
      <div className={`border rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4 ${
        connected ? "bg-emerald-500/10 border-emerald-500/20" : "bg-amber-500/10 border-amber-500/20"
      }`}>
        <div>
          <div className={`font-bold mb-1.5 ${connected ? "text-emerald-600 dark:text-emerald-500" : "text-amber-600 dark:text-amber-500"}`}>
            {connected ? "✅ Google Drive Connected" : "🔗 Google Drive Not Connected"}
          </div>
          <div className="text-sm text-muted-foreground">
            {!configured ? "Add GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET to your .env file first" : connected ? "Your backups are synced with Google Drive" : "Click Connect to authorize access to Google Drive"}
          </div>
        </div>
        {connected ? (
          <button onClick={onDisconnect} className="px-5 py-2.5 rounded-xl border border-destructive/40 bg-destructive/10 text-destructive font-medium text-sm hover:bg-destructive/20 transition-colors">
            Disconnect
          </button>
        ) : (
          <button onClick={onConnect} disabled={!configured} className={`px-5 py-2.5 rounded-xl font-bold text-sm transition-colors ${
            configured ? "bg-blue-600 text-white hover:bg-blue-700" : "bg-secondary text-muted-foreground cursor-not-allowed"
          }`}>
            🔑 Connect Google Drive
          </button>
        )}
      </div>

      {connected && (
        <>
          <div className="flex justify-between items-center px-1">
            <span className="font-semibold text-card-foreground">Backups in Google Drive</span>
            <button disabled={isBusy} onClick={onBackupDrive} className="px-5 py-2 rounded-xl bg-primary text-primary-foreground font-bold text-sm hover:bg-primary/90 transition-colors disabled:opacity-50">
              {isBusy ? "Working…" : "☁️ Backup Now to Drive"}
            </button>
          </div>

          <div className="bg-card border border-border rounded-2xl overflow-hidden shadow-sm">
            {loading ? (
              <div className="p-10 text-center text-muted-foreground">Loading Drive files…</div>
            ) : files.length === 0 ? (
              <div className="p-10 text-center text-muted-foreground">No backup files found in Google Drive.</div>
            ) : (
              <div className="divide-y divide-border">
                {files.map((f: DriveFile) => (
                  <div key={f.id} className="flex items-center justify-between p-4 px-6 flex-wrap gap-3 hover:bg-muted/20 transition-colors">
                    <div>
                      <div className="text-sm font-semibold text-foreground mb-1">☁️ {f.name}</div>
                      <div className="text-xs text-muted-foreground">{f.createdAt ? new Date(f.createdAt).toLocaleString() : "Unknown date"} · {f.sizeFormatted}</div>
                    </div>
                    <div className="flex gap-2">
                      <a href={f.driveLink} target="_blank" rel="noreferrer" className="px-3.5 py-1.5 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 text-xs text-center font-medium hover:bg-blue-500/20 transition-colors cursor-pointer">👁 View</a>
                      <button disabled={isBusy} onClick={() => onRestore(f)} className="px-3.5 py-1.5 rounded-lg bg-primary/10 text-primary border border-primary/20 text-xs font-medium hover:bg-primary/20 transition-colors disabled:opacity-50 cursor-pointer">🔄 Restore</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
