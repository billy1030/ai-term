import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Download,
  FolderOpen,
  Import,
  Layers,
  Link2,
  Palette,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Play,
  Plug,
  Plus,
  Search,
  Server,
  Settings,
  Sparkles,
  Terminal as TerminalIcon,
  Trash2,
  Upload,
  X,
} from "lucide-react";

interface LaunchGroup {
  id: string;
  name: string;
  hostIds: string[];
}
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
  const [attachedSnippets, setAttachedSnippets] = useState<
    Record<string, { id: number; text: string } | null>
  >({});
  const [autoLinkMap, setAutoLinkMap] = useState<Record<string, string[]>>({});
  const [launchGroups, setLaunchGroups] = useState<LaunchGroup[]>(() => {
    try {
      const raw = localStorage.getItem("aiterm_launch_groups");
      return raw ? (JSON.parse(raw) as LaunchGroup[]) : [];
    } catch {
      return [];
    }
  });
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupHostIds, setNewGroupHostIds] = useState<string[]>([]);
  const [launchingGroupId, setLaunchingGroupId] = useState<string | null>(null);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [hostSearch, setHostSearch] = useState("");
  const [groupSearch, setGroupSearch] = useState("");
  const [expandedHostIds, setExpandedHostIds] = useState<Record<string, boolean>>({});
  const [sidebarTab, setSidebarTab] = useState<"hosts" | "groups">("hosts");
  const [includeConfigToml, setIncludeConfigToml] = useState<boolean>(true);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState<boolean>(false);

  const filteredGroups = React.useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    if (!q) return launchGroups;
    return launchGroups.filter((g) => {
      if (g.name.toLowerCase().includes(q)) return true;
      return g.hostIds.some((id) => {
        const h = hosts.find((x) => x.id === id);
        return h ? h.name.toLowerCase().includes(q) || h.host.toLowerCase().includes(q) : false;
      });
    });
  }, [launchGroups, hosts, groupSearch]);

  const toggleHostExpanded = (id: string) => {
    setExpandedHostIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const filteredHosts = React.useMemo(() => {
    const q = hostSearch.trim().toLowerCase();
    if (!q) return hosts;
    return hosts.filter(
      (h) =>
        h.name.toLowerCase().includes(q) ||
        h.host.toLowerCase().includes(q) ||
        h.username.toLowerCase().includes(q) ||
        (h.workspace || "").toLowerCase().includes(q)
    );
  }, [hosts, hostSearch]);

  useEffect(() => {
    try {
      localStorage.setItem("aiterm_launch_groups", JSON.stringify(launchGroups));
    } catch {
      // ignore
    }
  }, [launchGroups]);

  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteQuery("");
        setPaletteIndex(0);
        setShowCommandPalette((v) => !v);
      }
    };
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, []);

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

  const handleLaunchGroup = async (group: LaunchGroup) => {
    const targets = group.hostIds
      .map((id) => hosts.find((h) => h.id === id))
      .filter((h): h is HostProfile => Boolean(h));
    if (targets.length === 0) {
      notify(`Launch group "${group.name}" has no valid saved hosts.`);
      return;
    }
    setLaunchingGroupId(group.id);
    try {
      const opened: { session: SessionInfo; workspace: string }[] = [];
      const failed: string[] = [];
      await Promise.all(
        targets.map(async (h) => {
          try {
            const res = await apiFetch<{ session: SessionInfo }>("/api/sessions/connect", {
              method: "POST",
              body: JSON.stringify({
                name: h.name,
                host: h.host,
                port: h.port,
                username: h.username,
                auth_type: h.auth_type,
                password: h.password,
                private_key_path: h.private_key_path,
              }),
            });
            opened.push({ session: res.session, workspace: h.workspace || defaultWorkspace });
          } catch {
            failed.push(h.name);
          }
        })
      );
      await refreshAll();
      if (opened.length > 0) {
        setSessionWorkspaces((prev) => {
          const next = { ...prev };
          for (const item of opened) {
            next[item.session.session_id] = item.workspace;
          }
          return next;
        });
        const primaryId = opened[0].session.session_id;
        const linkedIds = opened.slice(1).map((x) => x.session.session_id);
        if (linkedIds.length > 0) {
          setAutoLinkMap((prev) => ({ ...prev, [primaryId]: linkedIds }));
        }
        setActiveSessionId(primaryId);
        setShowAi(true);
        notify(
          failed.length
            ? `Launched ${opened.length} host(s) & linked (${failed.length} failed: ${failed.join(", ")})`
            : `Launched & linked ${opened.length} hosts in "${group.name}"`
        );
      } else {
        notify(`Failed to connect any host in "${group.name}"`);
      }
    } finally {
      setLaunchingGroupId(null);
    }
  };

  const handleSaveLaunchGroup = () => {
    const name = newGroupName.trim();
    if (!name || newGroupHostIds.length === 0) return;
    setLaunchGroups((prev) => [
      ...prev,
      { id: `grp-${Date.now()}`, name, hostIds: newGroupHostIds },
    ]);
    setNewGroupName("");
    setNewGroupHostIds([]);
    setShowGroupModal(false);
    setSidebarTab("groups");
    setShowSidebar(true);
    notify(`Saved launch group "${name}"`);
  };

  const handleSaveLinkedAsGroup = (sessionIds: string[]) => {
    const matchedSessions = sessionIds
      .map((id) => sessions.find((s) => s.session_id === id))
      .filter((s): s is SessionInfo => Boolean(s));
    const matchedHostIds: string[] = [];
    for (const s of matchedSessions) {
      const h =
        hosts.find((x) => x.name === s.name) ||
        hosts.find((x) => x.host === s.host && x.username === s.username && x.port === s.port);
      if (h && !matchedHostIds.includes(h.id)) {
        matchedHostIds.push(h.id);
      }
    }
    const suggestedName = matchedSessions.map((s) => s.name).join(" + ");
    setNewGroupName(suggestedName);
    setNewGroupHostIds(matchedHostIds);
    setShowGroupModal(true);
  };

  const paletteActions = React.useMemo(() => {
    const items: { id: string; category: string; label: string; hint?: string; run: () => void }[] =
      [];
    for (const g of launchGroups) {
      const names = g.hostIds
        .map((id) => hosts.find((h) => h.id === id)?.name)
        .filter(Boolean)
        .join(" + ");
      items.push({
        id: `grp-${g.id}`,
        category: "Launch Group",
        label: `Launch & Link: ${g.name}`,
        hint: names,
        run: () => handleLaunchGroup(g),
      });
    }
    for (const s of sessions) {
      items.push({
        id: `tab-${s.session_id}`,
        category: "Open Tab",
        label: `Switch to ${s.name}`,
        hint: `${s.username}@${s.host}`,
        run: () => setActiveSessionId(s.session_id),
      });
    }
    for (const h of hosts) {
      items.push({
        id: `host-${h.id}`,
        category: "Connect SSH",
        label: `Connect ${h.name}`,
        hint: `${h.username}@${h.host}:${h.port}`,
        run: () => handleQuickConnectHost(h),
      });
    }
    items.push(
      {
        id: "act-new-ssh",
        category: "Action",
        label: "New SSH Connection",
        run: () => setHostModalInitial({}),
      },
      {
        id: "act-new-group",
        category: "Action",
        label: "Create Multi-Host Launch Group",
        run: () => {
          setNewGroupName("");
          setNewGroupHostIds([]);
          setShowGroupModal(true);
        },
      },
      {
        id: "act-workspaces",
        category: "Action",
        label: "Open Workspaces, Prompts, Skills & MCP",
        run: () => setShowWorkspaceModal(true),
      },
      {
        id: "act-sftp",
        category: "Action",
        label: showSftp ? "Hide SFTP Browser" : "Show SFTP Browser",
        run: () => {
          if (activeSessionId) setShowSftp((v) => !v);
        },
      },
      {
        id: "act-ai",
        category: "Action",
        label: showAi ? "Hide AI Assistant" : "Show AI Assistant",
        run: () => setShowAi((v) => !v),
      },
      {
        id: "act-sidebar",
        category: "Action",
        label: showSidebar ? "Hide Hosts Sidebar" : "Show Hosts Sidebar",
        run: () => setShowSidebar((v) => !v),
      },
      {
        id: "act-settings",
        category: "Action",
        label: "Open AI Provider Settings",
        run: () => {
          setProviderTestResult(null);
          setShowSettingsModal(true);
        },
      }
    );
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.label.toLowerCase().includes(q) ||
        i.category.toLowerCase().includes(q) ||
        (i.hint || "").toLowerCase().includes(q)
    );
  }, [launchGroups, sessions, hosts, showSftp, showAi, showSidebar, activeSessionId, paletteQuery]);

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

  const handleExportBackup = async () => {
    setBackupBusy(true);
    setBackupStatus(null);
    try {
      const now = new Date();
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(
        now.getDate()
      ).padStart(2, "0")}-${String(now.getHours()).padStart(2, "0")}${String(
        now.getMinutes()
      ).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}`;
      const defaultName = `aiterm-backup-${stamp}.zip`;
      let destPath: string | null = null;
      const isTauri =
        typeof window !== "undefined" &&
        ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
      if (isTauri) {
        destPath = await invoke<string | null>("pick_save_path", { defaultName });
        if (!destPath) return;
      }
      const uiState = {
        launch_groups: launchGroups,
        theme: themeId,
        default_workspace: defaultWorkspace,
        run_mode: localStorage.getItem("aiterm_run_mode") || "safe",
      };
      const res = await apiFetch<{ saved: boolean; path: string; file_count: number }>(
        "/api/backup/export",
        {
          method: "POST",
          body: JSON.stringify({
            dest_path: destPath,
            include_config_toml: includeConfigToml,
            ui_state: uiState,
          }),
        }
      );
      setBackupStatus(`✓ Exported ${res.file_count} item(s) to ${res.path}`);
      notify(`Backup saved (${res.file_count} items)`);
    } catch (err) {
      setBackupStatus(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBackupBusy(false);
    }
  };

  const handleImportBackup = async () => {
    setBackupBusy(true);
    setBackupStatus(null);
    try {
      const isTauri =
        typeof window !== "undefined" &&
        ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
      let srcPath: string | null = null;
      if (isTauri) {
        srcPath = await invoke<string | null>("pick_open_zip_path");
      } else {
        srcPath = window.prompt("Enter full path to aiterm-backup-*.zip:");
      }
      if (!srcPath) return;

      const res = await apiFetch<{
        restored: boolean;
        file_count: number;
        restored_config_toml: boolean;
        ui_state?: {
          launch_groups?: LaunchGroup[];
          theme?: ThemeId;
          default_workspace?: string;
          run_mode?: string;
        } | null;
      }>("/api/backup/import", {
        method: "POST",
        body: JSON.stringify({
          src_path: srcPath,
          restore_config_toml: includeConfigToml,
        }),
      });

      if (res.ui_state) {
        if (Array.isArray(res.ui_state.launch_groups)) {
          setLaunchGroups(res.ui_state.launch_groups);
        }
        if (res.ui_state.theme) {
          setThemeId(getTheme(res.ui_state.theme).id);
        }
        if (res.ui_state.default_workspace) {
          setDefaultWorkspace(res.ui_state.default_workspace);
          localStorage.setItem("aiterm_workspace", res.ui_state.default_workspace);
        }
        if (res.ui_state.run_mode) {
          localStorage.setItem("aiterm_run_mode", res.ui_state.run_mode);
        }
      }
      await refreshAll();
      setBackupStatus(
        `✓ Restored ${res.file_count} item(s)${res.restored_config_toml ? " (including config.toml)" : ""}`
      );
      notify(`Backup restored (${res.file_count} items)`);
    } catch (err) {
      setBackupStatus(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBackupBusy(false);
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
            onClick={() => {
              setPaletteQuery("");
              setPaletteIndex(0);
              setShowCommandPalette(true);
            }}
            title="Command Palette (Ctrl+K)"
            data-tooltip="Command Palette (Ctrl+K)"
            style={{
              background: "var(--bg-2)",
              border: "1px solid var(--border)",
              padding: "3px 8px",
              fontSize: 11,
              color: "var(--text-2)",
            }}
          >
            <Search size={12} /> Ctrl+K
          </button>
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
        {/* Collapsed Left Sidebar Expand Rail */}
        {!showSidebar && (
          <div
            style={{
              width: 28,
              background: "var(--bg-1)",
              borderRight: "1px solid var(--border)",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              paddingTop: 10,
              flexShrink: 0,
            }}
          >
            <button
              className="icon-btn"
              style={{ padding: 4 }}
              onClick={() => setShowSidebar(true)}
              title="Expand SSH Hosts Sidebar"
              data-tooltip="Expand Hosts Sidebar"
              data-tooltip-align="left"
            >
              <PanelLeftOpen size={15} color="var(--accent)" />
            </button>
          </div>
        )}

        {/* Left Hosts Sidebar */}
        {showSidebar && (
          <>
            <aside className="sidebar" style={{ width: sidebarWidth }}>
            <div className="pane-header">
              <span>SSH Hosts</span>
              <div style={{ display: "flex", gap: 3 }}>
                <button
                  className="icon-btn"
                  style={{ padding: 4 }}
                  onClick={handleImportSshConfig}
                  title="Import ~/.ssh/config"
                  data-tooltip="Import ~/.ssh/config"
                >
                  <Import size={13} />
                </button>
                <button
                  className="icon-btn"
                  style={{ padding: 4 }}
                  onClick={() => setHostModalInitial({})}
                  title="Add Host"
                  data-tooltip="Add new SSH host"
                >
                  <Plus size={14} />
                </button>
                <button
                  className="icon-btn"
                  style={{ padding: 4 }}
                  onClick={() => setShowSidebar(false)}
                  title="Collapse SSH Hosts Sidebar"
                  data-tooltip="Collapse sidebar"
                >
                  <PanelLeftClose size={14} />
                </button>
              </div>
            </div>

            {/* Sidebar Tabs: Hosts | Groups */}
            <div
              style={{
                display: "flex",
                gap: 4,
                padding: "6px 8px 4px",
                borderBottom: "1px solid var(--border)",
                flexShrink: 0,
              }}
            >
              <button
                onClick={() => setSidebarTab("hosts")}
                style={{
                  flex: 1,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 5,
                  padding: "5px 6px",
                  borderRadius: 6,
                  fontSize: 11.5,
                  fontWeight: 600,
                  background:
                    sidebarTab === "hosts" ? "rgba(56, 189, 248, 0.16)" : "var(--bg-2)",
                  color: sidebarTab === "hosts" ? "var(--accent)" : "var(--text-2)",
                  border:
                    sidebarTab === "hosts"
                      ? "1px solid var(--accent)"
                      : "1px solid var(--border)",
                  cursor: "pointer",
                }}
              >
                <Server size={12} /> Hosts ({hosts.length})
              </button>
              <button
                onClick={() => setSidebarTab("groups")}
                style={{
                  flex: 1,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 5,
                  padding: "5px 6px",
                  borderRadius: 6,
                  fontSize: 11.5,
                  fontWeight: 600,
                  background:
                    sidebarTab === "groups" ? "rgba(56, 189, 248, 0.16)" : "var(--bg-2)",
                  color: sidebarTab === "groups" ? "var(--accent)" : "var(--text-2)",
                  border:
                    sidebarTab === "groups"
                      ? "1px solid var(--accent)"
                      : "1px solid var(--border)",
                  cursor: "pointer",
                }}
              >
                <Link2 size={12} /> Groups ({launchGroups.length})
              </button>
            </div>

            {sidebarTab === "hosts" ? (
              <>
                <div style={{ padding: "6px 8px 4px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      background: "var(--bg-0)",
                      border: "1px solid var(--border)",
                      borderRadius: 6,
                      padding: "3px 7px",
                    }}
                  >
                    <Search size={12} color="var(--text-2)" />
                    <input
                      value={hostSearch}
                      onChange={(e) => setHostSearch(e.target.value)}
                      placeholder="Search hosts..."
                      style={{
                        flex: 1,
                        border: "none",
                        background: "transparent",
                        padding: "2px 0",
                        fontSize: 11.5,
                        color: "var(--text-0)",
                        outline: "none",
                        minWidth: 0,
                      }}
                    />
                    {hostSearch && (
                      <button
                        className="icon-btn"
                        style={{ padding: 1 }}
                        onClick={() => setHostSearch("")}
                        title="Clear search"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="hosts-list">
                  {hosts.length === 0 ? (
                    <div style={{ color: "var(--text-2)", fontSize: 12, padding: 8 }}>
                      No saved hosts yet. Click <strong>+</strong> to add one or import{" "}
                      <code>~/.ssh/config</code>.
                    </div>
                  ) : filteredHosts.length === 0 ? (
                    <div style={{ color: "var(--text-2)", fontSize: 12, padding: 8 }}>
                      No hosts match &ldquo;{hostSearch}&rdquo;.
                    </div>
                  ) : (
                    filteredHosts.map((h) => {
                      const isExpanded = Boolean(expandedHostIds[h.id]);
                      return (
                        <div
                          key={h.id}
                          className="host-card"
                          style={{ padding: isExpanded ? "8px 9px" : "6px 8px" }}
                        >
                          <div className="host-card-top">
                            <button
                              onClick={() => toggleHostExpanded(h.id)}
                              className="host-name"
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                flex: 1,
                                minWidth: 0,
                                textAlign: "left",
                                cursor: "pointer",
                              }}
                              title={`${h.name} (${h.username}@${h.host}:${h.port}) — click to ${isExpanded ? "collapse" : "expand"} details`}
                            >
                              {isExpanded ? (
                                <ChevronDown size={12} style={{ flexShrink: 0, color: "var(--text-2)" }} />
                              ) : (
                                <ChevronRight size={12} style={{ flexShrink: 0, color: "var(--text-2)" }} />
                              )}
                              <Server size={12} style={{ flexShrink: 0 }} />
                              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {h.name}
                              </span>
                            </button>
                            <button
                              className="btn-primary"
                              style={{ padding: "3px 8px", fontSize: 11, flexShrink: 0 }}
                              onClick={() => handleQuickConnectHost(h)}
                              title={`Connect to ${h.name}`}
                            >
                              <Plug size={11} /> Connect
                            </button>
                          </div>

                          {isExpanded && (
                            <>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 6,
                                  marginTop: 4,
                                  paddingTop: 5,
                                  borderTop: "1px solid rgba(255, 255, 255, 0.06)",
                                }}
                              >
                                <div className="host-meta" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {h.username}@{h.host}:{h.port} ({h.auth_type})
                                </div>
                                {h.workspace && (
                                  <span
                                    style={{
                                      fontSize: 9.5,
                                      padding: "1px 5px",
                                      borderRadius: 999,
                                      background: "var(--bg-3)",
                                      color: "var(--accent)",
                                      whiteSpace: "nowrap",
                                      flexShrink: 0,
                                    }}
                                  >
                                    {h.workspace.replace(/^workspace-/, "")}
                                  </span>
                                )}
                              </div>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "flex-end",
                                  gap: 4,
                                  marginTop: 2,
                                }}
                              >
                                <button
                                  className="btn-secondary"
                                  style={{ padding: "2px 7px", fontSize: 11 }}
                                  onClick={() => setHostModalInitial(h)}
                                  title={`Edit ${h.name}`}
                                >
                                  <Pencil size={11} /> Edit
                                </button>
                                <button
                                  className="btn-secondary"
                                  style={{ padding: "2px 7px", fontSize: 11, color: "#f87171" }}
                                  onClick={() => setHostPendingDelete(h)}
                                  title={`Delete ${h.name}`}
                                >
                                  <Trash2 size={11} /> Delete
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            ) : (
              <>
                <div style={{ padding: "6px 8px 4px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      background: "var(--bg-0)",
                      border: "1px solid var(--border)",
                      borderRadius: 6,
                      padding: "3px 7px",
                    }}
                  >
                    <Search size={12} color="var(--text-2)" />
                    <input
                      value={groupSearch}
                      onChange={(e) => setGroupSearch(e.target.value)}
                      placeholder="Search groups..."
                      style={{
                        flex: 1,
                        border: "none",
                        background: "transparent",
                        padding: "2px 0",
                        fontSize: 11.5,
                        color: "var(--text-0)",
                        outline: "none",
                        minWidth: 0,
                      }}
                    />
                    {groupSearch && (
                      <button
                        className="icon-btn"
                        style={{ padding: 1 }}
                        onClick={() => setGroupSearch("")}
                        title="Clear search"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="hosts-list">
                  <button
                    className="btn-secondary"
                    style={{ justifyContent: "center", fontSize: 11.5, padding: "5px 8px", flexShrink: 0 }}
                    onClick={() => {
                      setNewGroupName("");
                      setNewGroupHostIds([]);
                      setShowGroupModal(true);
                    }}
                    disabled={hosts.length < 2}
                    title="Create a Multi-Host Launch Group (connect & auto-link hosts)"
                  >
                    <Plus size={12} /> New Launch Group
                  </button>
                  {launchGroups.length === 0 ? (
                    <div style={{ fontSize: 11.5, color: "var(--text-2)", padding: "8px 4px" }}>
                      Group 2+ hosts to connect &amp; auto-link them into one AI session in a single click.
                    </div>
                  ) : filteredGroups.length === 0 ? (
                    <div style={{ fontSize: 12, color: "var(--text-2)", padding: 8 }}>
                      No groups match &ldquo;{groupSearch}&rdquo;.
                    </div>
                  ) : (
                    filteredGroups.map((g) => {
                      const memberNames = g.hostIds
                        .map((id) => hosts.find((h) => h.id === id)?.name)
                        .filter(Boolean);
                      return (
                        <div key={g.id} className="host-card" style={{ padding: "7px 9px" }}>
                          <div className="host-card-top">
                            <span className="host-name" style={{ fontSize: 12.5 }}>
                              <Link2 size={12} color="var(--accent)" style={{ marginRight: 5, verticalAlign: -1 }} />
                              {g.name}
                            </span>
                            <button
                              className="icon-btn"
                              style={{ padding: 2, color: "#f87171" }}
                              onClick={() =>
                                setLaunchGroups((prev) => prev.filter((x) => x.id !== g.id))
                              }
                              title="Delete launch group"
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>
                          <div className="host-meta">{memberNames.join(" + ") || "(no hosts)"}</div>
                          <button
                            className="btn-primary"
                            style={{ padding: "4px 8px", fontSize: 11, justifyContent: "center", marginTop: 2 }}
                            disabled={launchingGroupId === g.id}
                            onClick={() => handleLaunchGroup(g)}
                          >
                            <Play size={11} />{" "}
                            {launchingGroupId === g.id ? "Launching..." : "Launch & Link"}
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}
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
                  onAskAi={(snippet) => {
                    setAttachedSnippets((prev) => ({
                      ...prev,
                      [s.session_id]: { id: Date.now(), text: snippet },
                    }));
                    setShowAi(true);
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
                      attachedSnippet={attachedSnippets[s.session_id] || null}
                      onClearAttachedSnippet={() =>
                        setAttachedSnippets((prev) => ({ ...prev, [s.session_id]: null }))
                      }
                      autoLinkSessionIds={autoLinkMap[s.session_id]}
                      onSaveLinkedGroup={handleSaveLinkedAsGroup}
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

            <div
              style={{
                borderTop: "1px solid var(--border)",
                paddingTop: 12,
                marginTop: 4,
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <strong style={{ fontSize: 13, display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Archive size={14} color="var(--accent)" />
                Backup &amp; Restore (Config, Hosts, Workspaces &amp; Skills)
              </strong>
              <label className="toggle-label" style={{ fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={includeConfigToml}
                  onChange={(e) => setIncludeConfigToml(e.target.checked)}
                />
                Include <code>config.toml</code> (API keys &amp; provider endpoints)
              </label>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  className="btn-secondary"
                  style={{ flex: 1, justifyContent: "center" }}
                  disabled={backupBusy}
                  onClick={handleExportBackup}
                >
                  <Download size={13} /> Export Backup (.zip)
                </button>
                <button
                  className="btn-secondary"
                  style={{ flex: 1, justifyContent: "center" }}
                  disabled={backupBusy}
                  onClick={handleImportBackup}
                >
                  <Upload size={13} /> Import Backup (.zip)
                </button>
              </div>
              {backupStatus && (
                <div
                  className="proposal-output"
                  style={{
                    fontSize: 11.5,
                    color: backupStatus.startsWith("✓") ? "var(--green)" : "var(--red)",
                    wordBreak: "break-all",
                  }}
                >
                  {backupStatus}
                </div>
              )}
            </div>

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

      {/* New Launch Group Modal */}
      {showGroupModal && (
        <div className="modal-backdrop" onClick={() => setShowGroupModal(false)}>
          <div className="modal-card" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, fontSize: 15 }}>New Multi-Host Launch Group</h3>
              <button className="icon-btn" onClick={() => setShowGroupModal(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="form-field">
              <label>Group Name</label>
              <input
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder="e.g. FW Migration, Core Network"
                autoFocus
              />
            </div>
            <div className="form-field">
              <label>Select Hosts to Connect & Auto-Link</label>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  maxHeight: 220,
                  overflowY: "auto",
                  padding: 8,
                  background: "var(--bg-0)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                }}
              >
                {hosts.map((h) => {
                  const checked = newGroupHostIds.includes(h.id);
                  return (
                    <label
                      key={h.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        fontSize: 12.5,
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setNewGroupHostIds((prev) =>
                            prev.includes(h.id)
                              ? prev.filter((id) => id !== h.id)
                              : [...prev, h.id]
                          )
                        }
                      />
                      <strong>{h.name}</strong>
                      <span style={{ color: "var(--text-2)", fontSize: 11.5 }}>
                        ({h.username}@{h.host})
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button className="btn-secondary" onClick={() => setShowGroupModal(false)}>
                Cancel
              </button>
              <button
                className="btn-primary"
                disabled={!newGroupName.trim() || newGroupHostIds.length === 0}
                onClick={handleSaveLaunchGroup}
              >
                Save Group
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Ctrl+K Command Palette */}
      {showCommandPalette && (
        <div className="modal-backdrop" onClick={() => setShowCommandPalette(false)}>
          <div
            className="modal-card"
            style={{ width: 520, padding: 12, gap: 8 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Search size={15} color="var(--accent)" />
              <input
                value={paletteQuery}
                onChange={(e) => {
                  setPaletteQuery(e.target.value);
                  setPaletteIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setShowCommandPalette(false);
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setPaletteIndex((p) =>
                      paletteActions.length ? (p + 1) % paletteActions.length : 0
                    );
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setPaletteIndex((p) =>
                      paletteActions.length
                        ? (p - 1 + paletteActions.length) % paletteActions.length
                        : 0
                    );
                  } else if (e.key === "Enter" && paletteActions.length > 0) {
                    e.preventDefault();
                    const act = paletteActions[Math.min(paletteIndex, paletteActions.length - 1)];
                    setShowCommandPalette(false);
                    act?.run();
                  }
                }}
                placeholder="Type to launch group, connect host, switch tab, or run action..."
                autoFocus
                style={{ flex: 1, fontSize: 13 }}
              />
            </div>
            <div
              style={{
                maxHeight: 320,
                overflowY: "auto",
                display: "flex",
                flexDirection: "column",
                gap: 3,
              }}
            >
              {paletteActions.length === 0 ? (
                <div style={{ padding: 10, fontSize: 12, color: "var(--text-2)" }}>
                  No matching commands.
                </div>
              ) : (
                paletteActions.map((item, idx) => (
                  <div
                    key={item.id}
                    onMouseEnter={() => setPaletteIndex(idx)}
                    onClick={() => {
                      setShowCommandPalette(false);
                      item.run();
                    }}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "7px 10px",
                      borderRadius: 6,
                      cursor: "pointer",
                      background:
                        idx === paletteIndex ? "rgba(56, 189, 248, 0.16)" : "transparent",
                      border:
                        idx === paletteIndex
                          ? "1px solid rgba(56, 189, 248, 0.4)"
                          : "1px solid transparent",
                    }}
                  >
                    <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-0)" }}>
                        {item.label}
                      </span>
                      {item.hint && (
                        <span style={{ fontSize: 11, color: "var(--text-2)" }}>{item.hint}</span>
                      )}
                    </div>
                    <span
                      style={{
                        fontSize: 10,
                        padding: "2px 6px",
                        borderRadius: 999,
                        background: "var(--bg-3)",
                        color: "var(--text-2)",
                      }}
                    >
                      {item.category}
                    </span>
                  </div>
                ))
              )}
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
