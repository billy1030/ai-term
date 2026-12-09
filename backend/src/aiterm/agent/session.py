"""Screen-aware AI chat & autonomous multi-step agent loop for SSH sessions."""

import asyncio
import json
import re
import time
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional

from aiterm.config.settings import AitermSettings, get_default_state_dir, get_settings
from aiterm.mcp.manager import ScopedMCPManager, extract_mcp_calls
from aiterm.privacy.guard import PrivacyGuard
from aiterm.providers.base import BaseProvider, ChatMessage, LLMUsage
from aiterm.providers.factory import get_provider
from aiterm.providers.prompts import SYSTEM_PROMPT_SSH_AGENT
from aiterm.providers.schema import extract_bash_commands, extract_plan
from aiterm.safety.classifier import RiskLevel, classify_risk
from aiterm.skills.manager import SkillManager
from aiterm.skills.web_tools import (
    extract_fetch_urls,
    extract_web_search_queries,
    web_fetch,
    web_search,
)
from aiterm.ssh.session import SSHSession
from aiterm.storage.history import CommandHistoryStore
from aiterm.workspaces.manager import WorkspaceManager

EventSender = Callable[[Dict[str, Any]], Awaitable[None]]


class ApprovalDecision:
    def __init__(
        self,
        action: str,
        command: Optional[str] = None,
        target_session_id: Optional[str] = None,
    ) -> None:
        self.action = action  # run | run_all | insert | cancel
        self.command = command
        self.target_session_id = target_session_id


class AgentSession:
    """Manages per-SSH-tab AI conversation and multi-step execution loop."""

    def __init__(
        self,
        session_id: str,
        settings: Optional[AitermSettings] = None,
        history_store: Optional[CommandHistoryStore] = None,
        workspace_manager: Optional[WorkspaceManager] = None,
        skill_manager: Optional[SkillManager] = None,
        mcp_manager: Optional[ScopedMCPManager] = None,
        host_key: Optional[str] = None,
    ) -> None:
        self.session_id = session_id
        self.host_key = host_key
        self.settings = settings or get_settings()
        self.history_store = history_store
        self.workspace_manager = workspace_manager
        self.skill_manager = skill_manager
        self.mcp_manager = mcp_manager
        self.messages: List[ChatMessage] = []
        self._pending_approvals: Dict[str, asyncio.Future[ApprovalDecision]] = {}
        self._cancel_requested = False
        self._running_command = False
        self._running_session: Optional[SSHSession] = None
        self.session_stats: Dict[str, Any] = {
            "turns": 0,
            "input_tokens": 0,
            "output_tokens": 0,
            "total_tokens": 0,
            "cache_read_tokens": 0,
            "cache_write_tokens": 0,
            "reasoning_tokens": 0,
        }
        self._load_messages()

    def _chat_file_path(self) -> Optional[Path]:
        if not self.host_key:
            return None
        safe = re.sub(r"[^a-zA-Z0-9._-]+", "_", self.host_key).strip("_") or "default"
        return get_default_state_dir() / "chats" / f"{safe}.json"

    def _load_messages(self) -> None:
        path = self._chat_file_path()
        if not path or not path.is_file():
            return
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                self.messages = [
                    ChatMessage(role=str(m["role"]), content=str(m["content"]))
                    for m in raw[-40:]
                    if isinstance(m, dict) and "role" in m and "content" in m
                ]
        except Exception:
            pass

    def _save_messages(self) -> None:
        path = self._chat_file_path()
        if not path:
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            data = [{"role": m.role, "content": m.content} for m in self.messages[-40:]]
            path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass

    def clear(self) -> None:
        self.messages.clear()
        self.session_stats = {
            "turns": 0,
            "input_tokens": 0,
            "output_tokens": 0,
            "total_tokens": 0,
            "cache_read_tokens": 0,
            "cache_write_tokens": 0,
            "reasoning_tokens": 0,
        }
        path = self._chat_file_path()
        if path and path.is_file():
            try:
                path.unlink()
            except Exception:
                pass

    async def compact(
        self,
        send_event: EventSender,
        provider_override: Optional[str] = None,
        model_override: Optional[str] = None,
    ) -> None:
        """Summarize and compress conversation history to save context tokens."""
        self.settings = get_settings()
        if len(self.messages) <= 2:
            await send_event(
                {
                    "type": "status",
                    "message": "Conversation is already compact (<= 2 messages).",
                }
            )
            return

        before_msgs = len(self.messages)
        before_chars = sum(len(m.content) for m in self.messages)
        before_est_tok = max(1, before_chars // 4)

        await send_event(
            {
                "type": "status",
                "message": f"Compacting {before_msgs} messages (~{before_est_tok:,} tokens)...",
            }
        )

        transcript_parts: List[str] = []
        for m in self.messages:
            transcript_parts.append(f"[{m.role.upper()}]\n{m.content[:2500]}")
        transcript = "\n\n".join(transcript_parts)[-28000:]

        compact_prompt = (
            "You are compacting an SSH operations chat history into a concise working memory. "
            "Preserve ONLY actionable facts needed to continue seamlessly: "
            "1) Hosts/IPs/devices involved, 2) Key findings & errors, 3) Exact config/commands already applied, "
            "4) Pending tasks or next steps. Keep it short, structured with bullets, and under 350 words."
        )
        compact_messages = [
            ChatMessage(
                role="user",
                content=f"Compact the following conversation history:\n\n{transcript}",
            )
        ]

        provider = self._resolve_provider(provider_override, model_override)
        chunks: List[str] = []
        try:
            async for token in provider.stream_chat(compact_messages, system_prompt=compact_prompt):
                chunks.append(token)
        except Exception as primary_exc:
            fb_name = self.settings.general.fallback_provider
            if fb_name and fb_name.lower() != provider.name.lower():
                fb_provider = get_provider(
                    name=fb_name,
                    model=self.settings.general.fallback_model,
                    settings=self.settings,
                    validate=True,
                )
                async for token in fb_provider.stream_chat(compact_messages, system_prompt=compact_prompt):
                    chunks.append(token)
            else:
                await send_event({"type": "error", "message": f"Compact failed: {primary_exc}"})
                return

        summary = "".join(chunks).strip()
        if not summary:
            await send_event({"type": "error", "message": "Compact produced an empty summary."})
            return

        self.messages = [
            ChatMessage(
                role="user",
                content=f"[Compacted Conversation Summary]\n{summary}",
            ),
            ChatMessage(
                role="assistant",
                content="Understood. I have the compacted session context and am ready to continue.",
            ),
        ]
        self._save_messages()

        after_est_tok = max(1, sum(len(m.content) for m in self.messages) // 4)
        await send_event(
            {
                "type": "compacted",
                "summary": summary,
                "before_messages": before_msgs,
                "after_messages": len(self.messages),
                "before_est_tokens": before_est_tok,
                "after_est_tokens": after_est_tok,
            }
        )

    def import_markdown(self, markdown_text: str, filename: str = "imported.md") -> List[Dict[str, str]]:
        """Parse an exported AI-Term Markdown transcript (or any .md context) into conversation memory."""
        raw = PrivacyGuard.redact_credentials(markdown_text.strip())
        if not raw:
            return []

        # Match AI-Term exported headers: "### #1 — You" / "### #2 — AI Assistant"
        header_re = re.compile(
            r"^###\s+#\d+\s+[—-]\s+(You|AI Assistant)\s*$",
            flags=re.MULTILINE | re.IGNORECASE,
        )
        matches = list(header_re.finditer(raw))
        imported_msgs: List[ChatMessage] = []

        if matches:
            for i, m in enumerate(matches):
                role_str = m.group(1).strip().lower()
                role = "user" if role_str == "you" else "assistant"
                start = m.end()
                end = matches[i + 1].start() if i + 1 < len(matches) else len(raw)
                body = raw[start:end].strip()
                # Strip trailing LLM stats quote lines if present
                body = re.sub(r"\n?>\s*\*LLM Stats:\*[^\n]*$", "", body).strip()
                if body:
                    imported_msgs.append(ChatMessage(role=role, content=body[:12000]))
        else:
            # Generic Markdown document — load as working context so user can continue seamlessly
            imported_msgs.append(
                ChatMessage(
                    role="user",
                    content=f"[Imported Markdown: {filename}]\n\n{raw[:20000]}",
                )
            )
            imported_msgs.append(
                ChatMessage(
                    role="assistant",
                    content=f"Loaded `{filename}` into session context. What would you like to do next?",
                )
            )

        self.messages = imported_msgs[-40:]
        self._save_messages()
        return [{"role": m.role, "content": m.content} for m in self.messages]

    def request_stop(self) -> None:
        self._cancel_requested = True
        for fut in list(self._pending_approvals.values()):
            if not fut.done():
                fut.set_result(ApprovalDecision("cancel"))

    def resolve_approval(
        self,
        proposal_id: str,
        action: str,
        command: Optional[str] = None,
        target_session_id: Optional[str] = None,
    ) -> bool:
        fut = self._pending_approvals.get(proposal_id)
        if fut and not fut.done():
            fut.set_result(
                ApprovalDecision(
                    action=action,
                    command=command,
                    target_session_id=target_session_id,
                )
            )
            return True
        return False

    @staticmethod
    def _resolve_target_session(
        target_hint: Optional[str],
        primary: SSHSession,
        all_sessions: List[SSHSession],
    ) -> SSHSession:
        if not target_hint or len(all_sessions) <= 1:
            return primary
        needle = target_hint.strip().lower()
        for s in all_sessions:
            if needle in (
                s.name.lower(),
                s.host.lower(),
                s.session_id.lower(),
                f"{s.username}@{s.host}".lower(),
            ):
                return s
        # Partial match on tab name if unambiguous
        matches = [s for s in all_sessions if needle in s.name.lower()]
        if len(matches) == 1:
            return matches[0]
        return primary

    async def _build_system_prompt(
        self,
        ssh_session: SSHSession,
        workspace: str = "global",
        user_message: str = "",
        linked_sessions: Optional[List[SSHSession]] = None,
    ) -> str:
        base = SYSTEM_PROMPT_SSH_AGENT
        if self.settings.general.system_prompt:
            base += f"\n\nADDITIONAL CONFIG INSTRUCTIONS:\n{self.settings.general.system_prompt}"
        if self.workspace_manager:
            ws_prompt = self.workspace_manager.build_combined_system_prompt(workspace)
            if ws_prompt:
                base += f"\n\n{ws_prompt}"
        if self.skill_manager:
            skills_block = self.skill_manager.build_skills_prompt(workspace, user_message)
            if skills_block:
                base += f"\n\n{skills_block}"
        if self.mcp_manager:
            try:
                tools = await self.mcp_manager.discover_tools(workspace)
                mcp_block = self.mcp_manager.format_mcp_prompt(tools)
                if mcp_block:
                    base += f"\n\n{mcp_block}"
            except Exception:
                pass
        base += (
            f"\n\nACTIVE WORKSPACE: {workspace}"
            f"\nPRIMARY SSH TARGET: {ssh_session.username}@{ssh_session.host}:{ssh_session.port} (tab: {ssh_session.name})"
        )
        all_targets = [ssh_session] + [
            s for s in (linked_sessions or []) if s.session_id != ssh_session.session_id
        ]
        if len(all_targets) > 1:
            lines = [
                "\n\nMULTI-HOST MODE ENABLED — LINKED SSH TARGETS:",
                "You can inspect screens from ALL linked hosts below and target commands to ANY of them.",
                "To target a specific host, ALWAYS put `host=<tab_name>` on the bash code fence line, e.g.:",
                '  ```bash host=' + all_targets[0].name,
                '  ```bash host=' + all_targets[1].name,
                "If `host=` is omitted, the command runs on the primary host.",
                "Connected hosts:",
            ]
            for idx, s in enumerate(all_targets):
                role = "primary" if idx == 0 else "linked"
                status = "connected" if s.connected else "disconnected"
                lines.append(
                    f"- **{s.name}** ({role}, {status}): `{s.username}@{s.host}:{s.port}`"
                )
            base += "\n".join(lines)
        return base

    def _resolve_provider(
        self, provider_override: Optional[str], model_override: Optional[str]
    ) -> BaseProvider:
        return get_provider(
            name=provider_override,
            model=model_override,
            settings=self.settings,
            validate=True,
        )

    async def _stream_with_fallback(
        self,
        provider_override: Optional[str],
        model_override: Optional[str],
        system_prompt: str,
        send_event: EventSender,
    ) -> tuple[str, str, str, Optional[LLMUsage], float, float]:
        provider = self._resolve_provider(provider_override, model_override)

        async def _consume(p: BaseProvider) -> tuple[str, str, str, Optional[LLMUsage], float, float]:
            chunks: List[str] = []
            t0 = time.perf_counter()
            ttft_ms: Optional[float] = None
            async for token in p.stream_chat(self.messages, system_prompt=system_prompt):
                if self._cancel_requested:
                    break
                if ttft_ms is None and token:
                    ttft_ms = (time.perf_counter() - t0) * 1000.0
                chunks.append(token)
                await send_event({"type": "token", "text": token})
            dur = max(0.001, time.perf_counter() - t0)
            return ("".join(chunks), p.name, p.model, p.last_usage, ttft_ms or 0.0, dur)

        try:
            return await _consume(provider)
        except Exception as primary_exc:
            fb_name = self.settings.general.fallback_provider
            if fb_name and fb_name.lower() != provider.name.lower():
                await send_event(
                    {
                        "type": "status",
                        "message": f"Primary provider '{provider.name}' failed ({primary_exc}). Falling back to '{fb_name}'...",
                    }
                )
                fb_provider = get_provider(
                    name=fb_name,
                    model=self.settings.general.fallback_model,
                    settings=self.settings,
                    validate=True,
                )
                return await _consume(fb_provider)
            raise

    async def run_turn(
        self,
        user_message: str,
        ssh_session: SSHSession,
        send_event: EventSender,
        auto_approve_safe: Optional[bool] = None,
        auto_approve_mode: Optional[str] = None,
        provider_override: Optional[str] = None,
        model_override: Optional[str] = None,
        include_screen: bool = True,
        workspace: str = "global",
        linked_sessions: Optional[List[SSHSession]] = None,
    ) -> None:
        self._cancel_requested = False
        self.settings = get_settings()
        started_at = time.perf_counter()
        auto_safe = (
            self.settings.general.auto_approve_safe
            if auto_approve_safe is None
            else auto_approve_safe
        )
        run_mode = (auto_approve_mode or ("safe" if auto_safe else "ask")).strip().lower()
        if run_mode not in ("ask", "safe", "mutating", "full"):
            run_mode = "safe" if auto_safe else "ask"
        approve_all_for_request = run_mode == "full"

        all_sessions: List[SSHSession] = [ssh_session] + [
            s for s in (linked_sessions or []) if s.session_id != ssh_session.session_id
        ]
        is_multi_host = len(all_sessions) > 1

        # Attach live SSH screen snapshot(s) so AI sees what is currently on screen
        screen_parts: List[str] = []
        if include_screen:
            per_host_lines = 120 if not is_multi_host else max(45, 140 // len(all_sessions))
            for s in all_sessions:
                snapshot = s.screen.get_ai_snapshot(
                    max_total_lines=per_host_lines, redact=True
                )
                if snapshot:
                    if is_multi_host:
                        screen_parts.append(
                            f'<terminal_screen untrusted="true" host="{s.name}" target="{s.username}@{s.host}">\n'
                            f"{snapshot}\n"
                            f"</terminal_screen>"
                        )
                    else:
                        screen_parts.append(
                            f'<terminal_screen untrusted="true">\n{snapshot}\n</terminal_screen>'
                        )
        screen_block = ("\n\n" + "\n\n".join(screen_parts)) if screen_parts else ""

        prompt_content = PrivacyGuard.redact_credentials(user_message) + screen_block
        self.messages.append(ChatMessage(role="user", content=prompt_content))

        # Keep conversation window bounded
        if len(self.messages) > 40:
            self.messages = self.messages[-40:]

        system_prompt = await self._build_system_prompt(
            ssh_session,
            workspace=workspace,
            user_message=user_message,
            linked_sessions=linked_sessions,
        )
        max_steps = self.settings.general.max_agent_steps
        steps = 0
        used_provider = provider_override or self.settings.general.default_provider
        used_model = model_override or self.settings.general.model
        turn_in = 0
        turn_out = 0
        turn_total = 0
        turn_cache_read = 0
        turn_cache_write = 0
        turn_reasoning = 0
        turn_estimated = False
        first_ttft_ms = 0.0
        total_llm_seconds = 0.0

        try:
            while steps < max_steps and not self._cancel_requested:
                steps += 1
                await send_event({"type": "assistant_start", "step": steps})

                (
                    full_reply,
                    used_provider,
                    used_model,
                    step_usage,
                    step_ttft_ms,
                    step_llm_sec,
                ) = await self._stream_with_fallback(
                    provider_override=provider_override,
                    model_override=model_override,
                    system_prompt=system_prompt,
                    send_event=send_event,
                )
                if steps == 1:
                    first_ttft_ms = step_ttft_ms
                total_llm_seconds += step_llm_sec
                if step_usage is not None:
                    turn_in += step_usage.input_tokens
                    turn_out += step_usage.output_tokens
                    turn_total += step_usage.total_tokens or (step_usage.input_tokens + step_usage.output_tokens)
                    turn_cache_read += step_usage.cache_read_tokens
                    turn_cache_write += step_usage.cache_write_tokens
                    turn_reasoning += step_usage.reasoning_tokens
                    if step_usage.estimated:
                        turn_estimated = True

                self.messages.append(ChatMessage(role="assistant", content=full_reply))
                await send_event({"type": "assistant_end", "step": steps, "content": full_reply})

                # Parse <plan> if present
                plan_items = extract_plan(full_reply)
                if plan_items:
                    await send_event(
                        {"type": "plan", "items": [item.model_dump() for item in plan_items]}
                    )

                if self._cancel_requested:
                    break

                # Execute any built-in local workstation web tools (<web_search>, <fetch_url>) & MCP calls
                tool_feedback_parts: List[str] = []

                for query in extract_web_search_queries(full_reply)[:2]:
                    await send_event({"type": "status", "message": f"Searching web: {query}"})
                    results_txt = await web_search(query)
                    tool_feedback_parts.append(
                        f'<web_search_results untrusted="true" query="{query}">\n{results_txt}\n</web_search_results>'
                    )

                for target_url in extract_fetch_urls(full_reply)[:2]:
                    await send_event({"type": "status", "message": f"Fetching URL: {target_url}"})
                    page_txt = await web_fetch(target_url)
                    tool_feedback_parts.append(
                        f'<web_content untrusted="true" url="{target_url}">\n{page_txt}\n</web_content>'
                    )

                mcp_calls = extract_mcp_calls(full_reply) if self.mcp_manager else []
                if mcp_calls and self.mcp_manager:
                    for server_name, tool_name, tool_args in mcp_calls[:2]:
                        await send_event(
                            {
                                "type": "status",
                                "message": f"Calling MCP tool {server_name}.{tool_name}...",
                            }
                        )
                        try:
                            mcp_out = await self.mcp_manager.call_tool(
                                workspace, server_name, tool_name, tool_args
                            )
                            mcp_out = PrivacyGuard.redact_credentials(mcp_out[:12000])
                        except Exception as mcp_exc:
                            mcp_out = f"MCP call error: {mcp_exc}"
                        tool_feedback_parts.append(
                            f'<mcp_output untrusted="true" server="{server_name}" tool="{tool_name}">\n{mcp_out}\n</mcp_output>'
                        )

                if tool_feedback_parts:
                    self.messages.append(
                        ChatMessage(role="user", content="\n\n".join(tool_feedback_parts))
                    )
                    continue

                # Extract executable ```bash command proposals
                proposals = extract_bash_commands(full_reply)
                if not proposals:
                    # Final summary / answer — no further commands to run
                    break

                # Execute proposed command(s). When Run All is active, run every proposal in
                # this reply and all subsequent steps of this request without asking again.
                batch_feedbacks: List[str] = []
                stop_turn = False
                for idx, proposal in enumerate(proposals):
                    if self._cancel_requested:
                        stop_turn = True
                        break
                    # When not in auto-batch mode, keep 1 verified proposal per turn
                    if idx > 0 and not approve_all_for_request and run_mode == "ask":
                        break

                    target_session = self._resolve_target_session(
                        proposal.target_host, ssh_session, all_sessions
                    )
                    risk_level = classify_risk(proposal.command, proposal.risk_tier)
                    proposal_id = uuid.uuid4().hex[:10]

                    should_auto_run = (
                        approve_all_for_request
                        or (run_mode == "safe" and risk_level == RiskLevel.SAFE)
                        or (run_mode == "mutating" and risk_level != RiskLevel.HIGH_RISK)
                    )

                    await send_event(
                        {
                            "type": "proposal",
                            "proposal_id": proposal_id,
                            "command": proposal.command,
                            "purpose": proposal.purpose,
                            "risk_tier": risk_level.value,
                            "requires_sudo": proposal.requires_sudo,
                            "auto_approved": should_auto_run,
                            "target_session_id": target_session.session_id,
                            "target_host": target_session.name,
                        }
                    )

                    cmd_to_run = proposal.command
                    if not should_auto_run:
                        loop = asyncio.get_running_loop()
                        fut: asyncio.Future[ApprovalDecision] = loop.create_future()
                        self._pending_approvals[proposal_id] = fut
                        try:
                            decision = await fut
                        finally:
                            self._pending_approvals.pop(proposal_id, None)

                        if decision.action == "cancel":
                            await send_event(
                                {"type": "proposal_resolved", "proposal_id": proposal_id, "action": "cancelled"}
                            )
                            self.messages.append(
                                ChatMessage(
                                    role="user",
                                    content="[User cancelled command execution. Stop and await further instructions.]",
                                )
                            )
                            stop_turn = True
                            break

                        if decision.command and decision.command.strip():
                            cmd_to_run = decision.command.strip()

                        if decision.target_session_id:
                            target_session = self._resolve_target_session(
                                decision.target_session_id, target_session, all_sessions
                            )

                        if decision.action == "insert":
                            # Insert into target terminal without pressing Enter
                            target_session.write(cmd_to_run)
                            await send_event(
                                {"type": "proposal_resolved", "proposal_id": proposal_id, "action": "inserted"}
                            )
                            stop_turn = True
                            break

                        if decision.action == "run_all":
                            approve_all_for_request = True
                            await send_event(
                                {
                                    "type": "status",
                                    "message": "Run All enabled — executing remaining commands for this request automatically.",
                                }
                            )

                    # Execute command directly on the target live SSH terminal!
                    final_risk = classify_risk(cmd_to_run).value
                    await send_event(
                        {
                            "type": "command_running",
                            "proposal_id": proposal_id,
                            "command": cmd_to_run,
                            "target_session_id": target_session.session_id,
                            "target_host": target_session.name,
                        }
                    )

                    self._running_command = True
                    self._running_session = target_session
                    try:
                        output, exit_code = await target_session.run_command_and_capture(
                            cmd_to_run,
                            timeout=self.settings.execution.timeout_seconds,
                        )
                    finally:
                        self._running_command = False
                        self._running_session = None

                    if self.history_store:
                        try:
                            self.history_store.record(
                                session_id=target_session.session_id,
                                host=f"{target_session.username}@{target_session.host}:{target_session.port}",
                                command=cmd_to_run,
                                risk_tier=final_risk,
                                exit_code=exit_code,
                                output=output,
                            )
                        except Exception:
                            pass

                    await send_event(
                        {
                            "type": "command_result",
                            "proposal_id": proposal_id,
                            "command": cmd_to_run,
                            "exit_code": exit_code,
                            "output": output,
                            "target_session_id": target_session.session_id,
                            "target_host": target_session.name,
                        }
                    )

                    host_attr = f' host="{target_session.name}"' if is_multi_host else ""
                    batch_feedbacks.append(
                        f'<command_output untrusted="true"{host_attr} exit_code="{exit_code}">\n'
                        f"{output or '(no output)'}\n"
                        f"</command_output>"
                    )

                if stop_turn:
                    break

                if batch_feedbacks:
                    self.messages.append(
                        ChatMessage(role="user", content="\n\n".join(batch_feedbacks))
                    )

            elapsed = time.perf_counter() - started_at
            self.session_stats["turns"] += 1
            self.session_stats["input_tokens"] += turn_in
            self.session_stats["output_tokens"] += turn_out
            self.session_stats["total_tokens"] += turn_total
            self.session_stats["cache_read_tokens"] += turn_cache_read
            self.session_stats["cache_write_tokens"] += turn_cache_write
            self.session_stats["reasoning_tokens"] += turn_reasoning

            tok_per_sec = round(turn_out / total_llm_seconds, 1) if total_llm_seconds > 0 and turn_out > 0 else 0.0
            cache_hit_pct = round((turn_cache_read / turn_in) * 100.0, 1) if turn_in > 0 and turn_cache_read > 0 else 0.0

            self._save_messages()
            await send_event(
                {
                    "type": "turn_done",
                    "steps": steps,
                    "elapsed_seconds": round(elapsed, 2),
                    "provider": used_provider,
                    "model": used_model,
                    "usage": {
                        "input_tokens": turn_in,
                        "output_tokens": turn_out,
                        "total_tokens": turn_total,
                        "cache_read_tokens": turn_cache_read,
                        "cache_write_tokens": turn_cache_write,
                        "reasoning_tokens": turn_reasoning,
                        "cache_hit_pct": cache_hit_pct,
                        "ttft_ms": round(first_ttft_ms),
                        "tok_per_sec": tok_per_sec,
                        "estimated": turn_estimated,
                    },
                    "session_usage": dict(self.session_stats),
                }
            )
        except asyncio.CancelledError:
            self._save_messages()
            await send_event({"type": "stopped", "message": "Stopped by user."})
        except Exception as exc:
            self._save_messages()
            await send_event({"type": "error", "message": str(exc)})
