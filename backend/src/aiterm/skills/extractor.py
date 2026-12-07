"""Learn-Skill extractor ported from loop-engg's skill-extractor.ts."""

import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field

from aiterm.config.settings import AitermSettings, get_settings
from aiterm.privacy.guard import PrivacyGuard
from aiterm.providers.base import ChatMessage
from aiterm.providers.factory import get_provider
from aiterm.skills.manager import SkillManager, SkillScope
from aiterm.workspaces.manager import WorkspaceManager

ProposalKind = Literal["skill", "update_skill", "rule"]


class SkillProposal(BaseModel):
    id: str
    kind: ProposalKind
    name: str
    title: str
    description: str = ""
    recommended_scope: SkillScope = "workspace"
    triggers: List[str] = Field(default_factory=list)
    rationale: str = ""
    content: str
    existing_content: Optional[str] = None
    existing_scope: Optional[SkillScope] = None


class ExtractSkillResult(BaseModel):
    has_value: bool
    summary: str
    proposals: List[SkillProposal] = Field(default_factory=list)


class ReviewHistoryEntry(BaseModel):
    id: str
    name: str
    title: str
    kind: ProposalKind
    scope: Optional[SkillScope] = None
    decision: Literal["accepted", "rejected"]
    timestamp: str


def _review_history_path(ws_mgr: WorkspaceManager, workspace: str) -> Path:
    return ws_mgr.get_scope_dir(workspace) / "skills" / "review-history.json"


def read_review_history(ws_mgr: WorkspaceManager, workspace: str) -> Dict[str, Any]:
    p = _review_history_path(ws_mgr, workspace)
    if not p.is_file():
        return {"accepted": [], "rejected": []}
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return {
            "accepted": data.get("accepted", []) if isinstance(data, dict) else [],
            "rejected": data.get("rejected", []) if isinstance(data, dict) else [],
        }
    except Exception:
        return {"accepted": [], "rejected": []}


def record_review_decision(
    ws_mgr: WorkspaceManager,
    workspace: str,
    entry: Dict[str, Any],
) -> Dict[str, Any]:
    store = read_review_history(ws_mgr, workspace)
    full_entry = {
        **entry,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
    name = entry.get("name", "")
    if entry.get("decision") == "accepted":
        store["accepted"] = [full_entry] + [e for e in store["accepted"] if e.get("name") != name]
        store["accepted"] = store["accepted"][:50]
        store["rejected"] = [e for e in store["rejected"] if e.get("name") != name]
    else:
        store["rejected"] = [full_entry] + [e for e in store["rejected"] if e.get("name") != name]
        store["rejected"] = store["rejected"][:20]

    p = _review_history_path(ws_mgr, workspace)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(store, indent=2), encoding="utf-8")
    return store


def _repair_llm_json(raw: str) -> str:
    """Escape raw newlines/tabs inside JSON string literals and strip trailing commas."""
    out: List[str] = []
    in_string = False
    escaped = False
    for ch in raw:
        if in_string:
            if escaped:
                out.append(ch)
                escaped = False
            elif ch == "\\":
                out.append(ch)
                escaped = True
            elif ch == '"':
                out.append(ch)
                in_string = False
            elif ch == "\n":
                out.append("\\n")
            elif ch == "\r":
                out.append("\\r")
            elif ch == "\t":
                out.append("\\t")
            else:
                out.append(ch)
        else:
            if ch == '"':
                in_string = True
            out.append(ch)
    repaired = "".join(out)
    return re.sub(r",\s*([}\]])", r"\1", repaired)


def parse_json_from_llm(raw: str) -> Dict[str, Any]:
    """Robustly parse JSON returned by an LLM (strips <think>, outer fences, repairs escapes)."""
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", raw, flags=re.IGNORECASE).strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*\r?\n", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\r?\n```\s*$", "", cleaned).strip()

    attempts = [cleaned]
    first = cleaned.find("{")
    last = cleaned.rfind("}")
    if first != -1 and last > first:
        sliced = cleaned[first : last + 1]
        if sliced != cleaned:
            attempts.append(sliced)

    for candidate in attempts:
        try:
            return json.loads(candidate)
        except Exception:
            try:
                return json.loads(_repair_llm_json(candidate))
            except Exception:
                continue
    raise ValueError("LLM did not return valid JSON for skill extraction.")


async def extract_skill_proposals(
    messages: List[ChatMessage],
    workspace: str,
    ws_mgr: WorkspaceManager,
    skill_mgr: SkillManager,
    user_hint: Optional[str] = None,
    provider_override: Optional[str] = None,
    model_override: Optional[str] = None,
    settings: Optional[AitermSettings] = None,
) -> ExtractSkillResult:
    """Analyze the current SSH session conversation and propose reusable skills or workspace rules."""
    if not messages:
        return ExtractSkillResult(
            has_value=False,
            summary="No conversation messages yet to analyze. Run a session first, then click Learn Skill.",
            proposals=[],
        )

    # Format redacted transcript
    parts: List[str] = []
    for msg in messages:
        text = PrivacyGuard.redact_credentials(msg.content).strip()
        if not text:
            continue
        if len(text) > 2500:
            text = text[:2500] + "\n...[truncated]"
        parts.append(f"[{msg.role.upper()}]\n{text}")
    transcript = "\n\n".join(parts)
    if len(transcript) > 16000:
        transcript = transcript[-16000:]

    existing = skill_mgr.list_skills(workspace)
    existing_map = {s.name.lower(): s for s in existing}
    existing_summary = "\n".join(
        f"- {s.name} ({s.scope}): {s.description or '(no description)'}" for s in existing
    )

    history = read_review_history(ws_mgr, workspace)
    rejected_summary = "\n".join(
        f"- {r.get('name')} ({r.get('title')}): rejected" for r in history.get("rejected", [])
    )

    system_prompt = f"""You are AI-Term's Skill & Rule Learning Reviewer.
Inspect the SSH terminal conversation transcript and decide if there is genuinely reusable operational knowledge worth saving as:
1. A new reusable Skill ("kind": "skill") -> complete SKILL.md with YAML frontmatter (name, description, triggers) and clear CLI steps, verification checks, and pitfalls.
2. An upgrade to an existing Skill ("kind": "update_skill") -> when the session uncovered improvements/fixes for an already installed skill (use its EXACT existing name).
3. A concise Workspace/Global Rule ("kind": "rule") -> short directive (<= 400 chars) to append to system_prompt.md.

RULES:
- Be selective: if the conversation is trivial or one-off, set "hasValue": false and "proposals": [].
- Never duplicate an already installed skill as a brand-new skill.
- Never suggest a previously rejected idea.
- Never include API keys, passwords, IPs with credentials, or private tokens.
- Recommend scope: "workspace" (specific to '{workspace}', e.g. Linux or Ruckus) or "global" (reusable across all workspaces).
- Propose at most 2 high-value items.
- For "skill" or "update_skill", "content" MUST be a complete SKILL.md starting with:
---
name: kebab-case-skill-name
description: Clear trigger-oriented description
triggers:
  - keyword1
  - keyword2
---

# Skill Title
...steps, commands, pitfalls...

Return ONLY valid JSON matching this schema:
{{
  "hasValue": true,
  "summary": "1-2 sentence summary",
  "proposals": [
    {{
      "kind": "skill" | "update_skill" | "rule",
      "name": "kebab-case-name",
      "title": "Human-readable title",
      "description": "Concise 1-sentence description",
      "recommendedScope": "workspace" | "global",
      "triggers": ["kw1", "kw2"],
      "rationale": "Why this is reusable",
      "content": "Full SKILL.md markdown OR concise rule text"
    }}
  ]
}}"""

    user_sections = [f"Active Workspace: {workspace}"]
    if existing_summary:
        user_sections.append(f"Already Installed Skills:\n{existing_summary}")
    if rejected_summary:
        user_sections.append(f"Previously Rejected Ideas (DO NOT PROPOSE):\n{rejected_summary}")
    if user_hint and user_hint.strip():
        user_sections.append(f"User Focus Hint:\n{user_hint.strip()}")
    user_sections.append(f"Conversation Transcript:\n{transcript}")

    conf = settings or get_settings()
    provider = get_provider(name=provider_override, model=model_override, settings=conf, validate=True)

    chunks: List[str] = []
    async for token in provider.stream_chat(
        [ChatMessage(role="user", content="\n\n".join(user_sections))],
        system_prompt=system_prompt,
    ):
        chunks.append(token)

    parsed = parse_json_from_llm("".join(chunks))
    raw_proposals = parsed.get("proposals", [])
    proposals: List[SkillProposal] = []

    for idx, p in enumerate(raw_proposals[:3]):
        if not isinstance(p, dict) or not p.get("name") or not p.get("content"):
            continue
        clean_name = re.sub(r"[^a-z0-9_-]+", "-", str(p["name"]).strip().lower()).strip("-") or f"skill-{idx}"
        existing_meta = existing_map.get(clean_name)
        kind_raw = str(p.get("kind", "skill"))
        if kind_raw == "rule":
            kind: ProposalKind = "rule"
        elif kind_raw == "update_skill" or existing_meta is not None:
            kind = "update_skill"
        else:
            kind = "skill"

        existing_content = None
        existing_scope: Optional[SkillScope] = None
        if kind == "update_skill":
            fetched = skill_mgr.get_skill_content(clean_name, workspace)
            if fetched:
                existing_content = fetched
                existing_scope = existing_meta.scope if existing_meta else "workspace"
            else:
                kind = "skill"

        rec_scope_raw = str(p.get("recommendedScope", "workspace")).lower()
        scope: SkillScope = existing_scope or ("global" if rec_scope_raw == "global" or workspace == "global" else "workspace")
        proposals.append(
            SkillProposal(
                id=f"prop-{int(time.time() * 1000)}-{idx}",
                kind=kind,
                name=clean_name,
                title=str(p.get("title") or clean_name).strip(),
                description=str(p.get("description") or "").strip(),
                recommended_scope=scope,
                triggers=[str(t).strip() for t in (p.get("triggers") or []) if str(t).strip()],
                rationale=str(p.get("rationale") or "").strip(),
                content=str(p["content"]).strip(),
                existing_content=existing_content,
                existing_scope=existing_scope,
            )
        )

    return ExtractSkillResult(
        has_value=bool(parsed.get("hasValue")) and len(proposals) > 0,
        summary=str(parsed.get("summary") or ("Extracted reusable skill proposal(s)." if proposals else "No reusable skill found in this conversation.")),
        proposals=proposals,
    )
