import React, { useEffect, useState } from "react";
import {
  Archive,
  Check,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Plus,
  Save,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { ProviderConfigSummary, SettingsInfo, apiFetch } from "../api";

interface SettingsModalProps {
  settings: SettingsInfo | null;
  selectedProvider: string;
  selectedModel: string;
  onSelectProvider: (provider: string) => void;
  onSelectModel: (model: string) => void;
  onSettingsUpdated: (next: SettingsInfo) => void;
  includeConfigToml: boolean;
  onChangeIncludeConfigToml: (v: boolean) => void;
  backupBusy: boolean;
  backupStatus: string | null;
  onExportBackup: () => void;
  onImportBackup: () => void;
  onClose: () => void;
}

interface ProviderPreset {
  label: string;
  name: string;
  baseUrl: string;
  model: string;
  needsKey: boolean;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    label: "OpenAI",
    name: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o",
    needsKey: true,
  },
  {
    label: "Anthropic",
    name: "anthropic",
    baseUrl: "https://api.anthropic.com",
    model: "claude-3-5-sonnet-20241022",
    needsKey: true,
  },
  {
    label: "Gemini",
    name: "gemini",
    baseUrl: "",
    model: "gemini-2.0-flash",
    needsKey: true,
  },
  {
    label: "Ollama (Local)",
    name: "ollama",
    baseUrl: "http://localhost:11434/v1",
    model: "qwen2.5-coder:7b",
    needsKey: false,
  },
  {
    label: "OpenRouter",
    name: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "anthropic/claude-3.5-sonnet",
    needsKey: true,
  },
  {
    label: "Custom OpenAI-Compatible",
    name: "custom",
    baseUrl: "https://api.example.com/v1",
    model: "your-model-name",
    needsKey: true,
  },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  selectedProvider,
  selectedModel,
  onSelectProvider,
  onSelectModel,
  onSettingsUpdated,
  includeConfigToml,
  onChangeIncludeConfigToml,
  backupBusy,
  backupStatus,
  onExportBackup,
  onImportBackup,
  onClose,
}) => {
  const [tab, setTab] = useState<"llm" | "backup">("llm");
  const [addingNew, setAddingNew] = useState(false);

  // Provider form fields
  const [editName, setEditName] = useState(selectedProvider || settings?.default_provider || "ollama");
  const [editBaseUrl, setEditBaseUrl] = useState("");
  const [editApiKey, setEditApiKey] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [clearApiKey, setClearApiKey] = useState(false);
  const [editModel, setEditModel] = useState(selectedModel || "");
  const [setAsDefault, setSetAsDefault] = useState(false);
  const [setAsFallback, setSetAsFallback] = useState(false);

  // General routing fields
  const [fallbackProvider, setFallbackProvider] = useState(settings?.fallback_provider || "");
  const [maxSteps, setMaxSteps] = useState<number>(settings?.max_agent_steps || 30);

  // Status feedback
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const providersList = settings?.providers?.length
    ? settings.providers
    : [selectedProvider || "ollama"].filter(Boolean);

  const currentCfg: ProviderConfigSummary | undefined =
    !addingNew && editName ? settings?.provider_configs?.[editName.toLowerCase()] : undefined;

  // Populate editor when switching selected provider or when settings load
  const loadProviderIntoForm = (pname: string, cfgMap?: Record<string, ProviderConfigSummary>) => {
    const key = pname.toLowerCase();
    const cfg = (cfgMap || settings?.provider_configs)?.[key];
    setEditName(key);
    setEditBaseUrl(cfg?.base_url || "");
    setEditModel(cfg?.model || settings?.provider_models?.[key] || "");
    setEditApiKey("");
    setShowApiKey(false);
    setClearApiKey(false);
    setSetAsDefault(key === (settings?.default_provider || "").toLowerCase());
    setSetAsFallback(key === (settings?.fallback_provider || "").toLowerCase());
  };

  useEffect(() => {
    if (!settings) return;
    setFallbackProvider(settings.fallback_provider || "");
    setMaxSteps(settings.max_agent_steps || 30);
    if (!addingNew) {
      const target = selectedProvider || settings.default_provider || providersList[0] || "ollama";
      loadProviderIntoForm(target, settings.provider_configs);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);

  const handleSelectExistingProvider = (next: string) => {
    setAddingNew(false);
    setStatusMsg(null);
    onSelectProvider(next);
    const nextModel = settings?.provider_models?.[next] ?? "";
    onSelectModel(nextModel);
    loadProviderIntoForm(next);
  };

  const handleStartAddNew = () => {
    setAddingNew(true);
    setStatusMsg(null);
    setEditName("");
    setEditBaseUrl("");
    setEditApiKey("");
    setShowApiKey(false);
    setClearApiKey(false);
    setEditModel("");
    setSetAsDefault(true);
    setSetAsFallback(false);
  };

  const applyPreset = (preset: ProviderPreset) => {
    setEditName(preset.name);
    setEditBaseUrl(preset.baseUrl);
    setEditModel(preset.model);
    setEditApiKey("");
    setClearApiKey(false);
    setStatusMsg(null);
  };

  const handleTestConnection = async () => {
    const targetName = editName.trim().toLowerCase();
    if (!targetName) {
      setStatusMsg({ ok: false, text: "Enter a Provider Name first." });
      return;
    }
    setBusy(true);
    setStatusMsg({ ok: true, text: `Testing ${targetName}...` });
    try {
      const res = await apiFetch<{ ok: boolean; provider: string; model?: string; detail: string }>(
        "/api/settings/test",
        {
          method: "POST",
          body: JSON.stringify({
            provider: targetName,
            model: editModel.trim() || null,
            base_url: editBaseUrl.trim() || null,
            api_key: editApiKey.trim() || null,
          }),
        }
      );
      setStatusMsg({
        ok: res.ok,
        text: res.ok
          ? `Connected to ${res.provider}${res.model ? `/${res.model}` : ""}: ${res.detail}`
          : `Connection failed (${res.provider}): ${res.detail}`,
      });
    } catch (err) {
      setStatusMsg({ ok: false, text: `Error: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveProvider = async () => {
    const targetName = editName.trim().toLowerCase();
    if (!targetName) {
      setStatusMsg({ ok: false, text: "Provider Name is required (e.g. openai, deepseek, ollama)." });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const updated = await apiFetch<SettingsInfo & { saved_path?: string }>("/api/settings/provider", {
        method: "POST",
        body: JSON.stringify({
          name: targetName,
          base_url: editBaseUrl.trim(),
          api_key: editApiKey.trim() || null,
          clear_api_key: clearApiKey,
          model: editModel.trim(),
          set_as_default: setAsDefault,
          set_as_fallback: setAsFallback,
        }),
      });
      onSettingsUpdated(updated);
      onSelectProvider(targetName);
      onSelectModel(updated.provider_models?.[targetName] ?? editModel.trim());
      setAddingNew(false);
      setEditApiKey("");
      setClearApiKey(false);
      loadProviderIntoForm(targetName, updated.provider_configs);
      setStatusMsg({
        ok: true,
        text: `Saved provider "${targetName}" to ${updated.saved_path || updated.config_path}`,
      });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteProvider = async () => {
    const targetName = editName.trim().toLowerCase();
    if (!targetName || addingNew) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const updated = await apiFetch<SettingsInfo & { saved_path?: string }>(
        `/api/settings/provider/${encodeURIComponent(targetName)}`,
        { method: "DELETE" }
      );
      onSettingsUpdated(updated);
      const nextActive = updated.default_provider || updated.providers[0] || "ollama";
      onSelectProvider(nextActive);
      onSelectModel(updated.provider_models?.[nextActive] ?? updated.model ?? "");
      loadProviderIntoForm(nextActive, updated.provider_configs);
      setStatusMsg({
        ok: true,
        text: `Removed "${targetName}" from ${updated.saved_path || updated.config_path}`,
      });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveGeneral = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const updated = await apiFetch<SettingsInfo & { saved_path?: string }>("/api/settings/general", {
        method: "POST",
        body: JSON.stringify({
          default_provider: selectedProvider || undefined,
          model: selectedModel || undefined,
          fallback_provider: fallbackProvider || null,
          clear_fallback: !fallbackProvider,
          max_agent_steps: Math.max(1, Math.min(500, Number(maxSteps) || 30)),
        }),
      });
      onSettingsUpdated(updated);
      setStatusMsg({
        ok: true,
        text: `Saved default routing & agent settings to ${updated.saved_path || updated.config_path}`,
      });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: 620, maxWidth: "94vw", maxHeight: "90vh", overflowY: "auto" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ margin: 0, fontSize: 15, display: "inline-flex", alignItems: "center", gap: 7 }}>
            <KeyRound size={15} color="var(--accent)" />
            AI Provider &amp; App Settings
          </h3>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        {/* Tabs */}
        <div style={{ display: "flex", gap: 6, borderBottom: "1px solid var(--border)", paddingBottom: 8 }}>
          <button
            className={`icon-btn ${tab === "llm" ? "active" : ""}`}
            style={{
              padding: "5px 12px",
              fontSize: 12,
              fontWeight: 600,
              border: tab === "llm" ? "1px solid var(--accent)" : "1px solid var(--border)",
            }}
            onClick={() => setTab("llm")}
          >
            <KeyRound size={13} /> LLM API Settings
          </button>
          <button
            className={`icon-btn ${tab === "backup" ? "active" : ""}`}
            style={{
              padding: "5px 12px",
              fontSize: 12,
              fontWeight: 600,
              border: tab === "backup" ? "1px solid var(--accent)" : "1px solid var(--border)",
            }}
            onClick={() => setTab("backup")}
          >
            <Archive size={13} /> Backup &amp; Restore
          </button>
        </div>

        {tab === "llm" ? (
          <>
            <div style={{ fontSize: 11.5, color: "var(--text-2)", lineHeight: 1.45 }}>
              Config file:{" "}
              <code style={{ color: "var(--text-1)" }}>{settings?.config_path || "defaults"}</code>
            </div>

            {/* Active / Fallback / Max Steps Row */}
            <div
              style={{
                background: "var(--bg-0)",
                border: "1px solid var(--border)",
                borderRadius: 8,
                padding: 10,
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong style={{ fontSize: 12, color: "var(--text-1)" }}>
                  Active Session &amp; Default Routing
                </strong>
                <button
                  className="btn-secondary"
                  style={{ padding: "3px 9px", fontSize: 11.5 }}
                  disabled={busy}
                  onClick={handleSaveGeneral}
                  title="Save Active Provider, Fallback Provider, and Max Agent Steps to config.toml"
                >
                  <Save size={12} /> Save Defaults
                </button>
              </div>
              <div className="form-grid" style={{ gridTemplateColumns: "1fr 1fr 110px" }}>
                <div className="form-field">
                  <label>Active Provider</label>
                  <select
                    value={selectedProvider}
                    onChange={(e) => handleSelectExistingProvider(e.target.value)}
                  >
                    {providersList.map((p) => (
                      <option key={p} value={p}>
                        {p}
                        {p === settings?.default_provider ? " (default)" : ""}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label>Fallback Provider</label>
                  <select
                    value={fallbackProvider}
                    onChange={(e) => setFallbackProvider(e.target.value)}
                  >
                    <option value="">None</option>
                    {providersList.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label>Max Steps</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={maxSteps}
                    onChange={(e) => setMaxSteps(Number(e.target.value) || 30)}
                  />
                </div>
              </div>
            </div>

            {/* Provider API Configuration Card */}
            <div
              style={{
                background: "var(--bg-0)",
                border: "1px solid var(--border)",
                borderRadius: 8,
                padding: 12,
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <strong style={{ fontSize: 12.5, color: "var(--text-0)" }}>
                  {addingNew ? "Add New LLM Provider" : `Configure Provider: ${editName}`}
                </strong>
                <div style={{ display: "flex", gap: 6 }}>
                  {addingNew ? (
                    <button
                      className="btn-secondary"
                      style={{ padding: "3px 9px", fontSize: 11.5 }}
                      onClick={() => {
                        setAddingNew(false);
                        loadProviderIntoForm(selectedProvider || providersList[0] || "ollama");
                      }}
                    >
                      Cancel
                    </button>
                  ) : (
                    <button
                      className="btn-secondary"
                      style={{ padding: "3px 9px", fontSize: 11.5, color: "var(--accent)" }}
                      onClick={handleStartAddNew}
                    >
                      <Plus size={12} /> Add Provider
                    </button>
                  )}
                </div>
              </div>

              {addingNew && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                  {PROVIDER_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="chip"
                      style={{ fontSize: 11 }}
                      onClick={() => applyPreset(preset)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="form-grid">
                <div className="form-field">
                  <label>Provider Name</label>
                  <input
                    value={editName}
                    disabled={!addingNew}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="e.g. openai, anthropic, deepseek, ollama"
                  />
                </div>
                <div className="form-field">
                  <label>Model</label>
                  <input
                    value={editModel}
                    onChange={(e) => {
                      setEditModel(e.target.value);
                      if (!addingNew && editName === selectedProvider) {
                        onSelectModel(e.target.value);
                      }
                    }}
                    placeholder="e.g. gpt-4o, claude-3-5-sonnet-20241022"
                  />
                </div>
              </div>

              <div className="form-field">
                <label>Base URL (leave blank for built-in default)</label>
                <input
                  value={editBaseUrl}
                  onChange={(e) => setEditBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1  or  http://localhost:11434/v1"
                />
              </div>

              <div className="form-field">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <label>API Key</label>
                  {!addingNew && currentCfg && (
                    <span
                      style={{
                        fontSize: 11,
                        color: currentCfg.has_api_key ? "var(--green)" : "var(--text-2)",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      {clearApiKey ? (
                        <span style={{ color: "var(--amber)" }}>Will be cleared on Save</span>
                      ) : currentCfg.has_api_key ? (
                        <>
                          <span>
                            {currentCfg.api_key_source === "env" ? "OS Env:" : "Saved:"}{" "}
                            <code>{currentCfg.api_key_masked}</code>
                          </span>
                          {currentCfg.api_key_source === "config" && (
                            <button
                              type="button"
                              className="icon-btn"
                              style={{ padding: "1px 5px", fontSize: 10.5, color: "#f87171" }}
                              onClick={() => {
                                setClearApiKey(true);
                                setEditApiKey("");
                              }}
                              title="Remove saved API key from config.toml"
                            >
                              Clear
                            </button>
                          )}
                        </>
                      ) : (
                        <span>Not set (optional for local Ollama)</span>
                      )}
                    </span>
                  )}
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    type={showApiKey ? "text" : "password"}
                    style={{ flex: 1 }}
                    value={editApiKey}
                    onChange={(e) => {
                      setEditApiKey(e.target.value);
                      if (e.target.value) setClearApiKey(false);
                    }}
                    placeholder={
                      !addingNew && currentCfg?.has_api_key
                        ? "Leave blank to keep existing API key, or paste a new key..."
                        : "Paste API key (sk-..., etc.)"
                    }
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    className="btn-secondary"
                    style={{ padding: "0 10px" }}
                    onClick={() => setShowApiKey((v) => !v)}
                    title={showApiKey ? "Hide API key" : "Show API key"}
                  >
                    {showApiKey ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "center" }}>
                <label className="toggle-label" style={{ fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={setAsDefault}
                    onChange={(e) => setSetAsDefault(e.target.checked)}
                  />
                  Set as Default Provider
                </label>
                <label className="toggle-label" style={{ fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={setAsFallback}
                    onChange={(e) => setSetAsFallback(e.target.checked)}
                  />
                  Set as Fallback Provider
                </label>
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 2 }}>
                <div>
                  {!addingNew && currentCfg?.in_config_file && (
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ color: "#f87171" }}
                      disabled={busy}
                      onClick={handleDeleteProvider}
                      title="Delete this provider entry from config.toml"
                    >
                      <Trash2 size={13} /> Delete
                    </button>
                  )}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={handleTestConnection}
                    title="Test connection using the fields above (even before saving)"
                  >
                    <Zap size={13} /> Test Connection
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy}
                    onClick={handleSaveProvider}
                  >
                    <Save size={13} /> Save Provider
                  </button>
                </div>
              </div>
            </div>

            {statusMsg && (
              <div
                className="proposal-output"
                style={{
                  fontSize: 12,
                  color: statusMsg.ok ? "var(--green)" : "#f87171",
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  wordBreak: "break-word",
                }}
              >
                {statusMsg.ok ? <Check size={13} /> : <X size={13} />}
                <span>{statusMsg.text}</span>
              </div>
            )}
          </>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontSize: 12, color: "var(--text-2)" }}>
              Export or restore all AI-Term Workspaces, System Prompts, Skills, MCP configs, Saved Hosts,
              Launch Groups, and UI preferences as a single <code>.zip</code> archive.
            </div>
            <label className="toggle-label" style={{ fontSize: 12 }}>
              <input
                type="checkbox"
                checked={includeConfigToml}
                onChange={(e) => onChangeIncludeConfigToml(e.target.checked)}
              />
              Include <code>config.toml</code> (API keys &amp; provider endpoints)
            </label>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                className="btn-secondary"
                style={{ flex: 1, justifyContent: "center" }}
                disabled={backupBusy}
                onClick={onExportBackup}
              >
                <Download size={13} /> Export Backup (.zip)
              </button>
              <button
                className="btn-secondary"
                style={{ flex: 1, justifyContent: "center" }}
                disabled={backupBusy}
                onClick={onImportBackup}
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
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
          <button className="btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
