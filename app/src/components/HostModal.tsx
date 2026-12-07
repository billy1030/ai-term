import React, { useState } from "react";
import { X } from "lucide-react";
import { HostProfile } from "../api";

interface HostModalProps {
  initial?: Partial<HostProfile>;
  workspaces: string[];
  onClose: () => void;
  onConnect: (profile: Omit<HostProfile, "id"> & { id?: string; saveProfile: boolean }) => Promise<void>;
}

export const HostModal: React.FC<HostModalProps> = ({ initial, workspaces, onClose, onConnect }) => {
  const [name, setName] = useState(initial?.name || "");
  const [host, setHost] = useState(initial?.host || "");
  const [port, setPort] = useState(initial?.port || 22);
  const [username, setUsername] = useState(initial?.username || "root");
  const [authType, setAuthType] = useState<"password" | "key" | "agent">(
    initial?.auth_type || "password"
  );
  const [password, setPassword] = useState(initial?.password || "");
  const [privateKeyPath, setPrivateKeyPath] = useState(initial?.private_key_path || "~/.ssh/id_ed25519");
  const [workspace, setWorkspace] = useState(initial?.workspace || workspaces[0] || "workspace-linux");
  const [saveProfile, setSaveProfile] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!host.trim()) {
      setError("Host is required");
      return;
    }
    setConnecting(true);
    setError(null);
    try {
      await onConnect({
        id: initial?.id,
        name: name.trim() || `${username}@${host.trim()}`,
        host: host.trim(),
        port: Number(port) || 22,
        username: username.trim() || "root",
        auth_type: authType,
        password: authType === "password" ? password : null,
        private_key_path: authType === "key" ? privateKeyPath.trim() : null,
        group: initial?.group || "Default",
        workspace,
        notes: initial?.notes || "",
        saveProfile,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setConnecting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>SSH Connection</h3>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="form-grid">
          <div className="form-field full">
            <label>Display Name (optional)</label>
            <input
              placeholder="e.g. Prod Web 01"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="form-field">
            <label>Host / IP</label>
            <input
              required
              placeholder="192.168.1.10"
              value={host}
              onChange={(e) => setHost(e.target.value)}
            />
          </div>

          <div className="form-field">
            <label>Port</label>
            <input
              type="number"
              value={port}
              onChange={(e) => setPort(Number(e.target.value))}
            />
          </div>

          <div className="form-field">
            <label>Username</label>
            <input
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>

          <div className="form-field">
            <label>Auth Method</label>
            <select
              value={authType}
              onChange={(e) => setAuthType(e.target.value as "password" | "key" | "agent")}
            >
              <option value="password">Password</option>
              <option value="key">Private Key</option>
              <option value="agent">SSH Agent / Default Keys</option>
            </select>
          </div>

          {authType === "password" && (
            <div className="form-field full">
              <label>Password</label>
              <input
                type="password"
                placeholder="SSH password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
          )}

          {authType === "key" && (
            <div className="form-field full">
              <label>Private Key Path</label>
              <input
                placeholder="~/.ssh/id_ed25519"
                value={privateKeyPath}
                onChange={(e) => setPrivateKeyPath(e.target.value)}
              />
            </div>
          )}

          <div className="form-field full">
            <label>Default AI Workspace</label>
            <select value={workspace} onChange={(e) => setWorkspace(e.target.value)}>
              {(workspaces.length ? workspaces : ["workspace-linux", "workspace-ruckus", "global"]).map(
                (ws) => (
                  <option key={ws} value={ws}>
                    {ws}
                  </option>
                )
              )}
            </select>
          </div>

          <div className="form-field full">
            <label className="toggle-label">
              <input
                type="checkbox"
                checked={saveProfile}
                onChange={(e) => setSaveProfile(e.target.checked)}
              />
              Save to host profiles
            </label>
          </div>

          {error && (
            <div className="form-field full" style={{ color: "#f87171", fontSize: 12 }}>
              {error}
            </div>
          )}

          <div
            className="form-field full"
            style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}
          >
            <button type="button" className="btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={connecting}>
              {connecting ? "Connecting..." : "Connect SSH"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
