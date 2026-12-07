"""Workspace manager supporting Global scope + named Workspaces (e.g. workspace-linux, workspace-ruckus)."""

import re
import shutil
from pathlib import Path
from typing import Dict, List, Optional
from pydantic import BaseModel

from aiterm.config.settings import get_default_config_dir


class WorkspaceInfo(BaseModel):
    name: str
    is_global: bool = False
    path: str
    has_system_prompt: bool = False
    skill_count: int = 0
    mcp_server_count: int = 0


_DEFAULT_GLOBAL_PROMPT = """You are operating in the Global scope of AI-Term.
Always prefer concise explanations, read-only inspection commands first, and GitHub-Flavored Markdown tables for structured comparisons."""

_DEFAULT_WORKSPACES: Dict[str, str] = {
    "workspace-linux": """# Workspace: Linux Servers (`workspace-linux`)
You are connected to a Linux/Unix server environment.
- Prefer POSIX/bash read-only inspection commands first (`systemctl status`, `journalctl --no-pager`, `df -h`, `free -h`, `ss -tulpn`, `docker ps`).
- Avoid interactive full-screen TUIs (`vim`, `top`, `htop`, `less`) during automated steps; use non-interactive flags (`top -bn1`, `head -n 30`).
- Summarize findings in clean Markdown tables with prioritized next steps.""",
    "workspace-ruckus": """# Workspace: Ruckus ICX / FastIron Switches (`workspace-ruckus`)
You are connected to a Ruckus ICX / FastIron network switch console (`SSH@SWITCH>` or `SSH@SWITCH#`).
- NEVER send bash/Linux syntax (`;`, `&&`, `2>&1`, `| head`, `printf`) to the switch CLI.
- Send one native Ruckus FastIron CLI command at a time (e.g., `show version`, `show interfaces brief`, `show vlan`, `show running-config`, `show log`).
- Remember `skip-page-display` disables `--More--` pagination if needed.
- Always inspect read-only `show` commands before proposing any `configure terminal` changes.""",
}


_DEFAULT_GLOBAL_SKILLS: Dict[str, str] = {
    "web-search": """---
name: web-search
description: Search the web via DuckDuckGo (no API key required) for CLI syntax, error messages, CVEs, or documentation.
triggers:
  - search web
  - web search
  - duckduckgo
  - look up online
  - google
---

# Web Search (DuckDuckGo — No API Key Required)

When the user asks to search online or you need up-to-date CLI syntax, vendor documentation, or troubleshooting references:
1. Output `<web_search>concise search query</web_search>` (do NOT run `curl` in SSH for web search).
2. Review the returned `<web_search_results untrusted="true">`.
3. If a specific documentation URL looks authoritative, read it using `<fetch_url>https://...</fetch_url>`.
4. Present a concise, cited Markdown summary (with clickable URLs).
""",
    "web-fetch": """---
name: web-fetch
description: Fetch and read any webpage or raw GitHub documentation URL cleanly without requiring an API key.
triggers:
  - fetch url
  - read webpage
  - open url
  - read docs
---

# Web Fetch (Clean HTML & Raw GitHub Reader)

When the user provides a URL or you need to read documentation from a webpage:
1. Output `<fetch_url>https://example.com/page</fetch_url>` (GitHub `blob/` URLs are automatically rewritten to raw text).
2. Inspect the returned `<web_content untrusted="true">`.
3. Summarize the relevant commands, steps, or configuration cleanly in Markdown.
""",
}


def sanitize_workspace_name(name: str) -> str:
    clean = re.sub(r"[^a-zA-Z0-9._-]+", "-", name.strip()).strip("-")
    return clean or "workspace-default"


class WorkspaceManager:
    """Manages Global scope and isolated named Workspaces on disk."""

    def __init__(self, root_dir: Optional[Path] = None) -> None:
        self.root_dir = root_dir or get_default_config_dir()
        self.global_dir = self.root_dir / "global"
        self.workspaces_dir = self.root_dir / "workspaces"
        self._bootstrap_defaults()

    def _bootstrap_defaults(self) -> None:
        (self.global_dir / "skills").mkdir(parents=True, exist_ok=True)
        global_prompt = self.global_dir / "system_prompt.md"
        if not global_prompt.exists():
            global_prompt.write_text(_DEFAULT_GLOBAL_PROMPT + "\n", encoding="utf-8")
        global_mcp = self.global_dir / "mcp.json"
        if not global_mcp.exists():
            global_mcp.write_text('{\n  "mcpServers": {}\n}\n', encoding="utf-8")

        # Seed built-in zero-API-key Global skills (web-search, web-fetch) if missing
        for skill_name, skill_body in _DEFAULT_GLOBAL_SKILLS.items():
            skill_file = self.global_dir / "skills" / skill_name / "SKILL.md"
            if not skill_file.exists():
                skill_file.parent.mkdir(parents=True, exist_ok=True)
                skill_file.write_text(skill_body.strip() + "\n", encoding="utf-8")

        self.workspaces_dir.mkdir(parents=True, exist_ok=True)
        # Seed default workspaces only if workspaces directory is empty
        existing = [p for p in self.workspaces_dir.iterdir() if p.is_dir()]
        if not existing:
            for ws_name, prompt_text in _DEFAULT_WORKSPACES.items():
                self.create_workspace(ws_name, system_prompt=prompt_text)

    def get_scope_dir(self, workspace: Optional[str] = None) -> Path:
        if not workspace or workspace.lower() == "global":
            self.global_dir.mkdir(parents=True, exist_ok=True)
            return self.global_dir
        safe = sanitize_workspace_name(workspace)
        ws_dir = self.workspaces_dir / safe
        ws_dir.mkdir(parents=True, exist_ok=True)
        (ws_dir / "skills").mkdir(parents=True, exist_ok=True)
        return ws_dir

    def list_workspaces(self) -> List[WorkspaceInfo]:
        items: List[WorkspaceInfo] = [self._describe_dir("global", self.global_dir, is_global=True)]
        if self.workspaces_dir.is_dir():
            for entry in sorted(self.workspaces_dir.iterdir(), key=lambda p: p.name.lower()):
                if entry.is_dir():
                    items.append(self._describe_dir(entry.name, entry, is_global=False))
        return items

    def _describe_dir(self, name: str, path: Path, is_global: bool) -> WorkspaceInfo:
        prompt_file = path / "system_prompt.md"
        has_prompt = prompt_file.is_file() and bool(prompt_file.read_text(encoding="utf-8", errors="ignore").strip())
        skills_dir = path / "skills"
        skill_count = 0
        if skills_dir.is_dir():
            skill_count = sum(1 for d in skills_dir.iterdir() if d.is_dir() and (d / "SKILL.md").is_file())
        mcp_count = 0
        mcp_file = path / "mcp.json"
        if mcp_file.is_file():
            try:
                import json
                data = json.loads(mcp_file.read_text(encoding="utf-8"))
                servers = data.get("mcpServers", data) if isinstance(data, dict) else {}
                if isinstance(servers, dict):
                    mcp_count = len(servers)
            except Exception:
                pass
        return WorkspaceInfo(
            name=name,
            is_global=is_global,
            path=str(path),
            has_system_prompt=has_prompt,
            skill_count=skill_count,
            mcp_server_count=mcp_count,
        )

    def create_workspace(self, name: str, system_prompt: str = "") -> WorkspaceInfo:
        safe = sanitize_workspace_name(name)
        if safe.lower() == "global":
            raise ValueError("'global' is a reserved scope name.")
        ws_dir = self.workspaces_dir / safe
        (ws_dir / "skills").mkdir(parents=True, exist_ok=True)
        prompt_file = ws_dir / "system_prompt.md"
        if not prompt_file.exists() or system_prompt:
            default_txt = system_prompt or f"# Workspace: {safe}\nCustom instructions for {safe}.\n"
            prompt_file.write_text(default_txt, encoding="utf-8")
        mcp_file = ws_dir / "mcp.json"
        if not mcp_file.exists():
            mcp_file.write_text('{\n  "mcpServers": {}\n}\n', encoding="utf-8")
        return self._describe_dir(safe, ws_dir, is_global=False)

    def delete_workspace(self, name: str) -> bool:
        safe = sanitize_workspace_name(name)
        if safe.lower() == "global":
            raise ValueError("Cannot delete global scope.")
        ws_dir = self.workspaces_dir / safe
        if not ws_dir.is_dir():
            return False
        shutil.rmtree(ws_dir, ignore_errors=True)
        return True

    def get_system_prompt(self, scope_or_workspace: str = "global") -> str:
        target_dir = self.get_scope_dir(scope_or_workspace)
        prompt_file = target_dir / "system_prompt.md"
        if not prompt_file.is_file():
            return ""
        return prompt_file.read_text(encoding="utf-8", errors="ignore")

    def save_system_prompt(self, scope_or_workspace: str, content: str) -> Path:
        target_dir = self.get_scope_dir(scope_or_workspace)
        prompt_file = target_dir / "system_prompt.md"
        prompt_file.write_text(content, encoding="utf-8")
        return prompt_file

    def append_rule(self, scope_or_workspace: str, title: str, rule_content: str) -> Path:
        """Append a learned rule to the workspace or global system_prompt.md."""
        from datetime import date
        existing = self.get_system_prompt(scope_or_workspace).rstrip()
        section = "## Learned Rules"
        entry = f"\n### {title} ({date.today().isoformat()})\n{rule_content.strip()}\n"
        if section in existing:
            updated = existing + "\n" + entry
        else:
            updated = (existing + f"\n\n---\n\n{section}\n" + entry).lstrip()
        return self.save_system_prompt(scope_or_workspace, updated)

    def build_combined_system_prompt(self, workspace: Optional[str] = None) -> str:
        """Combine Global system prompt + Workspace system prompt (if non-global)."""
        parts: List[str] = []
        global_p = self.get_system_prompt("global").strip()
        if global_p:
            parts.append(f"## Global Instructions\n{global_p}")
        if workspace and workspace.lower() != "global":
            ws_p = self.get_system_prompt(workspace).strip()
            if ws_p:
                parts.append(f"## Workspace Instructions ({workspace})\n{ws_p}")
        return "\n\n".join(parts)
