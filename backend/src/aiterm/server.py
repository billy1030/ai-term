"""FastAPI backend server for AI SSH Terminal (Tauri sidecar / local API)."""

import asyncio
import json
import shutil
import zipfile
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from pydantic import BaseModel

from aiterm.agent.session import AgentSession
from aiterm.config.settings import (
    ProviderConfig,
    delete_provider_in_config,
    get_default_config_dir,
    get_default_config_path,
    get_settings,
    mask_api_key,
    read_raw_config_toml,
    update_general_in_config,
    upsert_provider_in_config,
)
from aiterm.mcp.manager import MCPScope, ScopedMCPManager
from aiterm.providers.factory import get_provider
from aiterm.skills.extractor import (
    extract_skill_proposals,
    read_review_history,
    record_review_decision,
)
from aiterm.skills.manager import SkillManager, SkillScope
from aiterm.ssh.hosts import HostManager, HostProfile
from aiterm.ssh.session import ConnectRequest, SSHSessionManager
from aiterm.storage.history import CommandHistoryStore
from aiterm.workspaces.manager import WorkspaceManager

ssh_manager = SSHSessionManager()
host_manager = HostManager()
history_store = CommandHistoryStore()
workspace_manager = WorkspaceManager()
skill_manager = SkillManager(workspace_manager)
mcp_manager = ScopedMCPManager(workspace_manager)
agent_sessions: Dict[str, AgentSession] = {}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    yield
    await mcp_manager.close_all()
    await ssh_manager.close_all()


app = FastAPI(title="AI SSH Terminal Backend", version="0.1.1", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _get_or_create_agent(session_id: str) -> AgentSession:
    if session_id not in agent_sessions:
        sess = ssh_manager.get(session_id)
        host_key = f"{sess.username}@{sess.host}:{sess.port}" if sess else None
        agent_sessions[session_id] = AgentSession(
            session_id=session_id,
            settings=get_settings(),
            history_store=history_store,
            workspace_manager=workspace_manager,
            skill_manager=skill_manager,
            mcp_manager=mcp_manager,
            host_key=host_key,
        )
    return agent_sessions[session_id]


# ---------------------------------------------------------------------------
# Health & Settings
# ---------------------------------------------------------------------------


@app.get("/api/health")
async def health() -> Dict[str, Any]:
    return {"status": "ok", "sessions": len(ssh_manager.list_sessions())}


def _refresh_agent_settings() -> None:
    fresh = get_settings()
    for agent in agent_sessions.values():
        agent.settings = fresh


def _build_settings_payload() -> Dict[str, Any]:
    settings = get_settings()
    raw_toml = read_raw_config_toml()
    raw_providers = raw_toml.get("providers") if isinstance(raw_toml.get("providers"), dict) else {}

    active_provider = settings.general.default_provider
    fallback_provider = settings.general.fallback_provider
    provider_cfg = settings.providers.get_provider_config(active_provider)
    resolved_model = provider_cfg.model or settings.general.model
    configured = settings.providers.list_configured_providers(
        default_provider=active_provider,
        fallback_provider=fallback_provider,
    )
    provider_models: Dict[str, str] = {}
    provider_configs: Dict[str, Dict[str, Any]] = {}
    for p in configured:
        pcfg = settings.providers.get_provider_config(p)
        if pcfg.model:
            pmodel = pcfg.model
        elif fallback_provider and p == fallback_provider.lower() and settings.general.fallback_model:
            pmodel = settings.general.fallback_model
        elif p == active_provider.lower():
            pmodel = settings.general.model
        else:
            pmodel = ""
        provider_models[p] = pmodel

        raw_entry = raw_providers.get(p) if isinstance(raw_providers.get(p), dict) else {}
        config_key = str(raw_entry.get("api_key") or "").strip() if raw_entry else ""
        resolved_key = (pcfg.api_key or "").strip()
        if config_key:
            key_source = "config"
        elif resolved_key:
            key_source = "env"
        else:
            key_source = "none"

        provider_configs[p] = {
            "name": p,
            "base_url": pcfg.base_url or "",
            "model": pmodel,
            "has_api_key": bool(resolved_key),
            "api_key_masked": mask_api_key(resolved_key),
            "api_key_source": key_source,
            "in_config_file": p in raw_providers,
        }

    return {
        "config_path": str(get_default_config_path()),
        "default_provider": active_provider,
        "model": resolved_model,
        "auto_approve_safe": settings.general.auto_approve_safe,
        "max_agent_steps": settings.general.max_agent_steps,
        "fallback_provider": fallback_provider,
        "fallback_model": settings.general.fallback_model,
        "providers": configured,
        "provider_models": provider_models,
        "provider_configs": provider_configs,
    }


@app.get("/api/settings")
async def read_settings() -> Dict[str, Any]:
    return _build_settings_payload()


class ProviderUpsertRequest(BaseModel):
    name: str
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    clear_api_key: bool = False
    model: Optional[str] = None
    set_as_default: bool = False
    set_as_fallback: bool = False


class GeneralSettingsRequest(BaseModel):
    default_provider: Optional[str] = None
    model: Optional[str] = None
    fallback_provider: Optional[str] = None
    clear_fallback: bool = False
    max_agent_steps: Optional[int] = None
    auto_approve_safe: Optional[bool] = None


@app.post("/api/settings/provider")
async def save_provider_settings(req: ProviderUpsertRequest) -> Dict[str, Any]:
    try:
        saved_path = upsert_provider_in_config(
            name=req.name,
            base_url=req.base_url,
            api_key=req.api_key,
            clear_api_key=req.clear_api_key,
            model=req.model,
            set_as_default=req.set_as_default,
            set_as_fallback=req.set_as_fallback,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    _refresh_agent_settings()
    payload = _build_settings_payload()
    payload["saved_path"] = str(saved_path)
    return payload


@app.delete("/api/settings/provider/{name}")
async def remove_provider_settings(name: str) -> Dict[str, Any]:
    try:
        removed, saved_path = delete_provider_in_config(name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    _refresh_agent_settings()
    payload = _build_settings_payload()
    payload["deleted"] = removed
    payload["saved_path"] = str(saved_path)
    return payload


@app.post("/api/settings/general")
async def save_general_settings(req: GeneralSettingsRequest) -> Dict[str, Any]:
    try:
        saved_path = update_general_in_config(
            default_provider=req.default_provider,
            model=req.model,
            fallback_provider=req.fallback_provider,
            clear_fallback=req.clear_fallback,
            max_agent_steps=req.max_agent_steps,
            auto_approve_safe=req.auto_approve_safe,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    _refresh_agent_settings()
    payload = _build_settings_payload()
    payload["saved_path"] = str(saved_path)
    return payload


class ProviderTestRequest(BaseModel):
    provider: Optional[str] = None
    model: Optional[str] = None
    base_url: Optional[str] = None
    api_key: Optional[str] = None


@app.post("/api/settings/test")
async def test_provider(req: ProviderTestRequest) -> Dict[str, Any]:
    settings = get_settings()
    try:
        target_name = (req.provider or settings.general.default_provider).strip().lower()
        if req.base_url is not None or (req.api_key is not None and req.api_key.strip()):
            existing_cfg = settings.providers.get_provider_config(target_name)
            override_cfg = ProviderConfig(
                api_key=(req.api_key.strip() if req.api_key and req.api_key.strip() else existing_cfg.api_key),
                base_url=(req.base_url.strip() if req.base_url is not None and req.base_url.strip() else existing_cfg.base_url),
                model=(req.model.strip() if req.model and req.model.strip() else existing_cfg.model),
            )
            if hasattr(settings.providers, target_name):
                setattr(settings.providers, target_name, override_cfg)
            else:
                extra = getattr(settings.providers, "__pydantic_extra__", None)
                if extra is not None:
                    extra[target_name] = override_cfg
        provider = get_provider(name=target_name, model=req.model or None, settings=settings, validate=True)
        ok, detail = await provider.health_check(timeout=10.0)
        return {"ok": ok, "provider": provider.name, "model": provider.model, "detail": detail}
    except Exception as exc:
        return {"ok": False, "provider": req.provider or settings.general.default_provider, "detail": str(exc)}


# ---------------------------------------------------------------------------
# Saved Hosts & ~/.ssh/config Import
# ---------------------------------------------------------------------------


@app.get("/api/hosts")
async def list_hosts() -> Dict[str, Any]:
    return {"hosts": [h.model_dump() for h in host_manager.list_hosts()]}


@app.post("/api/hosts")
async def save_host(profile: HostProfile) -> Dict[str, Any]:
    saved = host_manager.upsert_host(profile)
    return {"host": saved.model_dump()}


@app.delete("/api/hosts/{host_id}")
async def delete_host(host_id: str) -> Dict[str, Any]:
    deleted = host_manager.delete_host(host_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Host not found")
    return {"deleted": True}


@app.post("/api/hosts/import-ssh-config")
async def import_ssh_config() -> Dict[str, Any]:
    added = host_manager.import_ssh_config()
    return {
        "imported_count": len(added),
        "imported": [h.model_dump() for h in added],
        "hosts": [h.model_dump() for h in host_manager.list_hosts()],
    }


# ---------------------------------------------------------------------------
# SSH Sessions
# ---------------------------------------------------------------------------


@app.get("/api/sessions")
async def list_sessions() -> Dict[str, Any]:
    return {"sessions": [s.model_dump() for s in ssh_manager.list_sessions()]}


@app.post("/api/sessions/connect")
async def connect_session(req: ConnectRequest) -> Dict[str, Any]:
    try:
        session = await ssh_manager.connect(req)
        return {"session": session.info().model_dump()}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"SSH connection failed: {exc}") from exc


@app.post("/api/sessions/{session_id}/reconnect")
async def reconnect_session(session_id: str) -> Dict[str, Any]:
    try:
        session = await ssh_manager.reconnect(session_id)
        return {"session": session.info().model_dump()}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"SSH reconnect failed: {exc}") from exc


@app.delete("/api/sessions/{session_id}")
async def disconnect_session(session_id: str) -> Dict[str, Any]:
    agent = agent_sessions.pop(session_id, None)
    if agent:
        agent.request_stop()
    closed = await ssh_manager.close_session(session_id)
    if not closed:
        raise HTTPException(status_code=404, detail="Session not found")
    return {"closed": True}


@app.get("/api/sessions/{session_id}/screen")
async def get_screen_snapshot(session_id: str, lines: int = Query(default=120, ge=10, le=500)) -> Dict[str, Any]:
    session = ssh_manager.get(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    return {
        "session_id": session_id,
        "screen": session.screen.get_ai_snapshot(max_total_lines=lines, redact=True),
    }


# ---------------------------------------------------------------------------
# SFTP File Browser
# ---------------------------------------------------------------------------


@app.get("/api/sessions/{session_id}/sftp/list")
async def sftp_list(session_id: str, path: str = Query(default=".")) -> Dict[str, Any]:
    session = ssh_manager.get(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    try:
        resolved, entries = await asyncio.wait_for(session.sftp_list(path), timeout=8.0)
        return {"path": resolved, "entries": [e.model_dump() for e in entries]}
    except asyncio.TimeoutError as exc:
        session._sftp = None
        raise HTTPException(status_code=400, detail="SFTP timed out — host may not support SFTP.") from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"{exc}") from exc


@app.get("/api/sessions/{session_id}/sftp/download")
async def sftp_download(session_id: str, path: str = Query(...)) -> Response:
    session = ssh_manager.get(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    try:
        data = await session.sftp_read_bytes(path)
        filename = path.rstrip("/").split("/")[-1] or "download"
        return Response(
            content=data,
            media_type="application/octet-stream",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"SFTP download failed: {exc}") from exc


@app.post("/api/sessions/{session_id}/sftp/upload")
async def sftp_upload(
    session_id: str,
    remote_dir: str = Form(...),
    file: UploadFile = File(...),
) -> Dict[str, Any]:
    session = ssh_manager.get(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    try:
        content = await file.read()
        filename = file.filename or "upload.bin"
        target = f"{remote_dir.rstrip('/')}/{filename}" if remote_dir != "/" else f"/{filename}"
        await session.sftp_write_bytes(target, content)
        return {"uploaded": True, "path": target, "size": len(content)}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"SFTP upload failed: {exc}") from exc


class SftpPathRequest(BaseModel):
    path: str
    is_dir: bool = False
    dest_path: Optional[str] = None


@app.post("/api/sessions/{session_id}/sftp/mkdir")
async def sftp_mkdir(session_id: str, req: SftpPathRequest) -> Dict[str, Any]:
    session = ssh_manager.get(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    try:
        await session.sftp_mkdir(req.path)
        return {"created": True, "path": req.path}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"SFTP mkdir failed: {exc}") from exc


@app.post("/api/sessions/{session_id}/sftp/delete")
async def sftp_delete(session_id: str, req: SftpPathRequest) -> Dict[str, Any]:
    session = ssh_manager.get(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    try:
        await session.sftp_delete(req.path, is_dir=req.is_dir)
        return {"deleted": True, "path": req.path}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"SFTP delete failed: {exc}") from exc


# ---------------------------------------------------------------------------
# Audit History
# ---------------------------------------------------------------------------


@app.get("/api/history")
async def get_history(limit: int = Query(default=50, ge=1, le=500)) -> Dict[str, Any]:
    return {"records": history_store.list_recent(limit=limit)}


# ---------------------------------------------------------------------------
# Workspaces, System Prompts, Skills, Scoped MCP, and Learn Skill
# ---------------------------------------------------------------------------


class CreateWorkspaceRequest(BaseModel):
    name: str
    system_prompt: str = ""


class SavePromptRequest(BaseModel):
    content: str


class SaveSkillRequest(BaseModel):
    name: str
    content: str
    scope: SkillScope = "workspace"


class ToggleSkillRequest(BaseModel):
    enabled: bool


class SaveMcpRequest(BaseModel):
    scope: MCPScope = "workspace"
    config: Dict[str, Any]


class LearnSkillRequest(BaseModel):
    workspace: str = "workspace-linux"
    user_hint: Optional[str] = None
    provider: Optional[str] = None
    model: Optional[str] = None


class LearnSkillDecisionRequest(BaseModel):
    id: str
    kind: str  # skill | update_skill | rule
    name: str
    title: str
    scope: SkillScope = "workspace"
    decision: str  # accepted | rejected
    content: str = ""


@app.get("/api/workspaces")
async def list_workspaces() -> Dict[str, Any]:
    return {"workspaces": [w.model_dump() for w in workspace_manager.list_workspaces()]}


@app.post("/api/workspaces")
async def create_workspace(req: CreateWorkspaceRequest) -> Dict[str, Any]:
    try:
        info = workspace_manager.create_workspace(req.name, system_prompt=req.system_prompt)
        return {"workspace": info.model_dump()}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/workspaces/{name}")
async def delete_workspace(name: str) -> Dict[str, Any]:
    try:
        deleted = workspace_manager.delete_workspace(name)
        if not deleted:
            raise HTTPException(status_code=404, detail="Workspace not found")
        return {"deleted": True}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/workspaces/{name}/prompt")
async def get_workspace_prompt(name: str) -> Dict[str, Any]:
    return {
        "workspace": name,
        "global_prompt": workspace_manager.get_system_prompt("global"),
        "workspace_prompt": "" if name.lower() == "global" else workspace_manager.get_system_prompt(name),
    }


@app.put("/api/workspaces/{name}/prompt")
async def save_workspace_prompt(name: str, req: SavePromptRequest) -> Dict[str, Any]:
    path = workspace_manager.save_system_prompt(name, req.content)
    return {"saved": True, "workspace": name, "path": str(path)}


@app.get("/api/workspaces/{name}/skills")
async def list_workspace_skills(name: str) -> Dict[str, Any]:
    skills = skill_manager.list_skills(name, include_content=True)
    return {"workspace": name, "skills": [s.model_dump() for s in skills]}


@app.post("/api/workspaces/{name}/skills")
async def save_workspace_skill(name: str, req: SaveSkillRequest) -> Dict[str, Any]:
    saved = skill_manager.save_skill(req.name, req.content, scope=req.scope, workspace=name)
    return {"skill": saved.model_dump()}


@app.delete("/api/workspaces/{name}/skills/{skill_name}")
async def delete_workspace_skill(
    name: str, skill_name: str, scope: SkillScope = Query(default="workspace")
) -> Dict[str, Any]:
    deleted = skill_manager.delete_skill(skill_name, scope=scope, workspace=name)
    if not deleted:
        raise HTTPException(status_code=404, detail="Skill not found")
    return {"deleted": True}


@app.post("/api/workspaces/{name}/skills/{skill_name}/toggle")
async def toggle_workspace_skill(name: str, skill_name: str, req: ToggleSkillRequest) -> Dict[str, Any]:
    disabled = skill_manager.toggle_skill(skill_name, enabled=req.enabled, workspace=name)
    return {"skill": skill_name, "disabled": disabled}


@app.get("/api/workspaces/{name}/mcp")
async def get_workspace_mcp(name: str) -> Dict[str, Any]:
    global_cfg = mcp_manager.read_raw_config("global", "global")
    ws_cfg = {} if name.lower() == "global" else mcp_manager.read_raw_config("workspace", name)
    servers = mcp_manager.get_merged_servers(name)
    tools = await mcp_manager.discover_tools(name, force_refresh=False)
    return {
        "workspace": name,
        "global_config": global_cfg,
        "workspace_config": ws_cfg,
        "servers": [s.model_dump() for s in servers.values()],
        "tools": [t.model_dump() for t in tools],
    }


@app.put("/api/workspaces/{name}/mcp")
async def save_workspace_mcp(name: str, req: SaveMcpRequest) -> Dict[str, Any]:
    mcp_manager.save_raw_config(req.scope, name, req.config)
    tools = await mcp_manager.reload_scope(req.scope, name)
    return {"saved": True, "tools": [t.model_dump() for t in tools]}


@app.post("/api/workspaces/{name}/mcp/reload")
async def reload_workspace_mcp(name: str) -> Dict[str, Any]:
    await mcp_manager.reload_scope("global", "global")
    tools = await mcp_manager.reload_scope("workspace", name)
    return {"tools": [t.model_dump() for t in tools]}


@app.post("/api/sessions/{session_id}/learn-skill")
async def learn_skill_from_session(session_id: str, req: LearnSkillRequest) -> Dict[str, Any]:
    agent = agent_sessions.get(session_id)
    messages = agent.messages if agent else []
    try:
        result = await extract_skill_proposals(
            messages=messages,
            workspace=req.workspace,
            ws_mgr=workspace_manager,
            skill_mgr=skill_manager,
            user_hint=req.user_hint,
            provider_override=req.provider,
            model_override=req.model,
            settings=get_settings(),
        )
        return result.model_dump()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Learn skill failed: {exc}") from exc


@app.post("/api/workspaces/{name}/learn-skill/decision")
async def decide_learned_skill(name: str, req: LearnSkillDecisionRequest) -> Dict[str, Any]:
    saved_path: Optional[str] = None
    if req.decision == "accepted":
        if req.kind == "rule":
            target = "global" if req.scope == "global" else name
            saved_path = str(workspace_manager.append_rule(target, req.title, req.content))
        else:
            saved = skill_manager.save_skill(req.name, req.content, scope=req.scope, workspace=name)
            saved_path = saved.file_path

    history = record_review_decision(
        workspace_manager,
        name,
        {
            "id": req.id,
            "name": req.name,
            "title": req.title,
            "kind": req.kind,
            "scope": req.scope,
            "decision": req.decision,
        },
    )
    return {"ok": True, "saved_path": saved_path, "history": history}


@app.get("/api/workspaces/{name}/learn-skill/history")
async def get_learn_skill_history(name: str) -> Dict[str, Any]:
    return read_review_history(workspace_manager, name)


# ---------------------------------------------------------------------------
# WebSocket: Live SSH Terminal PTY
# ---------------------------------------------------------------------------


@app.websocket("/ws/ssh/{session_id}")
async def ws_ssh(websocket: WebSocket, session_id: str) -> None:
    session = ssh_manager.get(session_id)
    if not session:
        await websocket.close(code=4004, reason="Session not found")
        return

    await websocket.accept()
    queue = session.subscribe()

    # Replay current visible screen on attach so switching/reconnecting shows state
    initial = "\r\n".join(session.screen.get_visible_lines())
    if initial:
        await websocket.send_json({"type": "output", "data": initial + "\r\n"})

    async def _pump_outbound() -> None:
        try:
            while True:
                chunk = await queue.get()
                if chunk is None:
                    await websocket.send_json({"type": "closed"})
                    break
                await websocket.send_json({"type": "output", "data": chunk})
        except Exception:
            pass

    outbound_task = asyncio.create_task(_pump_outbound())
    try:
        while True:
            raw = await websocket.receive_text()
            msg = json.loads(raw)
            msg_type = msg.get("type")
            if msg_type == "input":
                session.write(msg.get("data", ""))
            elif msg_type == "resize":
                session.resize(int(msg.get("cols", 120)), int(msg.get("rows", 36)))
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        outbound_task.cancel()
        session.unsubscribe(queue)


@app.post("/api/sessions/{session_id}/sftp/save-local")
async def sftp_save_local(session_id: str, req: SftpPathRequest) -> Dict[str, Any]:
    session = ssh_manager.get(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    try:
        data = await session.sftp_read_bytes(req.path)
        safe_name = Path(req.path).name or "download.bin"
        if req.dest_path:
            target = Path(req.dest_path)
            target.parent.mkdir(parents=True, exist_ok=True)
        else:
            downloads_dir = Path.home() / "Downloads"
            if not downloads_dir.is_dir():
                downloads_dir = Path.home()
            target = downloads_dir / safe_name
        target.write_bytes(data)
        return {"saved": True, "path": str(target), "filename": target.name}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"SFTP download failed: {exc}") from exc


class BackupExportRequest(BaseModel):
    dest_path: Optional[str] = None
    include_config_toml: bool = True
    ui_state: Optional[Dict[str, Any]] = None


class BackupImportRequest(BaseModel):
    src_path: str
    restore_config_toml: bool = True


@app.post("/api/backup/export")
async def export_backup(req: BackupExportRequest) -> Dict[str, Any]:
    """Export all AI-Term workspaces, system prompts, skills, MCP configs, hosts, UI state, and optional config.toml."""
    config_dir = get_default_config_dir()
    active_cfg = get_default_config_path()

    if req.dest_path:
        target = Path(req.dest_path)
        target.parent.mkdir(parents=True, exist_ok=True)
    else:
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        downloads_dir = Path.home() / "Downloads"
        if not downloads_dir.is_dir():
            downloads_dir = Path.home()
        target = downloads_dir / f"aiterm-backup-{stamp}.zip"

    file_count = 0
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        # 1. Global + Workspaces (prompts, skills, mcp.json)
        for sub in ("global", "workspaces"):
            sub_dir = config_dir / sub
            if sub_dir.is_dir():
                for item in sub_dir.rglob("*"):
                    if item.is_file():
                        rel = item.relative_to(config_dir).as_posix()
                        zf.write(item, f"aiterm/{rel}")
                        file_count += 1

        # 2. Saved hosts.json
        hosts_file = config_dir / "hosts.json"
        if hosts_file.is_file():
            zf.write(hosts_file, "aiterm/hosts.json")
            file_count += 1

        # 3. Active config.toml (optional)
        if req.include_config_toml and active_cfg.is_file():
            zf.write(active_cfg, "config.toml")
            file_count += 1

        # 4. Frontend UI state (Launch Groups, theme, run mode, default workspace)
        if req.ui_state:
            zf.writestr("ui_state.json", json.dumps(req.ui_state, ensure_ascii=False, indent=2))
            file_count += 1

        zf.writestr(
            "manifest.json",
            json.dumps(
                {
                    "app": "ai-term",
                    "created_at": datetime.now().isoformat(),
                    "file_count": file_count,
                    "includes_config_toml": bool(req.include_config_toml and active_cfg.is_file()),
                },
                indent=2,
            ),
        )

    return {"saved": True, "path": str(target), "file_count": file_count}


@app.post("/api/backup/import")
async def import_backup(req: BackupImportRequest) -> Dict[str, Any]:
    """Restore AI-Term workspaces, system prompts, skills, MCP configs, hosts, UI state, and optional config.toml."""
    src = Path(req.src_path)
    if not src.is_file():
        raise HTTPException(status_code=400, detail=f"Backup file not found: {src}")

    config_dir = get_default_config_dir()
    config_dir.mkdir(parents=True, exist_ok=True)
    active_cfg = get_default_config_path()

    restored_files = 0
    ui_state: Optional[Dict[str, Any]] = None
    restored_config_toml = False

    try:
        with zipfile.ZipFile(src, "r") as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                name = info.filename.replace("\\", "/")
                if name.startswith("/") or ".." in Path(name).parts:
                    continue

                if name.startswith("aiterm/"):
                    rel = name[len("aiterm/") :]
                    dest = (config_dir / rel).resolve()
                    if not str(dest).startswith(str(config_dir.resolve())):
                        continue
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(zf.read(info))
                    restored_files += 1
                elif name == "config.toml" and req.restore_config_toml:
                    if active_cfg.is_file():
                        try:
                            shutil.copy2(active_cfg, active_cfg.with_suffix(".toml.bak"))
                        except Exception:
                            pass
                    active_cfg.parent.mkdir(parents=True, exist_ok=True)
                    active_cfg.write_bytes(zf.read(info))
                    restored_files += 1
                    restored_config_toml = True
                elif name == "ui_state.json":
                    try:
                        parsed = json.loads(zf.read(info).decode("utf-8"))
                        if isinstance(parsed, dict):
                            ui_state = parsed
                    except Exception:
                        pass
    except zipfile.BadZipFile as exc:
        raise HTTPException(status_code=400, detail="Invalid backup archive (not a valid .zip file).") from exc

    return {
        "restored": True,
        "file_count": restored_files,
        "restored_config_toml": restored_config_toml,
        "ui_state": ui_state,
    }


class ExportMarkdownRequest(BaseModel):
    filename: str
    content: str


@app.post("/api/export/markdown")
async def export_markdown_file(req: ExportMarkdownRequest) -> Dict[str, Any]:
    safe_name = Path(req.filename).name or "ai-assistant.md"
    if not safe_name.endswith(".md"):
        safe_name += ".md"
    downloads_dir = Path.home() / "Downloads"
    if not downloads_dir.is_dir():
        downloads_dir = Path.home()
    target = downloads_dir / safe_name
    target.write_text(req.content, encoding="utf-8")
    return {"saved": True, "path": str(target), "filename": safe_name}


# ---------------------------------------------------------------------------
# WebSocket: Screen-Aware AI Assistant & Autonomous Agent Loop
# ---------------------------------------------------------------------------


@app.websocket("/ws/ai/{session_id}")
async def ws_ai(websocket: WebSocket, session_id: str) -> None:
    session = ssh_manager.get(session_id)
    if not session:
        await websocket.close(code=4004, reason="Session not found")
        return

    await websocket.accept()
    agent = _get_or_create_agent(session_id)
    active_turn: Optional[asyncio.Task[None]] = None

    async def send_event(payload: Dict[str, Any]) -> None:
        try:
            await websocket.send_json(payload)
        except Exception:
            pass

    try:
        while True:
            raw = await websocket.receive_text()
            msg = json.loads(raw)
            msg_type = msg.get("type")

            if msg_type == "chat":
                if active_turn and not active_turn.done():
                    await send_event({"type": "error", "message": "Agent is already running a task. Stop it first."})
                    continue
                user_text = str(msg.get("message", "")).strip()
                if not user_text:
                    continue
                raw_linked = msg.get("linked_session_ids") or []
                linked_sessions = [
                    s
                    for sid in raw_linked
                    if isinstance(sid, str) and (s := ssh_manager.get(sid)) is not None
                ]
                active_turn = asyncio.create_task(
                    agent.run_turn(
                        user_message=user_text,
                        ssh_session=session,
                        send_event=send_event,
                        auto_approve_safe=msg.get("auto_approve_safe"),
                        auto_approve_mode=msg.get("auto_approve_mode"),
                        provider_override=msg.get("provider"),
                        model_override=msg.get("model"),
                        include_screen=msg.get("include_screen", True),
                        workspace=str(msg.get("workspace") or "workspace-linux"),
                        linked_sessions=linked_sessions,
                    )
                )
            elif msg_type == "approve":
                agent.resolve_approval(
                    proposal_id=str(msg.get("proposal_id", "")),
                    action=str(msg.get("action", "cancel")),
                    command=msg.get("command"),
                    target_session_id=msg.get("target_session_id"),
                )
            elif msg_type == "stop":
                agent.request_stop()
                running_sess = agent._running_session or session
                if agent._running_command and running_sess.connected:
                    # Send Ctrl+C to interrupt any active remote command cleanly
                    running_sess.write("\x03")
                if active_turn and not active_turn.done():
                    active_turn.cancel()
                await send_event({"type": "stopped", "message": "Stopped by user."})
            elif msg_type == "compact":
                if active_turn and not active_turn.done():
                    await send_event({"type": "error", "message": "Stop the running task before compacting."})
                    continue
                active_turn = asyncio.create_task(
                    agent.compact(
                        send_event=send_event,
                        provider_override=msg.get("provider"),
                        model_override=msg.get("model"),
                    )
                )
            elif msg_type == "import_markdown":
                if active_turn and not active_turn.done():
                    await send_event({"type": "error", "message": "Stop the running task before importing."})
                    continue
                md_text = str(msg.get("content", ""))
                md_name = str(msg.get("filename", "imported.md"))
                imported_turns = agent.import_markdown(md_text, filename=md_name)
                if not imported_turns:
                    await send_event({"type": "error", "message": "Markdown file was empty."})
                else:
                    await send_event(
                        {
                            "type": "imported",
                            "filename": md_name,
                            "turns": imported_turns,
                        }
                    )
            elif msg_type == "clear":
                agent.clear()
                await send_event({"type": "cleared"})
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        agent.request_stop()
