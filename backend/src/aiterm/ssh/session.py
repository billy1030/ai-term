"""AsyncSSH interactive PTY session manager with screen mirroring, command capture, and SFTP."""

import asyncio
import os
import re
import socket
import stat
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Set, Tuple
import asyncssh
from pydantic import BaseModel

from aiterm.privacy.guard import PrivacyGuard
from aiterm.ssh.screen import TerminalScreenMirror

ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]")


def strip_ansi(text: str) -> str:
    return ANSI_ESCAPE_RE.sub("", text)


class ConnectRequest(BaseModel):
    name: Optional[str] = None
    host: str
    port: int = 22
    username: str = "root"
    auth_type: str = "password"  # password | key | agent
    password: Optional[str] = None
    private_key_path: Optional[str] = None
    passphrase: Optional[str] = None
    cols: int = 120
    rows: int = 36


class SessionInfo(BaseModel):
    session_id: str
    name: str
    host: str
    port: int
    username: str
    connected: bool
    created_at: float


class SftpEntry(BaseModel):
    name: str
    path: str
    is_dir: bool
    size: int
    permissions: str
    mtime: float


class SSHSession:
    """A single live SSH PTY session with VT100 screen mirror and SFTP access."""

    def __init__(
        self,
        session_id: str,
        name: str,
        host: str,
        port: int,
        username: str,
        conn: asyncssh.SSHClientConnection,
        process: asyncssh.SSHClientProcess[str],
        cols: int = 120,
        rows: int = 36,
    ) -> None:
        self.session_id = session_id
        self.name = name
        self.host = host
        self.port = port
        self.username = username
        self.conn = conn
        self.process = process
        self._connect_req: Optional[ConnectRequest] = None
        self.created_at = time.time()
        self.connected = True

        self.screen = TerminalScreenMirror(cols=cols, rows=rows)
        self._listeners: Set[asyncio.Queue[Optional[str]]] = set()
        self._capture_buffers: Dict[str, List[str]] = {}
        self._capture_events: Dict[str, asyncio.Event] = {}
        self._capture_last_activity: Dict[str, float] = {}
        self._sftp: Optional[asyncssh.SFTPClient] = None
        self._reader_task: Optional[asyncio.Task[None]] = None

    def start_reading(self) -> None:
        self._reader_task = asyncio.create_task(self._read_loop())

    async def _read_loop(self) -> None:
        try:
            while True:
                chunk = await self.process.stdout.read(4096)
                if not chunk:
                    break
                self.screen.feed(chunk)
                # Append to any active command capture buffers
                now = time.monotonic()
                for token, buf in list(self._capture_buffers.items()):
                    buf.append(chunk)
                    self._capture_last_activity[token] = now
                    ev = self._capture_events.get(token)
                    if ev:
                        ev.set()
                # Broadcast to all attached xterm WebSocket subscribers
                for q in list(self._listeners):
                    try:
                        q.put_nowait(chunk)
                    except asyncio.QueueFull:
                        pass
        except asyncio.CancelledError:
            pass
        except Exception:
            pass
        finally:
            self.connected = False
            for q in list(self._listeners):
                try:
                    q.put_nowait(None)
                except asyncio.QueueFull:
                    pass

    def subscribe(self) -> asyncio.Queue[Optional[str]]:
        q: asyncio.Queue[Optional[str]] = asyncio.Queue(maxsize=2000)
        self._listeners.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[Optional[str]]) -> None:
        self._listeners.discard(q)

    def write(self, data: str) -> None:
        if self.connected and self.process and self.process.stdin:
            self.process.stdin.write(data)

    def resize(self, cols: int, rows: int) -> None:
        self.screen.resize(cols, rows)
        if self.connected and self.process:
            try:
                self.process.change_terminal_size(cols, rows)
            except Exception:
                pass

    async def run_command_and_capture(
        self,
        command: str,
        timeout: float = 45.0,
        idle_settle: float = 1.2,
    ) -> Tuple[str, Optional[int]]:
        """Send raw command directly into the live SSH PTY (works on Linux, switches, routers, any CLI).

        Captures output until the terminal settles back at a prompt or goes quiet for `idle_settle` seconds.
        """
        if not self.connected:
            return ("SSH session is disconnected.", -1)

        token = uuid.uuid4().hex[:8]
        ev = asyncio.Event()
        start_time = time.monotonic()
        self._capture_buffers[token] = []
        self._capture_events[token] = ev
        self._capture_last_activity[token] = start_time

        # Send ONLY the raw command — no bash-specific wrappers so switches/routers/appliances work natively
        self.write(command.rstrip("\r\n") + "\n")

        prompt_re = re.compile(r"(?:[#$%>]|~[$#]|\)\s*[#>])\s*$")
        timed_out = False
        try:
            while True:
                elapsed = time.monotonic() - start_time
                if elapsed >= timeout:
                    timed_out = True
                    break

                ev.clear()
                try:
                    await asyncio.wait_for(ev.wait(), timeout=0.35)
                except asyncio.TimeoutError:
                    pass

                now = time.monotonic()
                raw_so_far = "".join(self._capture_buffers.get(token, []))
                quiet_for = now - self._capture_last_activity.get(token, start_time)

                if raw_so_far:
                    cleaned_so_far = strip_ansi(raw_so_far).replace("\r\n", "\n").replace("\r", "\n")
                    lines_so_far = [ln for ln in cleaned_so_far.splitlines() if ln.strip()]
                    last_line = lines_so_far[-1] if lines_so_far else ""
                    # If we've received output past the echoed command and returned to a prompt, settle quickly
                    if len(lines_so_far) >= 2 and prompt_re.search(last_line) and quiet_for >= 0.7:
                        break
                    if quiet_for >= idle_settle:
                        break
                else:
                    # No output at all after 2.5s
                    if elapsed >= 2.5:
                        break
        finally:
            raw_chunks = self._capture_buffers.pop(token, [])
            self._capture_events.pop(token, None)
            self._capture_last_activity.pop(token, None)

        raw = "".join(raw_chunks)
        cleaned = strip_ansi(raw).replace("\r\n", "\n").replace("\r", "\n")

        # Strip the echoed command line if present at the very top
        lines = cleaned.splitlines()
        first_cmd_line = command.splitlines()[0].strip()
        if lines and first_cmd_line and first_cmd_line in lines[0]:
            lines = lines[1:]
        result_text = "\n".join(lines).strip()
        if timed_out:
            result_text = (result_text + f"\n[Timed out after {timeout:.0f}s]").strip()

        if len(result_text) > 16000:
            result_text = result_text[:8000] + "\n... [output truncated] ...\n" + result_text[-6000:]
        result_text = PrivacyGuard.redact_credentials(result_text)
        return (result_text, None)

    async def get_sftp(self) -> asyncssh.SFTPClient:
        if not self.connected:
            raise RuntimeError("SSH session is disconnected.")
        if self._sftp is None:
            try:
                self._sftp = await asyncio.wait_for(self.conn.start_sftp_client(), timeout=6.0)
            except asyncio.TimeoutError as exc:
                self._sftp = None
                raise RuntimeError("SFTP is not supported or timed out on this host.") from exc
            except Exception as exc:
                self._sftp = None
                raise RuntimeError(f"SFTP is not supported on this host ({exc}).") from exc
        return self._sftp

    async def sftp_list(self, path: str = ".") -> Tuple[str, List[SftpEntry]]:
        sftp = await self.get_sftp()
        resolved = await sftp.realpath(path)
        attrs = await sftp.readdir(resolved)
        entries: List[SftpEntry] = []
        for item in attrs:
            name = item.filename
            if name in (".", ".."):
                continue
            a = item.attrs
            mode = a.permissions or 0
            is_dir = stat.S_ISDIR(mode)
            full_path = f"{resolved.rstrip('/')}/{name}" if resolved != "/" else f"/{name}"
            entries.append(
                SftpEntry(
                    name=name,
                    path=full_path,
                    is_dir=is_dir,
                    size=a.size or 0,
                    permissions=stat.filemode(mode) if mode else "----------",
                    mtime=float(a.mtime or 0),
                )
            )
        entries.sort(key=lambda e: (not e.is_dir, e.name.lower()))
        return resolved, entries

    async def sftp_read_bytes(self, remote_path: str, max_bytes: int = 20 * 1024 * 1024) -> bytes:
        sftp = await self.get_sftp()
        async with sftp.open(remote_path, "rb") as f:
            data = await f.read(max_bytes)
            return data if isinstance(data, bytes) else data.encode("utf-8")

    async def sftp_write_bytes(self, remote_path: str, content: bytes) -> None:
        sftp = await self.get_sftp()
        async with sftp.open(remote_path, "wb") as f:
            await f.write(content)

    async def sftp_mkdir(self, remote_path: str) -> None:
        sftp = await self.get_sftp()
        await sftp.mkdir(remote_path)

    async def sftp_delete(self, remote_path: str, is_dir: bool = False) -> None:
        sftp = await self.get_sftp()
        if is_dir:
            await sftp.rmdir(remote_path)
        else:
            await sftp.remove(remote_path)

    def info(self) -> SessionInfo:
        return SessionInfo(
            session_id=self.session_id,
            name=self.name,
            host=self.host,
            port=self.port,
            username=self.username,
            connected=self.connected,
            created_at=self.created_at,
        )

    async def close(self) -> None:
        self.connected = False
        if self._reader_task:
            self._reader_task.cancel()
            self._reader_task = None
        if self._sftp:
            try:
                self._sftp.exit()
            except Exception:
                pass
            self._sftp = None
        if self.process:
            try:
                self.process.close()
            except Exception:
                pass
        if self.conn:
            try:
                self.conn.close()
            except Exception:
                pass


class SSHSessionManager:
    """Registry for all concurrent SSH tabs/sessions."""

    def __init__(self) -> None:
        self._sessions: Dict[str, SSHSession] = {}

    async def _open_connection(
        self, req: ConnectRequest, cols: int, rows: int
    ) -> Tuple[asyncssh.SSHClientConnection, asyncssh.SSHClientProcess[str]]:
        connect_kwargs: Dict[str, Any] = {
            "host": req.host,
            "port": req.port,
            "username": req.username,
            "known_hosts": None,
            "connect_timeout": 15,
            # Do NOT use OpenSSH keepalive_interval here: devices like MikroTik RouterOS
            # ignore keepalive@openssh.com probes, causing asyncssh to drop the session.
            "keepalive_interval": None,
        }

        if req.auth_type == "password":
            connect_kwargs["password"] = req.password or ""
            connect_kwargs["client_keys"] = []
        elif req.auth_type == "key":
            if req.private_key_path:
                key_path = str(Path(req.private_key_path).expanduser())
                connect_kwargs["client_keys"] = [key_path]
            if req.passphrase:
                connect_kwargs["passphrase"] = req.passphrase
        else:
            if req.password:
                connect_kwargs["password"] = req.password

        conn = await asyncssh.connect(**connect_kwargs)
        # Enable universal OS-level TCP keepalive (safe on Linux, switches, and MikroTik)
        try:
            sock = conn.get_extra_info("socket")
            if sock is not None:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
        except Exception:
            pass
        process = await conn.create_process(
            term_type="xterm-256color",
            term_size=(cols, rows),
            encoding="utf-8",
            errors="replace",
        )
        return conn, process

    async def connect(self, req: ConnectRequest) -> SSHSession:
        session_id = uuid.uuid4().hex[:12]
        conn, process = await self._open_connection(req, req.cols, req.rows)

        label = req.name or f"{req.username}@{req.host}"
        session = SSHSession(
            session_id=session_id,
            name=label,
            host=req.host,
            port=req.port,
            username=req.username,
            conn=conn,
            process=process,
            cols=req.cols,
            rows=req.rows,
        )
        session._connect_req = req
        session.start_reading()
        self._sessions[session_id] = session
        return session

    async def reconnect(self, session_id: str) -> SSHSession:
        """Reconnect an existing SSH session in-place, preserving session_id and AI chat history."""
        session = self._sessions.get(session_id)
        if not session or not session._connect_req:
            raise ValueError("Session not found or cannot be reconnected.")

        await session.close()
        conn, process = await self._open_connection(
            session._connect_req, session.screen.cols, session.screen.rows
        )
        session.conn = conn
        session.process = process
        session.connected = True
        session.start_reading()
        return session

    def get(self, session_id: str) -> Optional[SSHSession]:
        return self._sessions.get(session_id)

    def list_sessions(self) -> List[SessionInfo]:
        return [s.info() for s in self._sessions.values()]

    async def close_session(self, session_id: str) -> bool:
        session = self._sessions.pop(session_id, None)
        if not session:
            return False
        await session.close()
        return True

    async def close_all(self) -> None:
        for sid in list(self._sessions.keys()):
            await self.close_session(sid)
