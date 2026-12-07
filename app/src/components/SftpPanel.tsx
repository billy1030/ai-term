import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowUp,
  Download,
  FileText,
  Folder,
  FolderPlus,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import { API_BASE, SftpEntry, apiFetch } from "../api";

interface SftpPanelProps {
  sessionId: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const SftpPanel: React.FC<SftpPanelProps> = ({ sessionId }) => {
  const [cwd, setCwd] = useState(".");
  const [pathInput, setPathInput] = useState(".");
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadStatus, setDownloadStatus] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadDir = async (targetPath: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ path: string; entries: SftpEntry[] }>(
        `/api/sessions/${sessionId}/sftp/list?path=${encodeURIComponent(targetPath)}`
      );
      setCwd(data.path);
      setPathInput(data.path);
      setEntries(data.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDir(".");
  }, [sessionId]);

  const goParent = () => {
    if (cwd === "/") return;
    const parts = cwd.split("/").filter(Boolean);
    parts.pop();
    const parent = parts.length ? `/${parts.join("/")}` : "/";
    loadDir(parent);
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const form = new FormData();
    form.append("remote_dir", cwd);
    form.append("file", file);
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/api/sessions/${sessionId}/sftp/upload`, {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail || "Upload failed");
      }
      await loadDir(cwd);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      e.target.value = "";
    }
  };

  const handleMkdir = async () => {
    const name = window.prompt("New folder name:");
    if (!name || !name.trim()) return;
    const fullPath = cwd === "/" ? `/${name.trim()}` : `${cwd.replace(/\/$/, "")}/${name.trim()}`;
    try {
      await apiFetch(`/api/sessions/${sessionId}/sftp/mkdir`, {
        method: "POST",
        body: JSON.stringify({ path: fullPath, is_dir: true }),
      });
      await loadDir(cwd);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDownload = async (entry: SftpEntry) => {
    setError(null);
    try {
      let destPath: string | null = null;
      const isTauri =
        typeof window !== "undefined" &&
        ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
      if (isTauri) {
        destPath = await invoke<string | null>("pick_save_path", {
          defaultName: entry.name,
        });
        if (!destPath) return; // user cancelled
      }
      const res = await apiFetch<{ saved: boolean; path: string }>(
        `/api/sessions/${sessionId}/sftp/save-local`,
        {
          method: "POST",
          body: JSON.stringify({
            path: entry.path,
            is_dir: false,
            dest_path: destPath,
          }),
        }
      );
      setDownloadStatus(`Saved to ${res.path}`);
      setTimeout(() => setDownloadStatus(null), 5000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (entry: SftpEntry) => {
    if (!window.confirm(`Delete ${entry.is_dir ? "directory" : "file"} "${entry.name}"?`)) return;
    try {
      await apiFetch(`/api/sessions/${sessionId}/sftp/delete`, {
        method: "POST",
        body: JSON.stringify({ path: entry.path, is_dir: entry.is_dir }),
      });
      await loadDir(cwd);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="sftp-drawer">
      <div className="sftp-toolbar">
        <strong style={{ fontSize: 11.5, color: "var(--accent)", whiteSpace: "nowrap" }}>SFTP</strong>
        <button className="icon-btn" onClick={goParent} title="Parent directory">
          <ArrowUp size={14} />
        </button>
        <input
          className="sftp-path"
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") loadDir(pathInput);
          }}
        />
        <button className="icon-btn" onClick={() => loadDir(cwd)} title="Refresh">
          <RefreshCw size={14} />
        </button>
        <button className="icon-btn" onClick={handleMkdir} title="New folder">
          <FolderPlus size={14} />
        </button>
        <button
          className="icon-btn"
          onClick={() => fileInputRef.current?.click()}
          title="Upload file"
        >
          <Upload size={14} /> Upload
        </button>
        <input
          ref={fileInputRef}
          type="file"
          style={{ display: "none" }}
          onChange={handleUpload}
        />
      </div>

      {downloadStatus && (
        <div
          style={{
            padding: "4px 10px",
            fontSize: 11.5,
            background: "rgba(16, 185, 129, 0.14)",
            borderBottom: "1px solid var(--green)",
            color: "var(--green)",
          }}
        >
          ✓ {downloadStatus}
        </div>
      )}
      {error && (
        <div style={{ padding: "6px 10px", color: "#f87171", fontSize: 12 }}>{error}</div>
      )}

      <div className="sftp-table-wrap">
        <table className="sftp-table">
          <thead>
            <tr style={{ color: "var(--text-2)" }}>
              <th>Name</th>
              <th style={{ width: 95 }}>Size</th>
              <th style={{ width: 110 }}>Perms</th>
              <th style={{ width: 90 }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading && entries.length === 0 ? (
              <tr>
                <td colSpan={4} style={{ color: "var(--text-2)" }}>
                  Loading directory...
                </td>
              </tr>
            ) : entries.length === 0 ? (
              <tr>
                <td colSpan={4} style={{ color: "var(--text-2)" }}>
                  Empty directory
                </td>
              </tr>
            ) : (
              entries.map((entry) => (
                <tr key={entry.path}>
                  <td>
                    <button
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        color: entry.is_dir ? "var(--accent)" : "var(--text-0)",
                      }}
                      onClick={() => {
                        if (entry.is_dir) loadDir(entry.path);
                      }}
                    >
                      {entry.is_dir ? <Folder size={14} /> : <FileText size={14} />}
                      {entry.name}
                    </button>
                  </td>
                  <td style={{ fontFamily: "var(--font-mono)", color: "var(--text-2)" }}>
                    {entry.is_dir ? "-" : formatSize(entry.size)}
                  </td>
                  <td style={{ fontFamily: "var(--font-mono)", color: "var(--text-2)" }}>
                    {entry.permissions}
                  </td>
                  <td>
                    <div style={{ display: "flex", gap: 4 }}>
                      {!entry.is_dir && (
                        <button
                          className="icon-btn"
                          onClick={() => handleDownload(entry)}
                          title="Download (Save As...)"
                          data-tooltip="Download (Save As...)"
                        >
                          <Download size={13} />
                        </button>
                      )}
                      <button
                        className="icon-btn"
                        onClick={() => handleDelete(entry)}
                        title="Delete"
                        data-tooltip="Delete"
                        style={{ color: "#f87171" }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
