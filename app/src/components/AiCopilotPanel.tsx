import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  CheckCircle2,
  Circle,
  Copy,
  CornerDownLeft,
  Download,
  Eye,
  FastForward,
  GraduationCap,
  Layers,
  Link2,
  Loader2,
  Play,
  Send,
  Server,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import {
  ChatTurn,
  CommandProposalItem,
  PlanItem,
  SessionInfo,
  SettingsInfo,
  SkillMetadata,
  TurnLlmStats,
  WS_BASE,
  apiFetch,
} from "../api";
import { LearnSkillModal } from "./LearnSkillModal";

interface AiCopilotPanelProps {
  sessionId: string;
  hostKey: string;
  sessions: SessionInfo[];
  settings: SettingsInfo | null;
  selectedProvider: string;
  selectedModel: string;
  workspace: string;
  workspaces: string[];
  onChangeWorkspace: (ws: string) => void;
  onOpenWorkspaceManager: () => void;
  attachedSnippet?: { id: number; text: string } | null;
  onClearAttachedSnippet?: () => void;
  autoLinkSessionIds?: string[];
  onSaveLinkedGroup?: (linkedIds: string[]) => void;
}

const BUILTIN_SLASH_COMMANDS: { name: string; description: string }[] = [
  {
    name: "compact",
    description: "Summarize and compress conversation history to save context tokens",
  },
  {
    name: "clear",
    description: "Clear AI chat history, plan, and saved context for this host",
  },
  {
    name: "export",
    description: "Export this AI conversation to a Markdown (.md) file",
  },
  {
    name: "import",
    description: "Import a Markdown (.md) conversation or runbook into this AI session",
  },
  {
    name: "screen",
    description: "Inspect the live redacted terminal screen sent to AI",
  },
  {
    name: "learn",
    description: "Extract reusable SKILL.md skills from this troubleshooting session",
  },
  {
    name: "stats",
    description: "Show cumulative LLM token, cache, and turn statistics for this session",
  },
  {
    name: "help",
    description: "List built-in slash commands and keyboard shortcuts",
  },
];

type SlashEntry =
  | { kind: "command"; name: string; description: string }
  | { kind: "skill"; name: string; description: string; skill: SkillMetadata };

const QUICK_PROMPTS = [
  "What is currently on my terminal screen?",
  "Fix the error shown on screen",
  "Audit disk, memory, CPU, and listening ports",
  "Check failed systemd services",
];

function formatAssistantContent(raw: string, hasProposals: boolean): string {
  let text = raw;
  // Strip <plan>...</plan> (already shown in the Execution Plan card at top)
  text = text.replace(/<plan>[\s\S]*?<\/plan>/gi, "");
  // Strip incomplete streaming <plan>... while streaming
  text = text.replace(/<plan>[\s\S]*$/gi, "");
  // Strip <think>...</think>
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  // Strip raw built-in tool call XML tags (status messages already display them cleanly)
  text = text.replace(/<(?:web_search|fetch_url|mcp_call\b[^>]*)>[\s\S]*?<\/(?:web_search|fetch_url|mcp_call)>/gi, "");
  // Strip executable ```bash/sh/shell blocks (including optional host=...) when rendered as interactive Proposal Cards
  if (hasProposals) {
    text = text.replace(/```(?:bash|sh|zsh|shell)[^\n]*\r?\n[\s\S]*?\r?\n```/gi, "");
  }
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

function estimateCommandRows(cmd: string): number {
  const lines = cmd.split("\n");
  let total = 0;
  for (const line of lines) {
    total += Math.max(1, Math.ceil(line.length / 46));
  }
  return Math.min(8, Math.max(2, total));
}

export const AiCopilotPanel: React.FC<AiCopilotPanelProps> = ({
  sessionId,
  hostKey,
  sessions,
  settings,
  selectedProvider,
  selectedModel,
  workspace,
  workspaces,
  onChangeWorkspace,
  onOpenWorkspaceManager,
  attachedSnippet,
  onClearAttachedSnippet,
  autoLinkSessionIds,
  onSaveLinkedGroup,
}) => {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [plan, setPlan] = useState<PlanItem[]>([]);
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const [includeScreen, setIncludeScreen] = useState(true);
  const [runMode, setRunMode] = useState<"ask" | "safe" | "mutating" | "full">(() => {
    const saved = localStorage.getItem("aiterm_run_mode");
    if (saved === "ask" || saved === "safe" || saved === "mutating" || saved === "full") {
      return saved;
    }
    return settings?.auto_approve_safe ? "safe" : "ask";
  });

  const handleChangeRunMode = (mode: "ask" | "safe" | "mutating" | "full") => {
    setRunMode(mode);
    try {
      localStorage.setItem("aiterm_run_mode", mode);
    } catch {
      // ignore
    }
  };
  const [editedCommands, setEditedCommands] = useState<Record<string, string>>({});
  const [proposalTargets, setProposalTargets] = useState<Record<string, string>>({});
  const [linkedSessionIds, setLinkedSessionIds] = useState<string[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const otherSessions = sessions.filter((s) => s.session_id !== sessionId);
  const activeLinkedSessions = sessions.filter(
    (s) => s.session_id === sessionId || linkedSessionIds.includes(s.session_id)
  );

  useEffect(() => {
    const validIds = new Set(sessions.map((s) => s.session_id));
    setLinkedSessionIds((prev) => prev.filter((id) => id !== sessionId && validIds.has(id)));
  }, [sessions, sessionId]);

  useEffect(() => {
    if (!autoLinkSessionIds || autoLinkSessionIds.length === 0) return;
    setLinkedSessionIds((prev) => {
      const next = new Set(prev);
      for (const id of autoLinkSessionIds) {
        if (id !== sessionId) next.add(id);
      }
      return Array.from(next);
    });
  }, [autoLinkSessionIds, sessionId]);

  useEffect(() => {
    if (attachedSnippet?.text) {
      setTimeout(() => chatInputRef.current?.focus(), 40);
    }
  }, [attachedSnippet?.id]);

  const toggleLinkedSession = (id: string) => {
    setLinkedSessionIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };
  const [screenPreview, setScreenPreview] = useState<string | null>(null);
  const [showLearnModal, setShowLearnModal] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [availableSkills, setAvailableSkills] = useState<SkillMetadata[]>([]);
  const [showSlashMenu, setShowSlashMenu] = useState(false);
  const [slashFilter, setSlashFilter] = useState("");
  const [slashSelectedIndex, setSlashSelectedIndex] = useState(0);
  const [selectedSkillBadge, setSelectedSkillBadge] = useState<SkillMetadata | null>(null);
  const slashMenuRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);

  const loadWorkspaceSkills = async (ws: string) => {
    try {
      const res = await apiFetch<{ skills: SkillMetadata[] }>(
        `/api/workspaces/${encodeURIComponent(ws)}/skills`
      );
      const enabled = (res.skills || []).filter((s) => !s.disabled);
      // Show workspace-specific skills first, then global skills
      enabled.sort((a, b) => {
        if (a.scope !== b.scope) return a.scope === "workspace" ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      setAvailableSkills(enabled);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadWorkspaceSkills(workspace);
    setSelectedSkillBadge(null);
  }, [workspace]);

  useEffect(() => {
    if (!showSlashMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (slashMenuRef.current && !slashMenuRef.current.contains(e.target as Node)) {
        setShowSlashMenu(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showSlashMenu]);

  useEffect(() => {
    if (!showSlashMenu || !slashMenuRef.current) return;
    const activeEl = slashMenuRef.current.querySelector(
      `[data-slash-idx="${slashSelectedIndex}"]`
    ) as HTMLElement | null;
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [showSlashMenu, slashSelectedIndex, slashFilter]);

  const slashEntries: SlashEntry[] = React.useMemo(() => {
    const q = slashFilter.trim().toLowerCase();
    const cmds: SlashEntry[] = BUILTIN_SLASH_COMMANDS.filter(
      (c) => !q || c.name.includes(q) || c.description.toLowerCase().includes(q)
    ).map((c) => ({ kind: "command", name: c.name, description: c.description }));

    const skills: SlashEntry[] = availableSkills
      .filter((s) => {
        if (!q) return true;
        return (
          s.name.toLowerCase().includes(q) ||
          (s.description || "").toLowerCase().includes(q) ||
          (s.triggers || []).some((t) => t.toLowerCase().includes(q))
        );
      })
      .map((s) => ({
        kind: "skill",
        name: s.name,
        description: s.description || "",
        skill: s,
      }));

    return [...cmds, ...skills];
  }, [availableSkills, slashFilter]);

  const executeBuiltinCommand = (cmdName: string): boolean => {
    const cmd = cmdName.toLowerCase();
    setShowSlashMenu(false);
    setSlashFilter("");
    setSlashSelectedIndex(0);
    setInput("");
    setSelectedSkillBadge(null);

    if (cmd === "compact") {
      if (running || wsRef.current?.readyState !== WebSocket.OPEN) return true;
      setRunning(true);
      wsRef.current.send(
        JSON.stringify({
          type: "compact",
          provider: selectedProvider || null,
          model: selectedModel || null,
        })
      );
      return true;
    }
    if (cmd === "clear") {
      wsRef.current?.send(JSON.stringify({ type: "clear" }));
      return true;
    }
    if (cmd === "export") {
      if (turns.length > 0) {
        exportMarkdown();
      } else {
        setTurns((prev) => [
          ...prev,
          { id: `sys-${Date.now()}`, role: "system", content: "Nothing to export yet." },
        ]);
      }
      return true;
    }
    if (cmd === "import") {
      importMarkdown();
      return true;
    }
    if (cmd === "screen") {
      previewScreen();
      return true;
    }
    if (cmd === "learn") {
      setShowLearnModal(true);
      return true;
    }
    if (cmd === "stats") {
      const lastWithStats = [...turns].reverse().find((t) => t.stats)?.stats;
      const summary = lastWithStats
        ? `Session Stats — Turns: ${lastWithStats.session_turns ?? 1} · Total: ${(
            lastWithStats.session_total_tokens ?? lastWithStats.total_tokens
          ).toLocaleString()} tok · Cached: ${(
            lastWithStats.session_cache_read_tokens ?? lastWithStats.cache_read_tokens
          ).toLocaleString()} tok · Last model: ${lastWithStats.provider}/${lastWithStats.model}`
        : "No LLM statistics recorded in this session yet.";
      setTurns((prev) => [
        ...prev,
        { id: `sys-${Date.now()}`, role: "system", content: summary },
      ]);
      return true;
    }
    if (cmd === "help") {
      const helpLines = [
        "**Built-in Slash Commands:**",
        ...BUILTIN_SLASH_COMMANDS.map((c) => `- \`/${c.name}\` — ${c.description}`),
        "",
        "**Shortcuts:** `Ctrl+K` Command Palette · `Alt+Shift+A` Attach highlighted terminal text · `Esc` Stop running AI",
      ].join("\n");
      setTurns((prev) => [
        ...prev,
        { id: `help-${Date.now()}`, role: "assistant", content: helpLines },
      ]);
      return true;
    }
    return false;
  };

  const handleSelectSlashEntry = (entry: SlashEntry) => {
    if (entry.kind === "command") {
      executeBuiltinCommand(entry.name);
      setTimeout(() => chatInputRef.current?.focus(), 30);
      return;
    }
    setSelectedSkillBadge(entry.skill);
    setShowSlashMenu(false);
    setSlashFilter("");
    setSlashSelectedIndex(0);
    setInput((prev) => prev.replace(/^\/\S*\s*/, ""));
    setTimeout(() => chatInputRef.current?.focus(), 30);
  };

  const copyCommand = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        return;
      }
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
  };

  const formatTurnForCopy = (turn: ChatTurn): string => {
    const parts: string[] = [];
    const body =
      turn.role === "assistant"
        ? formatAssistantContent(turn.content, Boolean(turn.proposals?.length))
        : turn.content;
    if (body) parts.push(body);
    if (turn.proposals?.length) {
      for (const p of turn.proposals) {
        const cmd = editedCommands[p.proposal_id] ?? p.command;
        parts.push("```bash\n" + cmd + "\n```");
        if (p.output !== undefined) {
          parts.push("```text\n" + (p.output || "(no output)") + "\n```");
        }
      }
    }
    return parts.join("\n\n").trim();
  };
  const [telemetry, setTelemetry] = useState<string>("");

  const wsRef = useRef<WebSocket | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);

  const chatStorageKey = `aiterm_chat_${hostKey}`;

  useEffect(() => {
    // Restore saved chat transcript & plan for this host until user clicks Clear
    try {
      const savedRaw = localStorage.getItem(chatStorageKey);
      if (savedRaw) {
        const parsed = JSON.parse(savedRaw) as {
          turns?: ChatTurn[];
          plan?: PlanItem[];
          telemetry?: string;
        };
        const restoredTurns = (parsed.turns || []).map((t) => ({
          ...t,
          proposals: t.proposals?.map((p) =>
            p.status === "running" || p.status === "pending"
              ? { ...p, status: "cancelled" as const }
              : p
          ),
        }));
        setTurns(restoredTurns);
        setPlan(parsed.plan || []);
        setTelemetry(parsed.telemetry || "");
      } else {
        setTurns([]);
        setPlan([]);
        setTelemetry("");
      }
    } catch {
      setTurns([]);
      setPlan([]);
      setTelemetry("");
    }
    setRunning(false);

    const ws = new WebSocket(`${WS_BASE}/ws/ai/${sessionId}`);
    wsRef.current = ws;

    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      switch (msg.type) {
        case "assistant_start":
          setTurns((prev) => [
            ...prev,
            {
              id: `ast-${Date.now()}-${Math.random()}`,
              role: "assistant",
              content: "",
              proposals: [],
            },
          ]);
          break;
        case "token":
          setTurns((prev) => {
            if (prev.length === 0) return prev;
            const updated = [...prev];
            const last = { ...updated[updated.length - 1] };
            last.content += msg.text || "";
            updated[updated.length - 1] = last;
            return updated;
          });
          break;
        case "plan":
          setPlan(msg.items || []);
          break;
        case "proposal": {
          const prop: CommandProposalItem = {
            proposal_id: msg.proposal_id,
            command: msg.command,
            purpose: msg.purpose,
            risk_tier: msg.risk_tier,
            requires_sudo: msg.requires_sudo,
            auto_approved: msg.auto_approved,
            status: msg.auto_approved ? "running" : "pending",
            target_session_id: msg.target_session_id,
            target_host: msg.target_host,
          };
          setEditedCommands((prev) => ({ ...prev, [prop.proposal_id]: prop.command }));
          if (prop.target_session_id) {
            setProposalTargets((prev) => ({ ...prev, [prop.proposal_id]: prop.target_session_id! }));
          }
          setTurns((prev) => {
            if (prev.length === 0) return prev;
            const updated = [...prev];
            const last = { ...updated[updated.length - 1] };
            last.proposals = [...(last.proposals || []), prop];
            updated[updated.length - 1] = last;
            return updated;
          });
          break;
        }
        case "command_running":
          updateProposal(msg.proposal_id, {
            status: "running",
            command: msg.command,
            target_session_id: msg.target_session_id,
            target_host: msg.target_host,
          });
          break;
        case "command_result":
          updateProposal(msg.proposal_id, {
            status: "done",
            exit_code: msg.exit_code,
            output: msg.output,
            target_session_id: msg.target_session_id,
            target_host: msg.target_host,
          });
          break;
        case "proposal_resolved":
          updateProposal(msg.proposal_id, {
            status: msg.action === "inserted" ? "inserted" : "cancelled",
          });
          break;
        case "status":
          setTurns((prev) => [
            ...prev,
            { id: `sys-${Date.now()}`, role: "system", content: msg.message },
          ]);
          break;
        case "error":
          setRunning(false);
          setTurns((prev) => [
            ...prev,
            { id: `err-${Date.now()}`, role: "system", content: `Error: ${msg.message}` },
          ]);
          break;
        case "stopped":
          setRunning(false);
          setTurns((prev) => {
            const cleaned = prev.map((turn) =>
              turn.proposals
                ? {
                    ...turn,
                    proposals: turn.proposals.map((p) =>
                      p.status === "pending" || p.status === "running"
                        ? { ...p, status: "cancelled" as const }
                        : p
                    ),
                  }
                : turn
            );
            const last = cleaned[cleaned.length - 1];
            if (last?.role === "system" && last.content === (msg.message || "Stopped by user.")) {
              return cleaned;
            }
            return [
              ...cleaned,
              {
                id: `stop-${Date.now()}`,
                role: "system",
                content: msg.message || "Stopped by user.",
              },
            ];
          });
          break;
        case "turn_done": {
          setRunning(false);
          const u = msg.usage || {};
          const su = msg.session_usage || {};
          const turnStats: TurnLlmStats = {
            provider: msg.provider || "",
            model: msg.model || "",
            steps: Number(msg.steps || 1),
            elapsed_seconds: Number(msg.elapsed_seconds || 0),
            input_tokens: Number(u.input_tokens || 0),
            output_tokens: Number(u.output_tokens || 0),
            total_tokens: Number(u.total_tokens || 0),
            cache_read_tokens: Number(u.cache_read_tokens || 0),
            cache_write_tokens: Number(u.cache_write_tokens || 0),
            reasoning_tokens: Number(u.reasoning_tokens || 0),
            cache_hit_pct: Number(u.cache_hit_pct || 0),
            ttft_ms: Number(u.ttft_ms || 0),
            tok_per_sec: Number(u.tok_per_sec || 0),
            estimated: Boolean(u.estimated),
            session_total_tokens: Number(su.total_tokens || 0),
            session_cache_read_tokens: Number(su.cache_read_tokens || 0),
            session_turns: Number(su.turns || 0),
          };
          const prefix = turnStats.estimated ? "~" : "";
          const cacheSummary =
            turnStats.cache_read_tokens > 0
              ? ` • cache ${turnStats.cache_hit_pct}%`
              : "";
          setTelemetry(
            `${turnStats.provider}/${turnStats.model} • ${prefix}${turnStats.total_tokens.toLocaleString()} tok${cacheSummary} • ${turnStats.elapsed_seconds}s`
          );
          setTurns((prev) => {
            if (prev.length === 0) return prev;
            const updated = [...prev];
            for (let i = updated.length - 1; i >= 0; i--) {
              if (updated[i].role === "assistant") {
                updated[i] = { ...updated[i], stats: turnStats };
                break;
              }
            }
            return updated;
          });
          break;
        }
        case "compacted": {
          setRunning(false);
          const notice = `Compacted ${msg.before_messages} messages → ${msg.after_messages} (~${Number(
            msg.before_est_tokens || 0
          ).toLocaleString()} → ~${Number(msg.after_est_tokens || 0).toLocaleString()} tokens)`;
          setTurns([
            { id: `cmp-sys-${Date.now()}`, role: "system", content: notice },
            {
              id: `cmp-ast-${Date.now() + 1}`,
              role: "assistant",
              content: `**Compacted Session Summary**\n\n${msg.summary || ""}`,
            },
          ]);
          break;
        }
        case "imported": {
          setRunning(false);
          const importedList = Array.isArray(msg.turns) ? msg.turns : [];
          const nextTurns: ChatTurn[] = [
            {
              id: `imp-sys-${Date.now()}`,
              role: "system",
              content: `Imported ${importedList.length} message(s) from ${msg.filename || "Markdown"}`,
            },
            ...importedList.map(
              (t: { role?: string; content?: string }, i: number): ChatTurn => ({
                id: `imp-${Date.now()}-${i}`,
                role: t.role === "user" ? "user" : "assistant",
                content: String(t.content || ""),
              })
            ),
          ];
          setTurns(nextTurns);
          setPlan([]);
          break;
        }
        case "cleared":
          setTurns([]);
          setPlan([]);
          setTelemetry("");
          try {
            localStorage.removeItem(chatStorageKey);
          } catch {
            // ignore storage errors
          }
          break;
      }
    };

    return () => {
      ws.close();
    };
  }, [sessionId]);

  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [turns, plan]);

  useEffect(() => {
    if (turns.length === 0 && plan.length === 0) return;
    try {
      const payload = {
        turns: turns.slice(-60),
        plan,
        telemetry,
      };
      localStorage.setItem(chatStorageKey, JSON.stringify(payload));
    } catch {
      // ignore quota errors
    }
  }, [turns, plan, telemetry, chatStorageKey]);

  const updateProposal = (proposalId: string, patch: Partial<CommandProposalItem>) => {
    setTurns((prev) =>
      prev.map((turn) => {
        if (!turn.proposals?.some((p) => p.proposal_id === proposalId)) return turn;
        return {
          ...turn,
          proposals: turn.proposals.map((p) =>
            p.proposal_id === proposalId ? { ...p, ...patch } : p
          ),
        };
      })
    );
  };

  const sendMessage = (text?: string) => {
    const raw = (text ?? input).trim();
    const badge = text === undefined ? selectedSkillBadge : null;
    const snippet = text === undefined ? attachedSnippet?.text?.trim() : "";

    // Check if user typed a built-in slash command directly (e.g. "/compact")
    if (text === undefined && !badge && !snippet && raw.startsWith("/")) {
      const cmdToken = raw.slice(1).split(/\s+/)[0].toLowerCase();
      if (BUILTIN_SLASH_COMMANDS.some((c) => c.name === cmdToken)) {
        executeBuiltinCommand(cmdToken);
        return;
      }
    }

    const baseText = badge
      ? raw
        ? `/${badge.name} ${raw}`
        : `/${badge.name}`
      : raw;
    const content = snippet
      ? `Regarding this terminal snippet:\n\`\`\`text\n${snippet.slice(0, 6000)}\n\`\`\`\n${baseText || "Explain or diagnose this output."}`
      : baseText;
    if (!content || running || wsRef.current?.readyState !== WebSocket.OPEN) return;
    setTurns((prev) => [
      ...prev,
      { id: `usr-${Date.now()}`, role: "user", content },
    ]);
    if (text === undefined) {
      setInput("");
      setSelectedSkillBadge(null);
      setShowSlashMenu(false);
      if (snippet) onClearAttachedSnippet?.();
    }
    setRunning(true);
    wsRef.current.send(
      JSON.stringify({
        type: "chat",
        message: content,
        include_screen: includeScreen,
        auto_approve_safe: runMode !== "ask",
        auto_approve_mode: runMode,
        provider: selectedProvider || null,
        model: selectedModel || null,
        workspace,
        linked_session_ids: linkedSessionIds,
      })
    );
  };

  const sendApproval = (
    proposalId: string,
    action: "run" | "run_all" | "insert" | "cancel"
  ) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: "approve",
        proposal_id: proposalId,
        action,
        command: editedCommands[proposalId],
        target_session_id: proposalTargets[proposalId] || null,
      })
    );
  };

  const previewScreen = async () => {
    try {
      const data = await apiFetch<{ screen: string }>(
        `/api/sessions/${sessionId}/screen`
      );
      setScreenPreview(data.screen || "(Screen is currently empty)");
    } catch (err) {
      setScreenPreview(`Failed to capture screen: ${err}`);
    }
  };

  const findPendingProposalId = (): string | null => {
    for (let i = turns.length - 1; i >= 0; i--) {
      const props = turns[i].proposals;
      if (!props) continue;
      for (let j = props.length - 1; j >= 0; j--) {
        if (props[j].status === "pending") {
          return props[j].proposal_id;
        }
      }
    }
    return null;
  };

  const pendingProposalId = findPendingProposalId();

  const handleGoAhead = () => {
    if (pendingProposalId) {
      sendApproval(pendingProposalId, "run");
      return;
    }
    if (!running) {
      sendMessage("Go ahead");
    }
  };

  const importFileInputRef = useRef<HTMLInputElement | null>(null);

  const sendImportedMarkdown = (filename: string, content: string) => {
    if (!content.trim() || wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: "import_markdown",
        filename,
        content,
      })
    );
  };

  const importMarkdown = async () => {
    if (running) return;
    try {
      const isTauri =
        typeof window !== "undefined" &&
        ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
      if (isTauri) {
        const picked = await invoke<[string, string] | null>("pick_open_markdown_file");
        if (picked && picked[1]) {
          sendImportedMarkdown(picked[0], picked[1]);
        }
        return;
      }
      importFileInputRef.current?.click();
    } catch (err) {
      setExportStatus(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
      setTimeout(() => setExportStatus(null), 5000);
    }
  };

  const exportMarkdown = async () => {
    const lines: string[] = [];
    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
    lines.push(`# AI Assistant Conversation`);
    lines.push(``);
    lines.push(`- **Exported:** ${now.toLocaleString()}`);
    lines.push(`- **Session ID:** \`${sessionId}\``);
    if (telemetry) lines.push(`- **Last Turn:** ${telemetry}`);
    lines.push(``);

    if (plan.length > 0) {
      lines.push(`## Execution Plan`);
      lines.push(``);
      const iconMap: Record<PlanItem["status"], string> = {
        done: "[x]",
        in_progress: "[~]",
        pending: "[ ]",
        failed: "[!]",
      };
      for (const item of plan) {
        lines.push(`- ${iconMap[item.status]} ${item.text}`);
      }
      lines.push(``);
    }

    lines.push(`## Transcript`);
    lines.push(``);
    turns.forEach((turn, idx) => {
      if (turn.role === "system") {
        lines.push(`> **Notice:** ${turn.content}`);
        lines.push(``);
        return;
      }
      const roleLabel = turn.role === "user" ? "You" : "AI Assistant";
      lines.push(`### #${idx + 1} — ${roleLabel}`);
      lines.push(``);
      const body =
        turn.role === "assistant"
          ? formatAssistantContent(turn.content, Boolean(turn.proposals?.length))
          : turn.content;
      if (body) {
        lines.push(body);
        lines.push(``);
      }
      if (turn.proposals?.length) {
        for (const p of turn.proposals) {
          const cmd = editedCommands[p.proposal_id] ?? p.command;
          lines.push(`**Command** (\`${p.risk_tier.toUpperCase()}\`, status: \`${p.status}\`):`);
          lines.push("```bash");
          lines.push(cmd);
          lines.push("```");
          if (p.output !== undefined) {
            lines.push(`**Output** (exit code: \`${p.exit_code ?? "?"}\`):`);
            lines.push("```text");
            lines.push(p.output || "(no output)");
            lines.push("```");
          }
          lines.push(``);
        }
      }
      if (turn.stats) {
        const s = turn.stats;
        const pfx = s.estimated ? "~" : "";
        const cachePart =
          s.cache_read_tokens > 0
            ? ` | Cache Hit: ${s.cache_read_tokens.toLocaleString()} (${s.cache_hit_pct}%)`
            : "";
        const thinkPart = s.reasoning_tokens > 0 ? ` | Think: ${s.reasoning_tokens.toLocaleString()}` : "";
        lines.push(
          `> *LLM Stats:* \`${s.provider}/${s.model}\` | In: ${pfx}${s.input_tokens.toLocaleString()} | Out: ${pfx}${s.output_tokens.toLocaleString()} | Total: ${pfx}${s.total_tokens.toLocaleString()}${cachePart}${thinkPart} | ${s.steps} step(s) | ${s.elapsed_seconds}s${s.tok_per_sec ? ` (${s.tok_per_sec} tok/s)` : ""}`
        );
        lines.push(``);
      }
    });

    const filename = `ai-assistant-${stamp}.md`;
    const markdown = lines.join("\n");
    try {
      const isTauri =
        typeof window !== "undefined" &&
        ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
      if (isTauri) {
        const savedPath = await invoke<string | null>("save_markdown_file", {
          defaultName: filename,
          content: markdown,
        });
        if (savedPath) {
          setExportStatus(`Saved to ${savedPath}`);
          setTimeout(() => setExportStatus(null), 5000);
        }
        return;
      }

      const res = await apiFetch<{ saved: boolean; path: string; filename: string }>(
        "/api/export/markdown",
        {
          method: "POST",
          body: JSON.stringify({ filename, content: markdown }),
        }
      );
      setExportStatus(`Saved to ${res.path}`);
      setTimeout(() => setExportStatus(null), 5000);
    } catch {
      // Fallback for plain browser mode
      const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setExportStatus(`Downloaded ${filename}`);
      setTimeout(() => setExportStatus(null), 4000);
    }
  };

  return (
    <div className="ai-pane">
      <div className="pane-header">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Sparkles size={14} color="var(--accent)" />
          AI Assistant
        </span>
        <div style={{ display: "flex", gap: 4 }}>
          <button
            className="icon-btn"
            onClick={() => setShowLearnModal(true)}
            title="Learn Skill from this conversation"
            data-tooltip="Learn Skill from chat"
          >
            <GraduationCap size={14} color="var(--accent)" />
          </button>
          <button
            className="icon-btn"
            onClick={previewScreen}
            title="Inspect live screen sent to AI"
            data-tooltip="Inspect live screen sent to AI"
          >
            <Eye size={13} />
          </button>
          <input
            ref={importFileInputRef}
            type="file"
            accept=".md,.markdown,.txt"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              file.text().then((txt) => sendImportedMarkdown(file.name, txt));
              e.target.value = "";
            }}
          />
          <button
            className="icon-btn"
            onClick={importMarkdown}
            disabled={running}
            title="Import conversation from Markdown (.md)"
            data-tooltip="Import chat from Markdown (.md)"
          >
            <Upload size={13} />
          </button>
          <button
            className="icon-btn"
            onClick={exportMarkdown}
            disabled={turns.length === 0}
            title="Export conversation to Markdown (.md)"
            data-tooltip="Export chat to Markdown (.md)"
          >
            <Download size={13} />
          </button>
          <button
            className="icon-btn"
            onClick={() => wsRef.current?.send(JSON.stringify({ type: "clear" }))}
            title="Clear chat history"
            data-tooltip="Clear chat history"
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      {exportStatus && (
        <div
          style={{
            padding: "5px 10px",
            fontSize: 11.5,
            background: "rgba(16, 185, 129, 0.14)",
            borderBottom: "1px solid var(--green)",
            color: "var(--green)",
            wordBreak: "break-all",
          }}
        >
          ✓ {exportStatus}
        </div>
      )}

      <div className="ai-controls">
        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <button
            className="icon-btn"
            style={{ padding: "2px 4px" }}
            onClick={onOpenWorkspaceManager}
            title="Manage Workspaces, System Prompts, Skills & MCP"
            data-tooltip="Manage Workspaces, Prompts & Skills"
            data-tooltip-align="left"
          >
            <Layers size={13} color="var(--accent)" />
          </button>
          <select
            value={workspace}
            onChange={(e) => onChangeWorkspace(e.target.value)}
            title="Active Workspace (Prompt + Skills + MCP)"
            style={{
              padding: "2px 6px",
              fontSize: 11.5,
              background: "var(--bg-1)",
              color: "var(--accent)",
              border: "1px solid var(--border)",
              borderRadius: 5,
            }}
          >
            {(workspaces.length ? workspaces : ["workspace-linux", "workspace-ruckus", "global"]).map(
              (ws) => (
                <option key={ws} value={ws}>
                  {ws}
                </option>
              )
            )}
          </select>
        </div>
        <label className="toggle-label" title="Automatically attach live terminal screen to each message">
          <input
            type="checkbox"
            checked={includeScreen}
            onChange={(e) => setIncludeScreen(e.target.checked)}
          />
          See Screen
        </label>
        <select
          value={runMode}
          onChange={(e) =>
            handleChangeRunMode(e.target.value as "ask" | "safe" | "mutating" | "full")
          }
          title="Command execution approval mode"
          style={{
            padding: "2px 6px",
            fontSize: 11.5,
            fontWeight: runMode === "full" || runMode === "mutating" ? 600 : 500,
            background:
              runMode === "full"
                ? "rgba(239, 68, 68, 0.16)"
                : runMode === "mutating"
                ? "rgba(245, 158, 11, 0.16)"
                : "var(--bg-1)",
            color:
              runMode === "full"
                ? "#fca5a5"
                : runMode === "mutating"
                ? "var(--amber)"
                : "var(--text-1)",
            border:
              runMode === "full"
                ? "1px solid rgba(239, 68, 68, 0.6)"
                : runMode === "mutating"
                ? "1px solid rgba(245, 158, 11, 0.55)"
                : "1px solid var(--border)",
            borderRadius: 5,
            cursor: "pointer",
          }}
        >
          <option value="ask">Ask Always</option>
          <option value="safe">Auto [SAFE]</option>
          <option value="mutating">Auto [SAFE+MUT]</option>
          <option value="full">Full Auto (All)</option>
        </select>
        {telemetry && (
          <span style={{ marginLeft: "auto", color: "var(--text-2)", fontSize: 11 }}>
            {telemetry}
          </span>
        )}
      </div>

      {otherSessions.length > 0 && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 5,
            padding: "5px 10px",
            background: "var(--bg-1)",
            borderBottom: "1px solid var(--border)",
            fontSize: 11,
          }}
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              color: "var(--text-2)",
              fontWeight: 600,
              marginRight: 2,
            }}
            title="Link other open SSH tabs so this AI can read their screens and run commands on them"
          >
            <Link2 size={12} color="var(--accent)" />
            Link Hosts:
          </span>
          {otherSessions.map((s) => {
            const linked = linkedSessionIds.includes(s.session_id);
            return (
              <button
                key={s.session_id}
                onClick={() => toggleLinkedSession(s.session_id)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "2px 7px",
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: linked ? 600 : 500,
                  background: linked ? "rgba(56, 189, 248, 0.18)" : "var(--bg-2)",
                  border: linked ? "1px solid var(--accent)" : "1px solid var(--border)",
                  color: linked ? "var(--accent)" : "var(--text-1)",
                  cursor: "pointer",
                }}
                title={
                  linked
                    ? `Unlink ${s.name} (${s.username}@${s.host})`
                    : `Link ${s.name} (${s.username}@${s.host}) into this AI chat`
                }
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: "50%",
                    background: s.connected ? "var(--green)" : "var(--red)",
                  }}
                />
                {linked ? `✓ ${s.name}` : `+ ${s.name}`}
              </button>
            );
          })}
          {linkedSessionIds.length > 0 && onSaveLinkedGroup && (
            <button
              onClick={() => onSaveLinkedGroup([sessionId, ...linkedSessionIds])}
              style={{
                marginLeft: "auto",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "2px 8px",
                borderRadius: 999,
                fontSize: 10.5,
                fontWeight: 600,
                background: "var(--bg-2)",
                border: "1px solid var(--accent)",
                color: "var(--accent)",
                cursor: "pointer",
              }}
              title="Save these linked hosts as a reusable Launch Group in the left sidebar"
            >
              + Save Group
            </button>
          )}
        </div>
      )}

      {plan.length > 0 && (
        <div className="plan-box">
          <div className="plan-title">Execution Plan</div>
          {plan.map((item, idx) => (
            <div key={idx} className="plan-item">
              {item.status === "done" && <CheckCircle2 size={13} color="var(--green)" />}
              {item.status === "in_progress" && <Loader2 size={13} color="var(--accent)" />}
              {item.status === "failed" && <XCircle size={13} color="var(--red)" />}
              {item.status === "pending" && <Circle size={13} color="var(--text-2)" />}
              <span>{item.text}</span>
            </div>
          ))}
        </div>
      )}

      <div className="chat-feed" ref={feedRef}>
        {turns.length === 0 && (
          <div style={{ color: "var(--text-2)", fontSize: 12.5, padding: "12px 4px" }}>
            AI Assistant can see your active SSH terminal screen and propose or execute commands step-by-step with safety checks.
          </div>
        )}

        {turns.map((turn, idx) => {
          const displayText =
            turn.role === "assistant"
              ? formatAssistantContent(turn.content, Boolean(turn.proposals?.length))
              : turn.content;
          if (turn.role === "system") {
            return (
              <div key={turn.id} className="chat-msg system">
                {displayText}
              </div>
            );
          }
          return (
          <div key={turn.id} className={`chat-msg ${turn.role}`}>
            <div className="chat-msg-header">
              <span>{turn.role === "user" ? "You" : "✦ AI Assistant"}</span>
              <span style={{ color: "var(--text-2)", fontWeight: 500 }}>#{idx + 1}</span>
            </div>
            <div className="chat-msg-body">
            {displayText &&
              (turn.role === "assistant" ? (
                <div className="md-body">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      table: ({ children }) => (
                        <div className="md-table-wrap">
                          <table>{children}</table>
                        </div>
                      ),
                      a: ({ href, children }) => (
                        <a href={href} target="_blank" rel="noreferrer">
                          {children}
                        </a>
                      ),
                    }}
                  >
                    {displayText}
                  </ReactMarkdown>
                </div>
              ) : (
                <div>{displayText}</div>
              ))}
            {turn.proposals?.map((p) => (
              <div key={p.proposal_id} className="proposal-card">
                <div className="proposal-header">
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span className={`risk-badge risk-${p.risk_tier}`}>
                      {p.risk_tier === "safe"
                        ? "SAFE"
                        : p.risk_tier === "mutating"
                        ? "MUTATING"
                        : "HIGH RISK"}
                    </span>
                    {(activeLinkedSessions.length > 1 || (p.target_host && p.target_session_id !== sessionId)) && (
                      p.status === "pending" && activeLinkedSessions.length > 1 ? (
                        <select
                          value={proposalTargets[p.proposal_id] || p.target_session_id || sessionId}
                          onChange={(e) =>
                            setProposalTargets((prev) => ({
                              ...prev,
                              [p.proposal_id]: e.target.value,
                            }))
                          }
                          title="Target SSH host for this command"
                          style={{
                            padding: "1px 6px",
                            fontSize: 11,
                            fontWeight: 600,
                            background: "rgba(56, 189, 248, 0.14)",
                            color: "var(--accent)",
                            border: "1px solid rgba(56, 189, 248, 0.45)",
                            borderRadius: 999,
                            cursor: "pointer",
                          }}
                        >
                          {activeLinkedSessions.map((s) => (
                            <option key={s.session_id} value={s.session_id}>
                              @ {s.name}
                            </option>
                          ))}
                        </select>
                      ) : p.target_host ? (
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            padding: "1px 7px",
                            fontSize: 10.5,
                            fontWeight: 600,
                            background: "rgba(56, 189, 248, 0.14)",
                            color: "var(--accent)",
                            border: "1px solid rgba(56, 189, 248, 0.35)",
                            borderRadius: 999,
                          }}
                        >
                          <Server size={10} /> {p.target_host}
                        </span>
                      ) : null
                    )}
                  </div>
                  <span style={{ fontSize: 11, color: "var(--text-2)" }}>
                    {p.requires_sudo ? "sudo • " : ""}
                    {p.status}
                  </span>
                </div>

                <textarea
                  className="proposal-cmd-input"
                  rows={estimateCommandRows(editedCommands[p.proposal_id] || p.command)}
                  value={editedCommands[p.proposal_id] ?? p.command}
                  disabled={p.status !== "pending"}
                  onChange={(e) =>
                    setEditedCommands((prev) => ({
                      ...prev,
                      [p.proposal_id]: e.target.value,
                    }))
                  }
                />

                <div className="proposal-actions">
                  {p.status === "pending" && (
                    <>
                      <button
                        className="btn-primary"
                        onClick={() => sendApproval(p.proposal_id, "run")}
                      >
                        <Play size={12} /> Run
                      </button>
                      <button
                        className="btn-secondary"
                        onClick={() => sendApproval(p.proposal_id, "run_all")}
                        title="Run this and all remaining commands automatically for this request (won't ask again until your next request)"
                      >
                        <FastForward size={12} /> Run All
                      </button>
                      <button
                        className="btn-secondary"
                        onClick={() => sendApproval(p.proposal_id, "insert")}
                        title="Paste into terminal without executing"
                      >
                        <CornerDownLeft size={12} /> Insert
                      </button>
                      <button
                        className="btn-secondary"
                        onClick={() => sendApproval(p.proposal_id, "cancel")}
                        style={{ color: "#f87171" }}
                      >
                        Cancel
                      </button>
                    </>
                  )}
                  <button
                    className="btn-secondary"
                    style={{ marginLeft: "auto" }}
                    onClick={() =>
                      copyCommand(p.proposal_id, editedCommands[p.proposal_id] ?? p.command)
                    }
                    title="Copy command to clipboard"
                  >
                    {copiedId === p.proposal_id ? (
                      <>
                        <Check size={12} color="var(--green)" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy size={12} /> Copy
                      </>
                    )}
                  </button>
                </div>

                {p.status === "running" && (
                  <div style={{ fontSize: 11.5, color: "var(--accent)", display: "flex", alignItems: "center", gap: 6 }}>
                    <Loader2 size={13} /> Running on SSH terminal...
                  </div>
                )}

                {p.output !== undefined && (
                  <div className="proposal-output">
                    <div style={{ color: p.exit_code === 0 ? "var(--green)" : "var(--amber)", marginBottom: 4 }}>
                      exit code: {p.exit_code ?? "?"}
                    </div>
                    {p.output || "(no output)"}
                  </div>
                )}
              </div>
            ))}
            </div>
            {turn.role === "assistant" &&
              (turn.stats ||
                (!(running && idx === turns.length - 1) &&
                  (Boolean(displayText) || Boolean(turn.proposals?.length)))) && (
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: "6px 10px",
                  padding: "6px 11px",
                  borderTop: "1px solid rgba(255, 255, 255, 0.06)",
                  background: "rgba(0, 0, 0, 0.16)",
                  fontSize: 10.5,
                  fontFamily: "var(--font-mono)",
                  color: "var(--text-2)",
                }}
              >
                {turn.stats && (
                  <>
                    <span style={{ color: "var(--text-1)", fontWeight: 600 }}>
                      {turn.stats.provider}/{turn.stats.model}
                    </span>
                    <span>
                      In: {turn.stats.estimated ? "~" : ""}
                      {turn.stats.input_tokens.toLocaleString()} · Out:{" "}
                      {turn.stats.estimated ? "~" : ""}
                      {turn.stats.output_tokens.toLocaleString()} · Total:{" "}
                      <strong style={{ color: "var(--text-0)" }}>
                        {turn.stats.estimated ? "~" : ""}
                        {turn.stats.total_tokens.toLocaleString()}
                      </strong>
                    </span>
                    {turn.stats.cache_read_tokens > 0 && (
                      <span style={{ color: "var(--green)", fontWeight: 600 }}>
                        Cache Hit: {turn.stats.cache_read_tokens.toLocaleString()} (
                        {turn.stats.cache_hit_pct}%)
                      </span>
                    )}
                    {turn.stats.cache_write_tokens > 0 && (
                      <span style={{ color: "var(--accent)" }}>
                        Cache Write: {turn.stats.cache_write_tokens.toLocaleString()}
                      </span>
                    )}
                    {turn.stats.reasoning_tokens > 0 && (
                      <span style={{ color: "var(--amber)" }}>
                        Think: {turn.stats.reasoning_tokens.toLocaleString()}
                      </span>
                    )}
                    <span>
                      {turn.stats.steps} step{turn.stats.steps === 1 ? "" : "s"} ·{" "}
                      {turn.stats.elapsed_seconds}s
                      {turn.stats.tok_per_sec > 0 ? ` · ${turn.stats.tok_per_sec} tok/s` : ""}
                      {turn.stats.ttft_ms > 0 ? ` · TTFT ${(turn.stats.ttft_ms / 1000).toFixed(2)}s` : ""}
                    </span>
                  </>
                )}
                <div
                  style={{
                    marginLeft: "auto",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  {turn.stats?.session_total_tokens && turn.stats.session_total_tokens > 0 ? (
                    <span
                      style={{
                        padding: "1px 6px",
                        borderRadius: 999,
                        background: "var(--bg-3)",
                        color: "var(--text-1)",
                      }}
                      title="Cumulative tokens across this AI session (resets on Clear)"
                    >
                      Session: {turn.stats.session_total_tokens.toLocaleString()} tok
                      {turn.stats.session_cache_read_tokens && turn.stats.session_cache_read_tokens > 0
                        ? ` (${turn.stats.session_cache_read_tokens.toLocaleString()} cached)`
                        : ""}
                    </span>
                  ) : null}
                  <button
                    className="icon-btn"
                    style={{
                      padding: "2px 6px",
                      fontSize: 10.5,
                      color: copiedId === `turn-${turn.id}` ? "var(--green)" : "var(--text-2)",
                    }}
                    onClick={() => copyCommand(`turn-${turn.id}`, formatTurnForCopy(turn))}
                    title="Copy this AI response output"
                    aria-label="Copy this AI response output"
                  >
                    {copiedId === `turn-${turn.id}` ? (
                      <>
                        <Check size={12} color="var(--green)" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <Copy size={12} />
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
          );
        })}
      </div>

      <div className="quick-chips">
        <button
          className="chip"
          style={{
            background: "rgba(16, 185, 129, 0.16)",
            borderColor: "var(--green)",
            color: "var(--green)",
            fontWeight: 600,
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
          }}
          disabled={running && !pendingProposalId}
          onClick={handleGoAhead}
          title={
            pendingProposalId
              ? "Approve and run the pending command"
              : "Tell AI Assistant to go ahead with the next step"
          }
        >
          <Play size={11} /> Go Ahead
        </button>
        <button
          className="chip"
          style={{
            background: "rgba(56, 189, 248, 0.14)",
            borderColor: "var(--accent)",
            color: "var(--accent)",
            fontWeight: 600,
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
          }}
          disabled={running}
          onClick={() => sendMessage("Continue unfinished tasks")}
          title="Ask AI Assistant to resume any unfinished tasks from this conversation or plan"
        >
          <FastForward size={11} /> Continue unfinished tasks
        </button>
        {QUICK_PROMPTS.map((q) => (
          <button key={q} className="chip" disabled={running} onClick={() => sendMessage(q)}>
            {q}
          </button>
        ))}
      </div>

      {running && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "5px 10px",
            background: "rgba(56, 189, 248, 0.08)",
            borderTop: "1px solid rgba(56, 189, 248, 0.25)",
            fontSize: 11.5,
            color: "var(--text-1)",
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Loader2 size={13} color="var(--accent)" />
            AI agent is running...
          </span>
          <span style={{ color: "var(--text-2)", fontSize: 11 }}>Press Esc or Stop</span>
        </div>
      )}

      <div style={{ position: "relative" }} ref={slashMenuRef}>
        {showSlashMenu && (
          <div
            style={{
              position: "absolute",
              left: 10,
              right: 10,
              bottom: "calc(100% + 4px)",
              maxHeight: 300,
              overflowY: "auto",
              background: "var(--bg-1)",
              border: "1px solid var(--accent)",
              borderRadius: 8,
              padding: 6,
              boxShadow: "0 -6px 20px rgba(0, 0, 0, 0.45)",
              zIndex: 150,
              display: "flex",
              flexDirection: "column",
              gap: 3,
            }}
          >
            <div
              style={{
                position: "sticky",
                top: -6,
                background: "var(--bg-1)",
                zIndex: 2,
                fontSize: 10.5,
                fontWeight: 600,
                color: "var(--text-2)",
                padding: "4px 6px 5px",
                borderBottom: "1px solid var(--border)",
                display: "flex",
                justifyContent: "space-between",
              }}
            >
              <span>
                Commands &amp; Skills ({workspace})
                {slashEntries.length > 0
                  ? ` · ${Math.min(slashSelectedIndex + 1, slashEntries.length)}/${slashEntries.length}`
                  : ""}
              </span>
              <span>↑↓ navigate · Enter/Tab select · Esc close</span>
            </div>
            {slashEntries.length === 0 ? (
              <div style={{ padding: "8px 6px", fontSize: 12, color: "var(--text-2)" }}>
                No matching commands or skills for <code>/{slashFilter}</code>
              </div>
            ) : (
              slashEntries.map((entry, idx) => {
                const isSelected = idx === slashSelectedIndex;
                const badgeLabel = entry.kind === "command" ? "command" : entry.skill.scope;
                return (
                  <div
                    key={`${entry.kind}-${entry.name}`}
                    data-slash-idx={idx}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelectSlashEntry(entry);
                    }}
                    onMouseEnter={() => setSlashSelectedIndex(idx)}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 2,
                      padding: "6px 8px",
                      borderRadius: 6,
                      cursor: "pointer",
                      background: isSelected ? "rgba(56, 189, 248, 0.16)" : "transparent",
                      border: isSelected
                        ? "1px solid rgba(56, 189, 248, 0.4)"
                        : "1px solid transparent",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span
                        style={{
                          fontWeight: 600,
                          fontSize: 12.5,
                          color: entry.kind === "command" ? "var(--green)" : "var(--accent)",
                          fontFamily: "var(--font-mono)",
                        }}
                      >
                        /{entry.name}
                      </span>
                      <span
                        style={{
                          fontSize: 10,
                          padding: "1px 6px",
                          borderRadius: 999,
                          background:
                            entry.kind === "command" ? "rgba(16, 185, 129, 0.16)" : "var(--bg-3)",
                          color: entry.kind === "command" ? "var(--green)" : "var(--text-2)",
                        }}
                      >
                        {badgeLabel}
                      </span>
                    </div>
                    {entry.description && (
                      <div
                        style={{
                          fontSize: 11.5,
                          color: "var(--text-1)",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {entry.description}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {(selectedSkillBadge || attachedSnippet?.text) && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
              padding: "5px 10px 0",
              background: "var(--bg-1)",
              borderTop: "1px solid var(--border)",
            }}
          >
            {selectedSkillBadge && (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "2px 8px",
                  borderRadius: 999,
                  fontSize: 11.5,
                  fontWeight: 600,
                  fontFamily: "var(--font-mono)",
                  background: "rgba(56, 189, 248, 0.16)",
                  border: "1px solid var(--accent)",
                  color: "var(--accent)",
                }}
              >
                /{selectedSkillBadge.name}
                <button
                  onClick={() => setSelectedSkillBadge(null)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    color: "var(--text-1)",
                    padding: 0,
                  }}
                  title="Remove skill"
                >
                  <X size={11} />
                </button>
              </span>
            )}
            {attachedSnippet?.text && (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "2px 8px",
                  borderRadius: 999,
                  fontSize: 11.5,
                  fontWeight: 600,
                  background: "rgba(16, 185, 129, 0.16)",
                  border: "1px solid var(--green)",
                  color: "var(--green)",
                }}
                title={attachedSnippet.text.slice(0, 300)}
              >
                Terminal Snippet ({attachedSnippet.text.split(/\r?\n/).length}L)
                <button
                  onClick={() => onClearAttachedSnippet?.()}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    color: "var(--text-1)",
                    padding: 0,
                  }}
                  title="Remove attached snippet"
                >
                  <X size={11} />
                </button>
              </span>
            )}
            <span style={{ fontSize: 11, color: "var(--text-2)" }}>
              Type details or press Enter to send
            </span>
          </div>
        )}

        <div
          className="chat-input-bar"
          style={selectedSkillBadge || attachedSnippet?.text ? { borderTop: "none" } : undefined}
        >
          <textarea
            ref={chatInputRef}
            placeholder="Ask AI or type / to wake up a skill... (Enter to send)"
            value={input}
            onChange={(e) => {
              const val = e.target.value;
              setInput(val);
              if (val.startsWith("/") && !/\s/.test(val)) {
                if (availableSkills.length === 0) {
                  loadWorkspaceSkills(workspace);
                }
                setShowSlashMenu(true);
                setSlashFilter(val.slice(1));
                setSlashSelectedIndex(0);
              } else if (showSlashMenu) {
                setShowSlashMenu(false);
              }
            }}
            onKeyDown={(e) => {
              if (showSlashMenu) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSlashSelectedIndex((prev) =>
                    slashEntries.length ? (prev + 1) % slashEntries.length : 0
                  );
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSlashSelectedIndex((prev) =>
                    slashEntries.length
                      ? (prev - 1 + slashEntries.length) % slashEntries.length
                      : 0
                  );
                  return;
                }
                if ((e.key === "Enter" || e.key === "Tab") && slashEntries.length > 0) {
                  e.preventDefault();
                  const chosen =
                    slashEntries[Math.min(slashSelectedIndex, slashEntries.length - 1)];
                  if (chosen) handleSelectSlashEntry(chosen);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setShowSlashMenu(false);
                  return;
                }
              }
              if (e.key === "Backspace" && !input && selectedSkillBadge) {
                e.preventDefault();
                setSelectedSkillBadge(null);
                return;
              }
              if (e.key === "Escape" && running) {
                e.preventDefault();
                wsRef.current?.send(JSON.stringify({ type: "stop" }));
                setRunning(false);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
              }
            }}
          />
        {running ? (
          <button
            style={{
              background: "#dc2626",
              color: "#fff",
              height: 40,
              padding: "0 12px",
              borderRadius: 6,
              fontWeight: 600,
              fontSize: 12,
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
            }}
            onClick={() => {
              wsRef.current?.send(JSON.stringify({ type: "stop" }));
              setRunning(false);
            }}
            title="Stop AI agent (Esc)"
          >
            <Square size={12} fill="#fff" /> Stop
          </button>
        ) : (
          <button
            className="btn-primary"
            style={{ height: 40 }}
            onClick={() => sendMessage()}
            disabled={!input.trim() && !selectedSkillBadge && !attachedSnippet?.text}
          >
            <Send size={14} />
          </button>
        )}
        </div>
      </div>

      {screenPreview !== null && (
        <div className="modal-backdrop" onClick={() => setScreenPreview(null)}>
          <div className="modal-card" style={{ width: 680 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <ShieldAlert size={15} color="var(--accent)" />
                Live Screen Context (Redacted for AI)
              </strong>
              <button className="btn-secondary" onClick={() => setScreenPreview(null)}>
                Close
              </button>
            </div>
            <pre
              className="proposal-output"
              style={{ maxHeight: 420, margin: 0, whiteSpace: "pre-wrap" }}
            >
              {screenPreview}
            </pre>
          </div>
        </div>
      )}
      {showLearnModal && (
        <LearnSkillModal
          sessionId={sessionId}
          workspace={workspace}
          selectedProvider={selectedProvider}
          selectedModel={selectedModel}
          onClose={() => setShowLearnModal(false)}
        />
      )}
    </div>
  );
};
