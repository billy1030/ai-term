"""Scoped SkillManager (global + workspace SKILL.md) ported from loop-engg."""

import json
import re
import shutil
from pathlib import Path
from typing import Dict, List, Literal, Optional, Tuple
from pydantic import BaseModel, Field

from aiterm.workspaces.manager import WorkspaceManager

SkillScope = Literal["global", "workspace"]


class SkillMetadata(BaseModel):
    name: str
    description: str = ""
    scope: SkillScope = "workspace"
    workspace: Optional[str] = None
    file_path: str = ""
    triggers: List[str] = Field(default_factory=list)
    disabled: bool = False
    content: Optional[str] = None


def parse_skill_markdown(content: str, fallback_name: str) -> Tuple[str, str, List[str], str]:
    """Parse YAML frontmatter (name, description, triggers) and body from SKILL.md."""
    fm_match = re.match(r"^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$", content)
    name = fallback_name
    description = ""
    triggers: List[str] = []
    body = content

    if fm_match:
        raw_yaml = fm_match.group(1)
        body = fm_match.group(2).strip()

        m_name = re.search(r"^name:\s*(.+)$", raw_yaml, re.MULTILINE)
        if m_name:
            name = m_name.group(1).strip().strip("\"'")

        m_desc = re.search(r"^description:\s*([^\r\n]+(?:\r?\n(?:[ \t]{2,})[^\r\n]+)*)", raw_yaml, re.MULTILINE)
        if m_desc:
            description = re.sub(r"\r?\n\s+", " ", m_desc.group(1)).strip().strip("\"'")

        m_inline = re.search(r"^triggers:\s*\[(.*?)\]", raw_yaml, re.MULTILINE)
        if m_inline:
            triggers.extend(
                [s.strip().strip("\"'") for s in m_inline.group(1).split(",") if s.strip().strip("\"'")]
            )
        else:
            m_multi = re.search(r"^triggers:\s*\r?\n((?:\s*-[^\r\n]+\r?\n?)+)", raw_yaml, re.MULTILINE)
            if m_multi:
                for line in m_multi.group(1).splitlines():
                    item = re.match(r"^\s*-\s*(.+)$", line)
                    if item:
                        val = item.group(1).strip().strip("\"'")
                        if val:
                            triggers.append(val)
    else:
        h1 = re.search(r"^#\s+(.+)$", content, re.MULTILINE)
        if h1:
            name = h1.group(1).strip()
        first_para = re.sub(r"^#+.*$", "", content, flags=re.MULTILINE).strip().split("\n\n")[0]
        if first_para:
            description = first_para[:200].strip()

    return name, description, triggers, body


class SkillManager:
    """Manages Global and per-Workspace SKILL.md files with per-workspace disable toggles."""

    def __init__(self, workspace_manager: WorkspaceManager) -> None:
        self.ws_mgr = workspace_manager

    def _scan_dir(
        self, skills_dir: Path, scope: SkillScope, workspace: Optional[str] = None
    ) -> List[SkillMetadata]:
        if not skills_dir.is_dir():
            return []
        found: List[SkillMetadata] = []
        for entry in sorted(skills_dir.iterdir(), key=lambda p: p.name.lower()):
            if not entry.is_dir():
                continue
            skill_md = entry / "SKILL.md"
            if not skill_md.is_file():
                continue
            try:
                raw = skill_md.read_text(encoding="utf-8", errors="ignore")
                name, desc, triggers, _ = parse_skill_markdown(raw, entry.name)
                found.append(
                    SkillMetadata(
                        name=name or entry.name,
                        description=desc,
                        scope=scope,
                        workspace=workspace if scope == "workspace" else None,
                        file_path=str(skill_md),
                        triggers=triggers,
                    )
                )
            except Exception:
                continue
        return found

    def _disabled_path(self, workspace: str = "global") -> Path:
        return self.ws_mgr.get_scope_dir(workspace) / "skills" / "disabled.json"

    def get_disabled_skills(self, workspace: str = "global") -> List[str]:
        p = self._disabled_path(workspace)
        if not p.is_file():
            return []
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return [str(x).lower() for x in data]
        except Exception:
            pass
        return []

    def toggle_skill(self, skill_name: str, enabled: bool, workspace: str = "global") -> bool:
        clean = skill_name.strip().lower()
        p = self._disabled_path(workspace)
        p.parent.mkdir(parents=True, exist_ok=True)
        current = self.get_disabled_skills(workspace)
        if enabled:
            current = [s for s in current if s != clean]
        else:
            if clean not in current:
                current.append(clean)
        p.write_text(json.dumps(current, indent=2), encoding="utf-8")
        return not enabled

    def list_skills(self, workspace: str = "global", include_content: bool = False) -> List[SkillMetadata]:
        """List merged skills for workspace (workspace overrides global on same name)."""
        skill_map: Dict[str, SkillMetadata] = {}
        disabled = set(self.get_disabled_skills(workspace))

        # 1. Global skills
        global_skills_dir = self.ws_mgr.get_scope_dir("global") / "skills"
        for s in self._scan_dir(global_skills_dir, "global"):
            s.disabled = s.name.lower() in disabled
            skill_map[s.name.lower()] = s

        # 2. Workspace skills (override global)
        if workspace and workspace.lower() != "global":
            ws_skills_dir = self.ws_mgr.get_scope_dir(workspace) / "skills"
            for s in self._scan_dir(ws_skills_dir, "workspace", workspace):
                s.disabled = s.name.lower() in disabled
                skill_map[s.name.lower()] = s

        result = list(skill_map.values())
        if include_content:
            for item in result:
                try:
                    item.content = Path(item.file_path).read_text(encoding="utf-8", errors="ignore")
                except Exception:
                    item.content = ""
        return result

    def get_skill_content(self, skill_name: str, workspace: str = "global") -> Optional[str]:
        for s in self.list_skills(workspace):
            if s.name.lower() == skill_name.lower():
                try:
                    return Path(s.file_path).read_text(encoding="utf-8", errors="ignore")
                except Exception:
                    return None
        return None

    def save_skill(
        self,
        skill_name: str,
        content: str,
        scope: SkillScope = "workspace",
        workspace: str = "global",
    ) -> SkillMetadata:
        clean_dir = re.sub(r"[^a-z0-9_-]+", "-", skill_name.strip().lower()).strip("-") or "custom-skill"
        target_ws = "global" if scope == "global" or workspace.lower() == "global" else workspace
        actual_scope: SkillScope = "global" if target_ws == "global" else "workspace"
        skill_dir = self.ws_mgr.get_scope_dir(target_ws) / "skills" / clean_dir
        skill_dir.mkdir(parents=True, exist_ok=True)
        skill_md = skill_dir / "SKILL.md"
        skill_md.write_text(content.strip() + "\n", encoding="utf-8")
        name, desc, triggers, _ = parse_skill_markdown(content, clean_dir)
        return SkillMetadata(
            name=name or clean_dir,
            description=desc,
            scope=actual_scope,
            workspace=target_ws if actual_scope == "workspace" else None,
            file_path=str(skill_md),
            triggers=triggers,
            content=content,
        )

    def delete_skill(self, skill_name: str, scope: SkillScope, workspace: str = "global") -> bool:
        target_ws = "global" if scope == "global" else workspace
        skills_dir = self.ws_mgr.get_scope_dir(target_ws) / "skills"
        if not skills_dir.is_dir():
            return False
        for entry in skills_dir.iterdir():
            if not entry.is_dir():
                continue
            skill_md = entry / "SKILL.md"
            if skill_md.is_file():
                name, _, _, _ = parse_skill_markdown(
                    skill_md.read_text(encoding="utf-8", errors="ignore"), entry.name
                )
                if name.lower() == skill_name.lower() or entry.name.lower() == skill_name.lower():
                    shutil.rmtree(entry, ignore_errors=True)
                    return True
        return False

    def build_skills_prompt(self, workspace: str, user_message: str) -> str:
        """Inject compact catalog of enabled skills + full bodies for triggered/@mentioned skills."""
        enabled = [s for s in self.list_skills(workspace) if not s.disabled]
        if not enabled:
            return ""

        msg_lower = user_message.lower()
        catalog_lines = ["## Available Skills (Global + Workspace):"]
        matched_blocks: List[str] = []

        for s in enabled:
            trig_hint = f" (triggers: {', '.join(s.triggers)})" if s.triggers else ""
            catalog_lines.append(f"- **/{s.name}** (or @{s.name}) [{s.scope}]: {s.description or 'Reusable skill'}{trig_hint}")

            name_esc = re.escape(s.name.lower())
            is_mentioned = bool(
                re.search(rf"(?:^|[\s(])[@/]{name_esc}(?:$|[\s,.;:!?)\]])", msg_lower)
            )
            is_triggered = any(t.lower() in msg_lower for t in s.triggers if len(t.strip()) >= 3)
            if is_mentioned or is_triggered:
                content = self.get_skill_content(s.name, workspace)
                if content:
                    matched_blocks.append(f'<active_skill name="{s.name}" scope="{s.scope}">\n{content[:6000]}\n</active_skill>')

        out = "\n".join(catalog_lines)
        if matched_blocks:
            out += "\n\n## Activated Skill Instructions (Follow These Closely):\n" + "\n\n".join(matched_blocks)
        return out
