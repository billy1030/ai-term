import React, { useEffect, useState } from "react";
import { Layers, Plus, RefreshCw, Save, Trash2, X } from "lucide-react";
import { MCPToolInfo, SkillMetadata, WorkspaceInfo, apiFetch } from "../api";

interface WorkspaceManagerModalProps {
  activeWorkspace: string;
  onSelectWorkspace: (ws: string) => void;
  onWorkspacesChanged: () => void;
  onClose: () => void;
}

type ModalTab = "workspaces" | "prompt" | "skills" | "mcp";

const SKILL_TEMPLATE = `---
name: my-new-skill
description: Describe when AI Assistant should use this skill
triggers:
  - keyword1
  - keyword2
---

# Skill Title

## Steps
1. Run read-only inspection first.
2. Summarize findings in a Markdown table.
`;

export const WorkspaceManagerModal: React.FC<WorkspaceManagerModalProps> = ({
  activeWorkspace,
  onSelectWorkspace,
  onWorkspacesChanged,
  onClose,
}) => {
  const [tab, setTab] = useState<ModalTab>("workspaces");
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([]);
  const [selectedWs, setSelectedWs] = useState<string>(activeWorkspace || "workspace-linux");
  const [newWsName, setNewWsName] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Prompt state
  const [promptScope, setPromptScope] = useState<"workspace" | "global">("workspace");
  const [globalPrompt, setGlobalPrompt] = useState("");
  const [workspacePrompt, setWorkspacePrompt] = useState("");

  // Skills state
  const [skills, setSkills] = useState<SkillMetadata[]>([]);
  const [editingSkillName, setEditingSkillName] = useState("");
  const [editingSkillScope, setEditingSkillScope] = useState<"workspace" | "global">("workspace");
  const [editingSkillContent, setEditingSkillContent] = useState("");
  const [showSkillEditor, setShowSkillEditor] = useState(false);

  // MCP state
  const [mcpScope, setMcpScope] = useState<"workspace" | "global">("workspace");
  const [globalMcpJson, setGlobalMcpJson] = useState('{\n  "mcpServers": {}\n}');
  const [wsMcpJson, setWsMcpJson] = useState('{\n  "mcpServers": {}\n}');
  const [mcpTools, setMcpTools] = useState<MCPToolInfo[]>([]);

  const flash = (msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg((prev) => (prev === msg ? null : prev)), 3000);
  };

  const loadWorkspaces = async () => {
    const res = await apiFetch<{ workspaces: WorkspaceInfo[] }>("/api/workspaces");
    setWorkspaces(res.workspaces);
  };

  const loadWorkspaceDetails = async (ws: string) => {
    const [pRes, sRes, mRes] = await Promise.all([
      apiFetch<{ global_prompt: string; workspace_prompt: string }>(
        `/api/workspaces/${encodeURIComponent(ws)}/prompt`
      ),
      apiFetch<{ skills: SkillMetadata[] }>(`/api/workspaces/${encodeURIComponent(ws)}/skills`),
      apiFetch<{
        global_config: Record<string, unknown>;
        workspace_config: Record<string, unknown>;
        tools: MCPToolInfo[];
      }>(`/api/workspaces/${encodeURIComponent(ws)}/mcp`),
    ]);
    setGlobalPrompt(pRes.global_prompt || "");
    setWorkspacePrompt(pRes.workspace_prompt || "");
    setSkills(sRes.skills || []);
    setGlobalMcpJson(JSON.stringify(mRes.global_config || { mcpServers: {} }, null, 2));
    setWsMcpJson(JSON.stringify(mRes.workspace_config || { mcpServers: {} }, null, 2));
    setMcpTools(mRes.tools || []);
  };

  useEffect(() => {
    loadWorkspaces();
  }, []);

  useEffect(() => {
    loadWorkspaceDetails(selectedWs);
    if (selectedWs === "global") {
      setPromptScope("global");
      setMcpScope("global");
    }
  }, [selectedWs]);

  const handleCreateWorkspace = async () => {
    const clean = newWsName.trim();
    if (!clean) return;
    try {
      const res = await apiFetch<{ workspace: WorkspaceInfo }>("/api/workspaces", {
        method: "POST",
        body: JSON.stringify({ name: clean }),
      });
      setNewWsName("");
      await loadWorkspaces();
      onWorkspacesChanged();
      setSelectedWs(res.workspace.name);
      onSelectWorkspace(res.workspace.name);
      flash(`Created workspace "${res.workspace.name}"`);
    } catch (err) {
      flash(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleDeleteWorkspace = async (name: string) => {
    if (!window.confirm(`Delete workspace "${name}" and its local skills/MCP config?`)) return;
    try {
      await apiFetch(`/api/workspaces/${encodeURIComponent(name)}`, { method: "DELETE" });
      await loadWorkspaces();
      onWorkspacesChanged();
      if (selectedWs === name) {
        setSelectedWs("workspace-linux");
        onSelectWorkspace("workspace-linux");
      }
      flash(`Deleted workspace "${name}"`);
    } catch (err) {
      flash(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSavePrompt = async () => {
    const target = promptScope === "global" ? "global" : selectedWs;
    const content = promptScope === "global" ? globalPrompt : workspacePrompt;
    try {
      await apiFetch(`/api/workspaces/${encodeURIComponent(target)}/prompt`, {
        method: "PUT",
        body: JSON.stringify({ content }),
      });
      await loadWorkspaces();
      flash(`Saved ${promptScope} system prompt (${target})`);
    } catch (err) {
      flash(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveSkill = async () => {
    if (!editingSkillName.trim() || !editingSkillContent.trim()) return;
    try {
      await apiFetch(`/api/workspaces/${encodeURIComponent(selectedWs)}/skills`, {
        method: "POST",
        body: JSON.stringify({
          name: editingSkillName.trim(),
          content: editingSkillContent,
          scope: editingSkillScope,
        }),
      });
      setShowSkillEditor(false);
      await loadWorkspaceDetails(selectedWs);
      await loadWorkspaces();
      flash(`Saved skill "${editingSkillName.trim()}" (${editingSkillScope})`);
    } catch (err) {
      flash(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleToggleSkill = async (skill: SkillMetadata) => {
    await apiFetch(
      `/api/workspaces/${encodeURIComponent(selectedWs)}/skills/${encodeURIComponent(
        skill.name
      )}/toggle`,
      {
        method: "POST",
        body: JSON.stringify({ enabled: skill.disabled }),
      }
    );
    await loadWorkspaceDetails(selectedWs);
  };

  const handleDeleteSkill = async (skill: SkillMetadata) => {
    if (!window.confirm(`Delete ${skill.scope} skill "${skill.name}"?`)) return;
    await apiFetch(
      `/api/workspaces/${encodeURIComponent(selectedWs)}/skills/${encodeURIComponent(
        skill.name
      )}?scope=${skill.scope}`,
      { method: "DELETE" }
    );
    await loadWorkspaceDetails(selectedWs);
    await loadWorkspaces();
    flash(`Deleted skill "${skill.name}"`);
  };

  const handleSaveMcp = async () => {
    const raw = mcpScope === "global" ? globalMcpJson : wsMcpJson;
    try {
      const parsed = JSON.parse(raw);
      const res = await apiFetch<{ tools: MCPToolInfo[] }>(
        `/api/workspaces/${encodeURIComponent(selectedWs)}/mcp`,
        {
          method: "PUT",
          body: JSON.stringify({ scope: mcpScope, config: parsed }),
        }
      );
      setMcpTools(res.tools || []);
      await loadWorkspaces();
      flash(`Saved ${mcpScope} mcp.json (${res.tools?.length || 0} tools discovered)`);
    } catch (err) {
      flash(`Invalid JSON or MCP error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleReloadMcp = async () => {
    const res = await apiFetch<{ tools: MCPToolInfo[] }>(
      `/api/workspaces/${encodeURIComponent(selectedWs)}/mcp/reload`,
      { method: "POST" }
    );
    setMcpTools(res.tools || []);
    flash(`Reloaded MCP servers (${res.tools?.length || 0} tools)`);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: 780, maxHeight: "86vh", overflow: "hidden" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Layers size={16} color="var(--accent)" />
            <h3 style={{ margin: 0, fontSize: 15 }}>
              Workspaces, Prompts, Skills &amp; MCP
            </h3>
            <span
              style={{
                fontSize: 11,
                padding: "2px 8px",
                borderRadius: 999,
                background: "var(--bg-2)",
                border: "1px solid var(--border)",
                color: "var(--accent)",
              }}
            >
              Active: {selectedWs}
            </span>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        {/* Sub-tabs */}
        <div style={{ display: "flex", gap: 6, borderBottom: "1px solid var(--border)", paddingBottom: 8 }}>
          {(
            [
              ["workspaces", "Workspaces"],
              ["prompt", "System Prompt"],
              ["skills", `Skills (${skills.length})`],
              ["mcp", `MCP (${mcpTools.length} tools)`],
            ] as [ModalTab, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              className={tab === id ? "btn-primary" : "btn-secondary"}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {statusMsg && (
          <div
            style={{
              padding: "6px 10px",
              borderRadius: 6,
              background: "rgba(56, 189, 248, 0.12)",
              border: "1px solid var(--accent)",
              fontSize: 12,
            }}
          >
            {statusMsg}
          </div>
        )}

        <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 10 }}>
          {/* TAB 1: WORKSPACES */}
          {tab === "workspaces" && (
            <>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  style={{ flex: 1 }}
                  placeholder="New workspace name (e.g. workspace-cisco, workspace-k8s)"
                  value={newWsName}
                  onChange={(e) => setNewWsName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleCreateWorkspace();
                  }}
                />
                <button className="btn-primary" onClick={handleCreateWorkspace}>
                  <Plus size={13} /> Create Workspace
                </button>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {workspaces.map((w) => (
                  <div
                    key={w.name}
                    className="host-card"
                    style={{
                      borderColor: selectedWs === w.name ? "var(--accent)" : undefined,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>
                        {w.name}{" "}
                        {w.is_global && (
                          <span style={{ fontSize: 10.5, color: "var(--accent)" }}>(Global Base Scope)</span>
                        )}
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--text-2)" }}>
                        Prompt: {w.has_system_prompt ? "configured" : "empty"} • Skills: {w.skill_count} •
                        MCP servers: {w.mcp_server_count}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        className={selectedWs === w.name ? "btn-primary" : "btn-secondary"}
                        onClick={() => {
                          setSelectedWs(w.name);
                          onSelectWorkspace(w.name);
                          flash(`Switched active workspace to "${w.name}"`);
                        }}
                      >
                        {selectedWs === w.name ? "Active" : "Use"}
                      </button>
                      {!w.is_global && (
                        <button
                          className="btn-secondary"
                          style={{ color: "#f87171" }}
                          onClick={() => handleDeleteWorkspace(w.name)}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* TAB 2: SYSTEM PROMPT */}
          {tab === "prompt" && (
            <>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <button
                  className={promptScope === "workspace" ? "btn-primary" : "btn-secondary"}
                  disabled={selectedWs === "global"}
                  onClick={() => setPromptScope("workspace")}
                >
                  Workspace Prompt ({selectedWs})
                </button>
                <button
                  className={promptScope === "global" ? "btn-primary" : "btn-secondary"}
                  onClick={() => setPromptScope("global")}
                >
                  Global Prompt (All Workspaces)
                </button>
                <span style={{ fontSize: 11.5, color: "var(--text-2)", marginLeft: "auto" }}>
                  Global + Workspace prompts are combined automatically.
                </span>
              </div>

              <textarea
                rows={14}
                style={{ fontFamily: "var(--font-mono)", fontSize: 12, width: "100%" }}
                value={promptScope === "global" ? globalPrompt : workspacePrompt}
                onChange={(e) =>
                  promptScope === "global"
                    ? setGlobalPrompt(e.target.value)
                    : setWorkspacePrompt(e.target.value)
                }
              />
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button className="btn-primary" onClick={handleSavePrompt}>
                  <Save size={13} /> Save System Prompt
                </button>
              </div>
            </>
          )}

          {/* TAB 3: SKILLS */}
          {tab === "skills" && (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                  Workspace skills override Global skills with the same name. Invoke via <code>@skill-name</code> or trigger keywords.
                </span>
                <button
                  className="btn-primary"
                  onClick={() => {
                    setEditingSkillName("my-new-skill");
                    setEditingSkillScope(selectedWs === "global" ? "global" : "workspace");
                    setEditingSkillContent(SKILL_TEMPLATE);
                    setShowSkillEditor(true);
                  }}
                >
                  <Plus size={13} /> New Skill
                </button>
              </div>

              {showSkillEditor ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      style={{ flex: 1 }}
                      placeholder="skill-name (kebab-case)"
                      value={editingSkillName}
                      onChange={(e) => setEditingSkillName(e.target.value)}
                    />
                    <select
                      value={editingSkillScope}
                      onChange={(e) => setEditingSkillScope(e.target.value as "workspace" | "global")}
                    >
                      {selectedWs !== "global" && <option value="workspace">Workspace ({selectedWs})</option>}
                      <option value="global">Global (All Workspaces)</option>
                    </select>
                  </div>
                  <textarea
                    rows={12}
                    style={{ fontFamily: "var(--font-mono)", fontSize: 12, width: "100%" }}
                    value={editingSkillContent}
                    onChange={(e) => setEditingSkillContent(e.target.value)}
                  />
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                    <button className="btn-secondary" onClick={() => setShowSkillEditor(false)}>
                      Cancel
                    </button>
                    <button className="btn-primary" onClick={handleSaveSkill}>
                      <Save size={13} /> Save SKILL.md
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {skills.length === 0 ? (
                    <div style={{ color: "var(--text-2)", fontSize: 12, padding: 10 }}>
                      No skills installed yet. Click <strong>New Skill</strong> or use{" "}
                      <strong>Learn Skill</strong> in AI Assistant after a session!
                    </div>
                  ) : (
                    skills.map((s) => (
                      <div
                        key={`${s.scope}:${s.name}`}
                        className="host-card"
                        style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <strong>@{s.name}</strong>
                            <span
                              style={{
                                fontSize: 10,
                                padding: "1px 6px",
                                borderRadius: 999,
                                background: "var(--bg-3)",
                                color: s.scope === "workspace" ? "var(--accent)" : "var(--green)",
                              }}
                            >
                              {s.scope}
                            </span>
                            {s.disabled && (
                              <span style={{ fontSize: 10, color: "var(--text-2)" }}>(disabled)</span>
                            )}
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--text-2)" }}>
                            {s.description || "(no description)"}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button className="btn-secondary" onClick={() => handleToggleSkill(s)}>
                            {s.disabled ? "Enable" : "Disable"}
                          </button>
                          <button
                            className="btn-secondary"
                            onClick={() => {
                              setEditingSkillName(s.name);
                              setEditingSkillScope(s.scope);
                              setEditingSkillContent(s.content || "");
                              setShowSkillEditor(true);
                            }}
                          >
                            Edit
                          </button>
                          <button
                            className="btn-secondary"
                            style={{ color: "#f87171" }}
                            onClick={() => handleDeleteSkill(s)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </>
          )}

          {/* TAB 4: MCP */}
          {tab === "mcp" && (
            <>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <button
                  className={mcpScope === "workspace" ? "btn-primary" : "btn-secondary"}
                  disabled={selectedWs === "global"}
                  onClick={() => setMcpScope("workspace")}
                >
                  Workspace mcp.json ({selectedWs})
                </button>
                <button
                  className={mcpScope === "global" ? "btn-primary" : "btn-secondary"}
                  onClick={() => setMcpScope("global")}
                >
                  Global mcp.json
                </button>
                <button className="btn-secondary" style={{ marginLeft: "auto" }} onClick={handleReloadMcp}>
                  <RefreshCw size={12} /> Reload Tools
                </button>
              </div>

              <textarea
                rows={10}
                style={{ fontFamily: "var(--font-mono)", fontSize: 12, width: "100%" }}
                value={mcpScope === "global" ? globalMcpJson : wsMcpJson}
                onChange={(e) =>
                  mcpScope === "global"
                    ? setGlobalMcpJson(e.target.value)
                    : setWsMcpJson(e.target.value)
                }
              />

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: 11.5, color: "var(--text-2)" }}>
                  Supports both stdio (<code>command</code> + <code>args</code>) and HTTP (<code>url</code>).
                </span>
                <button className="btn-primary" onClick={handleSaveMcp}>
                  <Save size={13} /> Save &amp; Reload MCP
                </button>
              </div>

              {mcpTools.length > 0 && (
                <div className="proposal-output" style={{ maxHeight: 130 }}>
                  {mcpTools.map((t) => (
                    <div key={`${t.server}:${t.name}`}>
                      <strong>
                        {t.server}.{t.name}
                      </strong>{" "}
                      [{t.scope}] — {t.description}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
