"""Command proposal extraction and <plan> parser."""

import re
from typing import List, Literal, Optional
from pydantic import BaseModel, Field

from aiterm.safety.classifier import classify_risk


class CommandProposal(BaseModel):
    """Executable shell command extracted from AI response."""

    command: str = Field(..., description="Exact shell command to execute on the SSH terminal")
    purpose: str = Field(default="Execute command", description="Short description of intent")
    risk_tier: Literal["safe", "mutating", "high_risk"] = Field(default="mutating")
    requires_sudo: bool = Field(default=False)
    target_host: Optional[str] = Field(
        default=None,
        description="Optional target host/tab name when operating across multiple linked SSH sessions",
    )


class PlanItem(BaseModel):
    status: Literal["pending", "in_progress", "done", "failed"]
    text: str


def extract_bash_commands(text: str) -> List[CommandProposal]:
    """Extract all executable ```bash / ```sh / ```shell code blocks from AI output.

    Supports optional host targeting on the fence line:
      ```bash host=PaloAlto
      ```bash host="Huawei-FW"
      ```bash @Huawei-FW
    """
    proposals: List[CommandProposal] = []
    # Strip <think>...</think> blocks before scanning for executable commands
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE)
    pattern = re.compile(
        r'```(?:bash|sh|zsh|shell)(?:[ \t]+(?:host=|@)?(?:"([^"\n]+)"|\'([^\'\n]+)\'|([^\s`]+)))?[ \t]*\r?\n([\s\S]*?)\r?\n```',
        re.IGNORECASE,
    )
    for match in pattern.finditer(cleaned):
        raw_target = match.group(1) or match.group(2) or match.group(3)
        target_host = raw_target.strip() if raw_target else None
        cmd = match.group(4).strip()
        if not cmd:
            continue
        # Use preceding non-empty line as purpose if available
        before = cleaned[: match.start()].strip().splitlines()
        purpose = "Run on SSH terminal"
        for line in reversed(before):
            stripped = line.strip().lstrip("#-* ").strip()
            if stripped and not stripped.startswith("<") and not stripped.startswith("```"):
                purpose = stripped[:140]
                break
        risk = classify_risk(cmd).value
        proposals.append(
            CommandProposal(
                command=cmd,
                purpose=purpose,
                risk_tier=risk,
                requires_sudo=cmd.lstrip().startswith("sudo ") or " sudo " in cmd,
                target_host=target_host,
            )
        )
    return proposals


def extract_plan(text: str) -> List[PlanItem]:
    """Extract the latest <plan> checklist from AI output."""
    matches = re.findall(r"<plan>([\s\S]*?)</plan>", text, flags=re.IGNORECASE)
    if not matches:
        return []
    block = matches[-1]
    items: List[PlanItem] = []
    status_map = {" ": "pending", "~": "in_progress", "x": "done", "X": "done", "!": "failed"}
    for line in block.splitlines():
        m = re.match(r"^\s*[-*]\s*\[([ ~xX!])\]\s*(.+)$", line)
        if m:
            items.append(PlanItem(status=status_map[m.group(1)], text=m.group(2).strip()))
    return items
