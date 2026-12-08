import React, { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Copy, RefreshCw, Sparkles } from "lucide-react";
import { WS_BASE, apiFetch } from "../api";
import { ThemeId, getTheme } from "../themes";

interface TerminalPaneProps {
  sessionId: string;
  active: boolean;
  themeId: ThemeId;
  onStatusChange?: (connected: boolean) => void;
  onAskAi?: (selectedText: string) => void;
}

export const TerminalPane: React.FC<TerminalPaneProps> = ({
  sessionId,
  active,
  themeId,
  onStatusChange,
  onAskAi,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const [disconnected, setDisconnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [reconnectError, setReconnectError] = useState<string | null>(null);
  const [selectedText, setSelectedText] = useState("");

  const attachSocket = (term: Terminal) => {
    if (wsRef.current) {
      const old = wsRef.current;
      old.onopen = null;
      old.onmessage = null;
      old.onclose = null;
      try {
        old.close();
      } catch {
        // ignore
      }
    }

    const ws = new WebSocket(`${WS_BASE}/ws/ssh/${sessionId}`);
    wsRef.current = ws;

    const sendResize = () => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: "resize",
            cols: term.cols,
            rows: term.rows,
          })
        );
      }
    };

    ws.onopen = () => {
      if (wsRef.current !== ws) return;
      setDisconnected(false);
      setReconnectError(null);
      onStatusChange?.(true);
      sendResize();
    };

    ws.onmessage = (ev) => {
      if (wsRef.current !== ws) return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "output" && typeof msg.data === "string") {
          term.write(msg.data);
        } else if (msg.type === "closed") {
          term.writeln("\r\n\x1b[31m[SSH session closed]\x1b[0m");
          setDisconnected(true);
          onStatusChange?.(false);
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = () => {
      if (wsRef.current !== ws) return;
      setDisconnected(true);
      onStatusChange?.(false);
    };
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13.5,
      fontFamily: '"JetBrains Mono", "Cascadia Code", "Consolas", monospace',
      theme: getTheme(themeId).xterm,
      scrollback: 5000,
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(el);
    fit.fit();

    termRef.current = term;
    fitRef.current = fit;

    attachSocket(term);

    const dataDisposable = term.onData((data) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: "input", data }));
      }
    });

    const selDisposable = term.onSelectionChange(() => {
      const sel = term.getSelection().trim();
      setSelectedText(sel);
    });

    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type === "keydown" && ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === "a") {
        const sel = term.getSelection().trim();
        if (sel && onAskAi) {
          ev.preventDefault();
          onAskAi(sel);
          term.clearSelection();
          setSelectedText("");
          return false;
        }
      }
      return true;
    });

    const observer = new ResizeObserver(() => {
      try {
        fit.fit();
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: "resize",
              cols: term.cols,
              rows: term.rows,
            })
          );
        }
      } catch {
        // ignore when hidden
      }
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      dataDisposable.dispose();
      selDisposable.dispose();
      wsRef.current?.close();
      term.dispose();
    };
  }, [sessionId]);

  const handleReconnect = async () => {
    if (reconnecting || !termRef.current) return;
    setReconnecting(true);
    setReconnectError(null);
    try {
      await apiFetch(`/api/sessions/${sessionId}/reconnect`, { method: "POST" });
      termRef.current.writeln("\r\n\x1b[32m[Reconnected to SSH — AI session preserved]\x1b[0m");
      attachSocket(termRef.current);
      termRef.current.focus();
    } catch (err) {
      setReconnectError(err instanceof Error ? err.message : String(err));
    } finally {
      setReconnecting(false);
    }
  };

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = getTheme(themeId).xterm;
    }
  }, [themeId]);

  useEffect(() => {
    if (active && fitRef.current && termRef.current) {
      setTimeout(() => {
        try {
          fitRef.current?.fit();
          termRef.current?.focus();
          if (wsRef.current?.readyState === WebSocket.OPEN && termRef.current) {
            wsRef.current.send(
              JSON.stringify({
                type: "resize",
                cols: termRef.current.cols,
                rows: termRef.current.rows,
              })
            );
          }
        } catch {
          // ignore
        }
      }, 40);
    }
  }, [active]);

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        display: active ? "flex" : "none",
        flexDirection: "column",
      }}
    >
      {disconnected && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "6px 12px",
            background: "rgba(239, 68, 68, 0.14)",
            borderBottom: "1px solid rgba(239, 68, 68, 0.4)",
            fontSize: 12,
            gap: 10,
            flexShrink: 0,
          }}
        >
          <span style={{ color: "#fca5a5" }}>
            SSH session closed.
            {reconnectError ? ` (${reconnectError})` : " Reconnect to keep your current AI Assistant conversation."}
          </span>
          <button
            className="btn-primary"
            style={{ padding: "4px 10px", fontSize: 11.5 }}
            disabled={reconnecting}
            onClick={handleReconnect}
          >
            <RefreshCw size={12} /> {reconnecting ? "Reconnecting..." : "Reconnect"}
          </button>
        </div>
      )}
      <div
        className="terminal-container"
        ref={containerRef}
        style={{ position: "relative", flex: 1, minHeight: 0, overflow: "hidden" }}
      />
      {selectedText && (
        <div
          style={{
            position: "absolute",
            right: 16,
            bottom: 14,
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "5px 8px",
            borderRadius: 8,
            background: "var(--bg-1)",
            border: "1px solid var(--accent)",
            boxShadow: "0 6px 20px rgba(0, 0, 0, 0.5)",
            zIndex: 25,
          }}
        >
          {onAskAi && (
            <button
              className="btn-primary"
              style={{ padding: "4px 9px", fontSize: 11.5 }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onAskAi(selectedText);
                termRef.current?.clearSelection();
                setSelectedText("");
              }}
              title="Attach selected terminal text to AI Assistant (Ctrl+Shift+A)"
            >
              <Sparkles size={12} /> Ask AI ({selectedText.split(/\r?\n/).length}L)
            </button>
          )}
          <button
            className="btn-secondary"
            style={{ padding: "4px 8px", fontSize: 11.5 }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              navigator.clipboard?.writeText(selectedText).catch(() => {});
              termRef.current?.clearSelection();
              setSelectedText("");
            }}
            title="Copy selected text"
          >
            <Copy size={12} /> Copy
          </button>
        </div>
      )}
    </div>
  );
};
