"""FastAPI backend server for AI SSH Terminal (Tauri sidecar / local API)."""

import asyncio
import json
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from pydantic import BaseModel

from aiterm.agent.session import AgentSession
from aiterm.config.settings import get_default_config_path, get_settings
from aiterm.providers.factory import get_provider
from aiterm.ssh.hosts import HostManager, HostProfile
from aiterm.ssh.session import ConnectRequest, SSHSessionManager
from aiterm.storage.history import CommandHistoryStore

ssh_manager = SSHSessionManager()
host_manager = HostManager()
history_store = CommandHistoryStore()
agent_sessions: Dict[str, AgentSession] = {}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    yield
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
        agent_sessions[session_id] = AgentSession(
            session_id=session_id,
            settings=get_settings(),
            history_store=history_store,
        )
    return agent_sessions[session_id]


# ---------------------------------------------------------------------------
# Health & Settings
# ---------------------------------------------------------------------------


@app.get("/api/health")
async def health() -> Dict[str, Any]:
    return {"status": "ok", "sessions": len(ssh_manager.list_sessions())}


@app.get("/api/settings")
async def read_settings() -> Dict[str, Any]:
    settings = get_settings()
    active_provider = settings.general.default_provider
    provider_cfg = settings.providers.get_provider_config(active_provider)
    resolved_model = provider_cfg.model or settings.general.model
    return {
        "config_path": str(get_default_config_path()),
        "default_provider": active_provider,
        "model": resolved_model,
        "auto_approve_safe": settings.general.auto_approve_safe,
        "max_agent_steps": settings.general.max_agent_steps,
        "fallback_provider": settings.general.fallback_provider,
        "providers": settings.providers.list_configured_providers(),
    }


class ProviderTestRequest(BaseModel):
    provider: Optional[str] = None
    model: Optional[str] = None


@app.post("/api/settings/test")
async def test_provider(req: ProviderTestRequest) -> Dict[str, Any]:
    settings = get_settings()
    try:
        provider = get_provider(name=req.provider, model=req.model, settings=settings, validate=True)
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
        resolved, entries = await session.sftp_list(path)
        return {"path": resolved, "entries": [e.model_dump() for e in entries]}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"SFTP list failed: {exc}") from exc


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
                active_turn = asyncio.create_task(
                    agent.run_turn(
                        user_message=user_text,
                        ssh_session=session,
                        send_event=send_event,
                        auto_approve_safe=msg.get("auto_approve_safe"),
                        provider_override=msg.get("provider"),
                        model_override=msg.get("model"),
                        include_screen=msg.get("include_screen", True),
                    )
                )
            elif msg_type == "approve":
                agent.resolve_approval(
                    proposal_id=str(msg.get("proposal_id", "")),
                    action=str(msg.get("action", "cancel")),
                    command=msg.get("command"),
                )
            elif msg_type == "stop":
                agent.request_stop()
                if agent._running_command and session.connected:
                    # Send Ctrl+C to interrupt any active remote command cleanly
                    session.write("\x03")
                if active_turn and not active_turn.done():
                    active_turn.cancel()
                await send_event({"type": "stopped", "message": "Stopped by user."})
            elif msg_type == "clear":
                agent.clear()
                await send_event({"type": "cleared"})
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        agent.request_stop()
