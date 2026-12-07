import React, { useEffect, useState } from "react";
import {
  FolderOpen,
  Import,
  Layers,
  Palette,
  PanelLeft,
  Pencil,
  Plug,
  Plus,
  Server,
  Settings,
  Sparkles,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from "lucide-react";
import { HostProfile, SessionInfo, SettingsInfo, WorkspaceInfo, apiFetch } from "./api";
import { THEMES, ThemeId, getTheme } from "./themes";
import { TerminalPane } from "./components/TerminalPane";
import { SftpPanel } from "./components/SftpPanel";
import { AiCopilotPanel } from "./components/AiCopilotPanel";
import { HostModal } from "./components/HostModal";
import { WorkspaceManagerModal } from "./components/WorkspaceManagerModal";

export default function App() {
  const [backendReady, setBackendReady] = useState(false);
  const [hosts, setHosts] = useState<HostProfile[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [settings, setSettings] = useState<SettingsInfo | null>(null);
  const [workspaces, setWorkspaces] = useState<string[]>(["workspace-linux", "workspace-ruckus", "global"]);
  const [defaultWorkspace, setDefaultWorkspace] = useState<string>(
    () => localStorage.getItem("aiterm_workspace") || "workspace-linux"
  );
  const [sessionWorkspaces, setSessionWorkspaces] = useState<Record<string, string>>({});
  const [showWorkspaceModal, setShowWorkspaceModal] = useState(false);
  const [hostPendingDelete, setHostPendingDelete] = useState<HostProfile | null>(null);

  const [showSidebar, setShowSidebar] = useState(true);
  const [showSftp, setShowSftp] = useState(false);
  const [showAi, setShowAi] = useState(true);
  const [themeId, setThemeId] = useState<ThemeId>(() => {
    const saved = localStorage.getItem("aiterm_theme") || "midnight";
    return getTheme(saved).id;
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", themeId);
    localStorage.setItem("aiterm_theme", themeId);
  }, [themeId]);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem("aiterm_sidebar_width"));
    return saved >= 170 && saved <= 420 ? saved : 245;
  });
  const [aiWidth, setAiWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem("aiterm_ai_width"));
    return saved >= 280 && saved <= 900 ? saved : 420;
  });
  const [sftpHeight, setSftpHeight] = useState<number>(() => {
    const saved = Number(localStorage.getItem("aiterm_sftp_height"));
    return saved >= 140 && saved <= 520 ? saved : 240;
  });
  const [draggingPane, setDraggingPane] = useState<"sidebar" | "ai" | "sftp" | null>(null);
  const [hostModalInitial, setHostModalInitial] = useState<Partial<HostProfile> | null>(null);
  const [showSettingsModal, setShowSettingsModal] = useState(false);

  const startResize = (
    pane: "sidebar" | "ai" | "sftp",
    e: React.MouseEvent
  ) => {
    e.preventDefault();
    setDraggingPane(pane);
    const startX = e.clientX;
    const startY = e.clientY;
    const initialSidebar = sidebarWidth;
    const initialAi = aiWidth;
    const initialSftp = sftpHeight;

    const onMove = (ev: MouseEvent) => {
      if (pane === "sidebar") {
        const next = Math.min(420, Math.max(170, initialSidebar + (ev.clientX - startX)));
        setSidebarWidth(next);
        localStorage.setItem("aiterm_sidebar_width", String(Math.round(next)));
      } else if (pane === "ai") {
        const maxAi = Math.max(420, window.innerWidth - 340);
        const next = Math.min(maxAi, Math.max(280, initialAi - (ev.clientX - startX)));
        setAiWidth(next);
        localStorage.setItem("aiterm_ai_width", String(Math.round(next)));
      } else if (pane === "sftp") {
        const maxSftp = Math.max(260, window.innerHeight - 220);
        const next = Math.min(maxSftp, Math.max(140, initialSftp - (ev.clientY - startY)));
        setSftpHeight(next);
        localStorage.setItem("aiterm_sftp_height", String(Math.round(next)));
      }
    };

    const onUp = () => {
      setDraggingPane(null);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };

    document.body.style.cursor = pane === "sftp" ? "row-resize" : "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const [selectedProvider, setSelectedProvider] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const [providerTestResult, setProviderTestResult] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3500);
  };

  // Poll backend health on startup until Python FastAPI sidecar is ready
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        await apiFetch("/api/health");
        if (!cancelled) {
          setBackendReady(true);
          refreshAll();
        }
      } catch {
        if (!cancelled) {
          setTimeout(check, 800);
        }
      }
    };
    check();
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshAll = async () => {
    try {
      const [hRes, sRes, cfgRes, wsRes] = await Promise.all([
        apiFetch<{ hosts: HostProfile[] }>("/api/hosts"),
        apiFetch<{ sessions: SessionInfo[] }>("/api/sessions"),
        apiFetch<SettingsInfo>("/api/settings"),
        apiFetch<{ workspaces: WorkspaceInfo[] }>("/api/workspaces"),
      ]);
      setHosts(hRes.hosts);
      setSessions(sRes.sessions);
      setSettings(cfgRes);
      const wsNames = (wsRes.workspaces || []).map((w) => w.name);
      if (wsNames.length > 0) setWorkspaces(wsNames);
      setSelectedProvider((prev) => prev || cfgRes.default_provider);
      setSelectedModel((prev) => prev || cfgRes.model);
    } catch {
      // ignore initial race
    }
  };

  const activeWorkspace = activeSessionId
    ? sessionWorkspaces[activeSessionId] || defaultWorkspace
    : defaultWorkspace;

  const setActiveWorkspace = (ws: string) => {
    setDefaultWorkspace(ws);
    localStorage.setItem("aiterm_workspace", ws);
    if (activeSessionId) {
      setSessionWorkspaces((prev) => ({ ...prev, [activeSessionId]: ws }));
    }
  };

  const handleConnect = async (
    profile: Omit<HostProfile, "id"> & { id?: string; saveProfile: boolean }
  ) => {
    if (profile.saveProfile) {
      await apiFetch("/api/hosts", {
        method: "POST",
        body: JSON.stringify({
          ...(profile.id ? { id: profile.id } : {}),
          name: profile.name,
          host: profile.host,
          port: profile.port,
          username: profile.username,
          auth_type: profile.auth_type,
          private_key_path: profile.private_key_path,
          password: profile.password,
          group: profile.group,
          workspace: profile.workspace || defaultWorkspace,
          notes: profile.notes,
        }),
      });
    }

    const res = await apiFetch<{ session: SessionInfo }>("/api/sessions/connect", {
      method: "POST",
      body: JSON.stringify({
        name: profile.name,
        host: profile.host,
        port: profile.port,
        username: profile.username,
        auth_type: profile.auth_type,
        password: profile.password,
        private_key_path: profile.private_key_path,
      }),
    });

    await refreshAll();
    const targetWs = profile.workspace || defaultWorkspace;
    setSessionWorkspaces((prev) => ({ ...prev, [res.session.session_id]: targetWs }));
    setActiveSessionId(res.session.session_id);
    notify(`Connected to ${res.session.username}@${res.session.host} (${targetWs})`);
  };

  const handleQuickConnectHost = async (host: HostProfile) => {
    if (host.auth_type === "password" && !host.password) {
      setHostModalInitial(host);
      return;
    }
    try {
      await handleConnect({ ...host, saveProfile: false });
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
      setHostModalInitial(host);
    }
  };

  const handleCloseTab = async (sessionId: string) => {
    try {
      await apiFetch(`/api/sessions/${sessionId}`, { method: "DELETE" });
    } catch {
      // ignore
    }
    setSessions((prev) => {
      const next = prev.filter((s) => s.session_id !== sessionId);
      if (activeSessionId === sessionId) {
        setActiveSessionId(next.length ? next[next.length - 1].session_id : null);
      }
      return next;
    });
  };

  const handleImportSshConfig = async () => {
    try {
      const res = await apiFetch<{ imported_count: number; hosts: HostProfile[] }>(
        "/api/hosts/import-ssh-config",
        { method: "POST" }
      );
      setHosts(res.hosts);
      notify(
        res.imported_count > 0
          ? `Imported ${res.imported_count} host(s) from ~/.ssh/config`
          : "No new hosts found in ~/.ssh/config"
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteHost = async (host: HostProfile) => {
    await apiFetch(`/api/hosts/${host.id}`, { method: "DELETE" });
    setHosts((prev) => prev.filter((h) => h.id !== host.id));
    setHostPendingDelete(null);
    notify(`Deleted host "${host.name}"`);
  };

  const handleTestProvider = async () => {
    setProviderTestResult("Testing...");
    try {
      const res = await apiFetch<{ ok: boolean; provider: string; model?: string; detail: string }>(
        "/api/settings/test",
        {
          method: "POST",
          body: JSON.stringify({
            provider: selectedProvider || null,
            model: selectedModel || null,
          }),
        }
      );
      setProviderTestResult(
        res.ok
          ? `Connected to ${res.provider}/${res.model} (${res.detail})`
          : `Failed (${res.provider}): ${res.detail}`
      );
    } catch (err) {
      setProviderTestResult(`Error: ${err}`);
    }
  };

  return (
    <div className="app-shell">
      {/* Top Bar */}
      <header className="topbar">
        <div className="brand">
          <TerminalIcon size={16} />
          <span>AI Term</span>
          <span
            style={{ fontSize: 10.5, fontWeight: 500, color: "var(--text-2)", fontFamily: "var(--font-mono)" }}
            title={`Version ${__APP_VERSION__} (commit ${__GIT_COMMIT__})`}
          >
            v{__APP_VERSION__} ({__GIT_COMMIT__})
          </span>
        </div>

        <button
          className={`icon-btn ${showSidebar ? "active" : ""}`}
          onClick={() => setShowSidebar((v) => !v)}
          title="Toggle Hosts Sidebar"
        >
          <PanelLeft size={15} />
        </button>

        <div className="tabs-strip">
          {sessions.map((s) => (
            <div
              key={s.session_id}
              className={`tab-pill ${activeSessionId === s.session_id ? "active" : ""}`}
              onClick={() => setActiveSessionId(s.session_id)}
              style={{ cursor: "pointer" }}
            >
              <span className={`tab-dot ${s.connected ? "" : "offline"}`} />
              <span>{s.name}</span>
              <button
                className="icon-btn"
                style={{ padding: 2 }}
                onClick={(e) => {
                  e.stopPropagation();
                  handleCloseTab(s.session_id);
                }}
                title="Disconnect & close tab"
              >
                <X size={12} />
              </button>
            </div>
          ))}
          <button
            className="icon-btn"
            onClick={() => setHostModalInitial({})}
            title="New SSH Connection"
          >
            <Plus size={14} /> New SSH
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            className="icon-btn"
            onClick={() => setShowWorkspaceModal(true)}
            title="Workspaces, System Prompts, Skills & MCP"
          >
            <Layers size={14} color="var(--accent)" /> Workspaces
          </button>
          <button
            className={`icon-btn ${showSftp ? "active" : ""}`}
            onClick={() => setShowSftp((v) => !v)}
            disabled={!activeSessionId}
            title="Toggle SFTP File Browser"
          >
            <FolderOpen size={14} /> SFTP
          </button>
          <button
            className={`icon-btn ${showAi ? "active" : ""}`}
            onClick={() => setShowAi((v) => !v)}
            title="Toggle AI Assistant Panel"
          >
            <Sparkles size={14} /> AI
          </button>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <Palette size={13} color="var(--accent)" />
            <select
              value={themeId}
              onChange={(e) => setThemeId(e.target.value as ThemeId)}
              title="Color Theme"
              style={{
                padding: "3px 6px",
                fontSize: 11.5,
                background: "var(--bg-2)",
                color: "var(--text-1)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                cursor: "pointer",
              }}
            >
              {THEMES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
          <button
            className="icon-btn"
            onClick={async () => {
              setProviderTestResult(null);
              setShowSettingsModal(true);
              try {
                const fresh = await apiFetch<SettingsInfo>("/api/settings");
                setSettings(fresh);
                if (fresh.providers.length && !fresh.providers.includes(selectedProvider)) {
                  setSelectedProvider(fresh.default_provider);
                  setSelectedModel(fresh.model);
                }
              } catch {
                // keep existing settings
              }
            }}
            title="AI Provider Settings"
            data-tooltip="AI Provider Settings"
          >
            <Settings size={14} />
          </button>
          <span
            style={{
              fontSize: 11,
              color: backendReady ? "var(--green)" : "var(--amber)",
              padding: "2px 6px",
              borderRadius: 999,
              background: "var(--bg-2)",
            }}
          >
            {backendReady ? "● Engine" : "○ Starting..."}
          </span>
        </div>
      </header>

      {/* Main 3-Pane Workspace */}
      <main className="workspace">
        {/* Left Hosts Sidebar */}
        {showSidebar && (
          <>
            <aside className="sidebar" style={{ width: sidebarWidth }}>
            <div className="pane-header">
              <span>SSH Hosts</span>
              <div style={{ display: "flex", gap: 4 }}>
                <button
                  className="icon-btn"
                  onClick={handleImportSshConfig}
                  title="Import ~/.ssh/config"
                  data-tooltip="Import ~/.ssh/config"
                >
                  <Import size={13} />
                </button>
                <button
                  className="icon-btn"
                  onClick={() => setHostModalInitial({})}
                  title="Add Host"
                  data-tooltip="Add new SSH host"
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>

            <div className="hosts-list">
              {hosts.length === 0 ? (
                <div style={{ color: "var(--text-2)", fontSize: 12, padding: 8 }}>
                  No saved hosts yet. Click <strong>+</strong> to add one or import{" "}
                  <code>~/.ssh/config</code>.
                </div>
              ) : (
                hosts.map((h) => (
                  <div key={h.id} className="host-card">
                    <div className="host-card-top">
                      <span className="host-name" title={h.name}>
                        <Server size={12} style={{ marginRight: 5, verticalAlign: -1 }} />
                        {h.name}
                      </span>
                      {h.workspace && (
                        <span
                          style={{
                            fontSize: 9.5,
                            padding: "1px 5px",
                            borderRadius: 999,
                            background: "var(--bg-3)",
                            color: "var(--accent)",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {h.workspace.replace(/^workspace-/, "")}
                        </span>
                      )}
                    </div>
                    <div className="host-meta">
                      {h.username}@{h.host}:{h.port} ({h.auth_type})
                    </div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        marginTop: 5,
                        paddingTop: 5,
                        borderTop: "1px solid rgba(255, 255, 255, 0.05)",
                      }}
                    >
                      <button
                        className="btn-primary"
                        style={{ padding: "3px 9px", fontSize: 11 }}
                        onClick={() => handleQuickConnectHost(h)}
                        title={`Connect to ${h.name}`}
                      >
                        <Plug size={11} /> Connect
                      </button>
                      <div style={{ display: "flex", gap: 4 }}>
                        <button
                          className="icon-btn"
                          style={{ padding: 4 }}
                          onClick={() => setHostModalInitial(h)}
                          title={`Edit ${h.name}`}
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          className="icon-btn"
                          style={{ padding: 4, color: "#f87171" }}
                          onClick={() => setHostPendingDelete(h)}
                          title={`Delete ${h.name}`}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </aside>
            <div
              className={`resizer-v ${draggingPane === "sidebar" ? "dragging" : ""}`}
              onMouseDown={(e) => startResize("sidebar", e)}
              title="Drag to resize Hosts sidebar"
            />
          </>
        )}

        {/* Center Terminal Stack + SFTP Drawer */}
        <section className="center-pane">
          <div className="terminal-stack">
            {sessions.length === 0 ? (
              <div className="empty-state">
                <TerminalIcon size={44} color="var(--accent)" />
                <h2 style={{ margin: 0, color: "var(--text-0)" }}>AI SSH Terminal</h2>
                <p style={{ margin: 0, maxWidth: 420 }}>
                  Connect to any Linux server via SSH. AI Assistant sees your live terminal screen,
                  classifies command risk, and can execute multi-step diagnostics with your approval.
                </p>
                <div style={{ display: "flex", gap: 10, marginTop: 6 }}>
                  <button className="btn-primary" onClick={() => setHostModalInitial({})}>
                    <Plus size={14} /> New SSH Connection
                  </button>
                  <button className="btn-secondary" onClick={handleImportSshConfig}>
                    <Import size={14} /> Import ~/.ssh/config
                  </button>
                </div>
              </div>
            ) : (
              sessions.map((s) => (
                <TerminalPane
                  key={s.session_id}
                  sessionId={s.session_id}
                  active={activeSessionId === s.session_id}
                  themeId={themeId}
                  onStatusChange={(connected) => {
                    setSessions((prev) =>
                      prev.map((item) =>
                        item.session_id === s.session_id ? { ...item, connected } : item
                      )
                    );
                  }}
                />
              ))
            )}
          </div>

          {showSftp && activeSessionId && (
            <>
              <div
                className={`resizer-h ${draggingPane === "sftp" ? "dragging" : ""}`}
                onMouseDown={(e) => startResize("sftp", e)}
                title="Drag to resize SFTP drawer"
              />
              <div style={{ height: sftpHeight, flexShrink: 0 }}>
                <SftpPanel sessionId={activeSessionId} />
              </div>
            </>
          )}
        </section>

        {/* Right AI Copilot Pane — keep one mounted per tab so switching tabs preserves chat & plan */}
        {showAi && sessions.length > 0 && (
          <>
            <div
              className={`resizer-v ${draggingPane === "ai" ? "dragging" : ""}`}
              onMouseDown={(e) => startResize("ai", e)}
              title="Drag to resize Terminal / AI Assistant width"
            />
            <div style={{ width: aiWidth, flexShrink: 0, height: "100%", position: "relative" }}>
              {sessions.map((s) => {
                const isActive = activeSessionId === s.session_id;
                const sessionWs = sessionWorkspaces[s.session_id] || defaultWorkspace;
                return (
                  <div
                    key={s.session_id}
                    style={{
                      display: isActive ? "flex" : "none",
                      width: "100%",
                      height: "100%",
                    }}
                  >
                    <AiCopilotPanel
                      sessionId={s.session_id}
                      hostKey={`${s.username}@${s.host}:${s.port}`}
                      sessions={sessions}
                      settings={settings}
                      selectedProvider={selectedProvider}
                      selectedModel={selectedModel}
                      workspace={sessionWs}
                      workspaces={workspaces}
                      onChangeWorkspace={(ws) => {
                        setSessionWorkspaces((prev) => ({ ...prev, [s.session_id]: ws }));
                        if (isActive) setActiveWorkspace(ws);
                      }}
                      onOpenWorkspaceManager={() => setShowWorkspaceModal(true)}
                    />
                  </div>
                );
              })}
            </div>
          </>
        )}
      </main>

      {/* Host Connect / Save Modal */}
      {hostModalInitial !== null && (
        <HostModal
          initial={hostModalInitial}
          workspaces={workspaces}
          onClose={() => setHostModalInitial(null)}
          onConnect={handleConnect}
        />
      )}

      {/* Workspace / Prompts / Skills / MCP Manager Modal */}
      {showWorkspaceModal && (
        <WorkspaceManagerModal
          activeWorkspace={activeWorkspace}
          onSelectWorkspace={setActiveWorkspace}
          onWorkspacesChanged={refreshAll}
          onClose={() => setShowWorkspaceModal(false)}
        />
      )}

      {/* Delete Host Confirmation Modal */}
      {hostPendingDelete && (
        <div className="modal-backdrop" onClick={() => setHostPendingDelete(null)}>
          <div className="modal-card" style={{ width: 380 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, fontSize: 15, color: "#f87171" }}>Delete SSH Host?</h3>
              <button className="icon-btn" onClick={() => setHostPendingDelete(null)}>
                <X size={15} />
              </button>
            </div>
            <div style={{ fontSize: 12.5, color: "var(--text-1)", lineHeight: 1.5 }}>
              Are you sure you want to remove{" "}
              <strong>{hostPendingDelete.name}</strong> (
              <code>
                {hostPendingDelete.username}@{hostPendingDelete.host}:{hostPendingDelete.port}
              </code>
              ) from your saved hosts?
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button className="btn-secondary" onClick={() => setHostPendingDelete(null)}>
                Cancel
              </button>
              <button
                style={{
                  background: "#dc2626",
                  color: "#fff",
                  padding: "6px 12px",
                  borderRadius: 6,
                  fontWeight: 600,
                  fontSize: 12,
                }}
                onClick={() => handleDeleteHost(hostPendingDelete)}
              >
                Delete Host
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Settings Modal */}
      {showSettingsModal && (
        <div className="modal-backdrop" onClick={() => setShowSettingsModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, fontSize: 15 }}>AI Provider Settings</h3>
              <button className="icon-btn" onClick={() => setShowSettingsModal(false)}>
                <X size={16} />
              </button>
            </div>

            <div style={{ fontSize: 12, color: "var(--text-2)" }}>
              Config loaded from:{" "}
              <code style={{ color: "var(--text-1)" }}>{settings?.config_path || "defaults"}</code>
              <br />
              Automatically reuses <code>~/.config/aishell/config.toml</code> if{" "}
              <code>~/.config/aiterm/config.toml</code> is not present.
            </div>

            <div className="form-grid">
              <div className="form-field">
                <label>Active Provider</label>
                <select
                  value={selectedProvider}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSelectedProvider(next);
                    const nextModel = settings?.provider_models?.[next];
                    if (nextModel !== undefined) {
                      setSelectedModel(nextModel);
                    }
                  }}
                >
                  {(settings?.providers?.length ? settings.providers : [selectedProvider].filter(Boolean)).map(
                    (p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    )
                  )}
                </select>
              </div>
              <div className="form-field">
                <label>Model Override</label>
                <input
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                  placeholder="Default from config.toml"
                />
              </div>
            </div>

            {providerTestResult && (
              <div className="proposal-output" style={{ fontSize: 12 }}>
                {providerTestResult}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button className="btn-secondary" onClick={handleTestProvider}>
                Test Connection
              </button>
              <button className="btn-primary" onClick={() => setShowSettingsModal(false)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div
          style={{
            position: "fixed",
            bottom: 16,
            left: "50%",
            transform: "translateX(-50%)",
            background: "var(--bg-3)",
            border: "1px solid var(--accent)",
            padding: "8px 14px",
            borderRadius: 8,
            fontSize: 12.5,
            zIndex: 100,
          }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}
