import React, { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WS_BASE } from "../api";

interface TerminalPaneProps {
  sessionId: string;
  active: boolean;
  onStatusChange?: (connected: boolean) => void;
}

export const TerminalPane: React.FC<TerminalPaneProps> = ({
  sessionId,
  active,
  onStatusChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const termRef = useRef<Terminal | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13.5,
      fontFamily: '"JetBrains Mono", "Cascadia Code", "Consolas", monospace',
      theme: {
        background: "#0a0e14",
        foreground: "#e2e8f0",
        cursor: "#38bdf8",
        selectionBackground: "rgba(56, 189, 248, 0.3)",
        black: "#1e293b",
        red: "#f87171",
        green: "#4ade80",
        yellow: "#fbbf24",
        blue: "#60a5fa",
        magenta: "#c084fc",
        cyan: "#22d3ee",
        white: "#f1f5f9",
      },
      scrollback: 5000,
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(el);
    fit.fit();

    termRef.current = term;
    fitRef.current = fit;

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
      onStatusChange?.(true);
      sendResize();
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "output" && typeof msg.data === "string") {
          term.write(msg.data);
        } else if (msg.type === "closed") {
          term.writeln("\r\n\x1b[31m[SSH session closed]\x1b[0m");
          onStatusChange?.(false);
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = () => {
      onStatusChange?.(false);
    };

    const dataDisposable = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    });

    const observer = new ResizeObserver(() => {
      try {
        fit.fit();
        sendResize();
      } catch {
        // ignore when hidden
      }
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      dataDisposable.dispose();
      ws.close();
      term.dispose();
    };
  }, [sessionId]);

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
      className="terminal-container"
      ref={containerRef}
      style={{ display: active ? "block" : "none" }}
    />
  );
};
