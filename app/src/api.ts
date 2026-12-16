export const API_BASE = "http://127.0.0.1:18765";
export const WS_BASE = "ws://127.0.0.1:18765";

export interface HostProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth_type: "password" | "key" | "agent";
  private_key_path?: string | null;
  password?: string | null;
  group: string;
  workspace?: string;
  notes: string;
  source?: "saved" | "ssh_config";
}

export interface WorkspaceInfo {
  name: string;
  is_global: boolean;
  path: string;
  has_system_prompt: boolean;
  skill_count: number;
  mcp_server_count: number;
}

export interface SkillMetadata {
  name: string;
  description: string;
  scope: "global" | "workspace";
  workspace?: string | null;
  file_path: string;
  triggers: string[];
  disabled: boolean;
  content?: string | null;
}

export interface MCPToolInfo {
  server: string;
  name: string;
  description: string;
  scope: "global" | "workspace";
}

export interface SkillProposal {
  id: string;
  kind: "skill" | "update_skill" | "rule";
  name: string;
  title: string;
  description: string;
  recommended_scope: "global" | "workspace";
  triggers: string[];
  rationale: string;
  content: string;
  existing_content?: string | null;
  existing_scope?: "global" | "workspace" | null;
}

export interface SessionInfo {
  session_id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  connected: boolean;
  created_at: number;
}

export interface SftpEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  permissions: string;
  mtime: number;
}

export interface ProviderConfigSummary {
  name: string;
  base_url: string;
  model: string;
  has_api_key: boolean;
  api_key_masked: string;
  api_key_source: "config" | "env" | "none";
  in_config_file: boolean;
}

export interface SettingsInfo {
  config_path: string;
  default_provider: string;
  model: string;
  auto_approve_safe: boolean;
  max_agent_steps: number;
  fallback_provider?: string | null;
  fallback_model?: string | null;
  providers: string[];
  provider_models?: Record<string, string>;
  provider_configs?: Record<string, ProviderConfigSummary>;
}

export interface PlanItem {
  status: "pending" | "in_progress" | "done" | "failed";
  text: string;
}

export interface CommandProposalItem {
  proposal_id: string;
  command: string;
  purpose: string;
  risk_tier: "safe" | "mutating" | "high_risk";
  requires_sudo: boolean;
  auto_approved: boolean;
  status: "pending" | "running" | "done" | "cancelled" | "inserted";
  exit_code?: number | null;
  output?: string;
  target_session_id?: string;
  target_host?: string;
}

export interface TurnLlmStats {
  provider: string;
  model: string;
  steps: number;
  elapsed_seconds: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  cache_hit_pct: number;
  ttft_ms: number;
  tok_per_sec: number;
  estimated: boolean;
  session_total_tokens?: number;
  session_cache_read_tokens?: number;
  session_turns?: number;
}

export interface ChatTurn {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  proposals?: CommandProposalItem[];
  stats?: TurnLlmStats;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      detail = body.detail || detail;
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  return res.json();
}
