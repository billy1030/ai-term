"""Scoped MCP Manager (Global + Workspace mcp.json) supporting stdio and HTTP JSON-RPC 2.0."""

import asyncio
import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Tuple
import httpx
from pydantic import BaseModel, Field

from aiterm.workspaces.manager import WorkspaceManager

MCPScope = Literal["global", "workspace"]


class MCPServerConfig(BaseModel):
    name: str
    type: Literal["stdio", "http", "streamable-http"] = "stdio"
    command: Optional[str] = None
    args: List[str] = Field(default_factory=list)
    url: Optional[str] = None
    headers: Dict[str, str] = Field(default_factory=dict)
    env: Dict[str, str] = Field(default_factory=dict)
    enabled: bool = True
    description: str = ""
    scope: MCPScope = "global"


class MCPToolInfo(BaseModel):
    server: str
    name: str
    description: str = ""
    input_schema: Dict[str, Any] = Field(default_factory=dict)
    scope: MCPScope = "global"


class MCPStdioClient:
    """Async JSON-RPC 2.0 client for stdio MCP servers."""

    def __init__(self, config: MCPServerConfig) -> None:
        self.config = config
        self._proc: Optional[asyncio.subprocess.Process] = None
        self._req_id = 0

    async def connect(self) -> None:
        if self._proc is not None and self._proc.returncode is None:
            return
        if not self.config.command:
            raise ValueError(f"MCP stdio server '{self.config.name}' missing 'command'.")
        env = os.environ.copy()
        env.update(self.config.env)
        self._proc = await asyncio.create_subprocess_exec(
            self.config.command,
            *self.config.args,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            env=env,
        )
        await self._request(
            "initialize",
            {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "ai-term", "version": "0.1.2"},
            },
            timeout=10.0,
        )
        await self._notify("notifications/initialized", {})

    async def _notify(self, method: str, params: Dict[str, Any]) -> None:
        if not self._proc or not self._proc.stdin:
            return
        payload = json.dumps({"jsonrpc": "2.0", "method": method, "params": params}) + "\n"
        self._proc.stdin.write(payload.encode("utf-8"))
        await self._proc.stdin.drain()

    async def _request(self, method: str, params: Dict[str, Any], timeout: float = 15.0) -> Any:
        if not self._proc or not self._proc.stdin or not self._proc.stdout:
            raise RuntimeError(f"MCP server '{self.config.name}' is not running.")
        self._req_id += 1
        req_id = self._req_id
        payload = json.dumps({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params}) + "\n"
        self._proc.stdin.write(payload.encode("utf-8"))
        await self._proc.stdin.drain()

        async def _read() -> Any:
            assert self._proc and self._proc.stdout
            while True:
                line = await self._proc.stdout.readline()
                if not line:
                    raise RuntimeError(f"MCP server '{self.config.name}' closed stdout.")
                try:
                    msg = json.loads(line.decode("utf-8", errors="replace"))
                except json.JSONDecodeError:
                    continue
                if msg.get("id") == req_id:
                    if "error" in msg:
                        err = msg["error"]
                        raise RuntimeError(f"MCP error ({err.get('code')}): {err.get('message')}")
                    return msg.get("result", {})

        return await asyncio.wait_for(_read(), timeout=timeout)

    async def list_tools(self) -> List[MCPToolInfo]:
        await self.connect()
        result = await self._request("tools/list", {}, timeout=10.0)
        return [
            MCPToolInfo(
                server=self.config.name,
                name=item.get("name", ""),
                description=item.get("description", ""),
                input_schema=item.get("inputSchema", {}),
                scope=self.config.scope,
            )
            for item in result.get("tools", [])
            if item.get("name")
        ]

    async def call_tool(self, tool_name: str, arguments: Dict[str, Any]) -> str:
        await self.connect()
        result = await self._request("tools/call", {"name": tool_name, "arguments": arguments}, timeout=30.0)
        return _flatten_mcp_result(result)

    async def close(self) -> None:
        if self._proc and self._proc.returncode is None:
            try:
                self._proc.terminate()
                await asyncio.wait_for(self._proc.wait(), timeout=2.0)
            except Exception:
                try:
                    self._proc.kill()
                except Exception:
                    pass
        self._proc = None


class MCPHttpClient:
    """Async JSON-RPC 2.0 client for HTTP / streamable-http MCP servers."""

    def __init__(self, config: MCPServerConfig) -> None:
        self.config = config
        self._req_id = 0

    async def _post(self, method: str, params: Dict[str, Any], timeout: float = 15.0) -> Any:
        if not self.config.url:
            raise ValueError(f"MCP HTTP server '{self.config.name}' missing 'url'.")
        self._req_id += 1
        headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
        headers.update(self.config.headers)
        async with httpx.AsyncClient(timeout=timeout, verify=False) as client:
            resp = await client.post(
                self.config.url,
                headers=headers,
                json={"jsonrpc": "2.0", "id": self._req_id, "method": method, "params": params},
            )
            resp.raise_for_status()
            ctype = resp.headers.get("content-type", "")
            if "text/event-stream" in ctype:
                for line in resp.text.splitlines():
                    if line.startswith("data:"):
                        data_str = line[5:].strip()
                        if data_str:
                            msg = json.loads(data_str)
                            if "result" in msg:
                                return msg["result"]
                            if "error" in msg:
                                raise RuntimeError(str(msg["error"]))
                return {}
            msg = resp.json()
            if "error" in msg:
                raise RuntimeError(str(msg["error"]))
            return msg.get("result", {})

    async def list_tools(self) -> List[MCPToolInfo]:
        result = await self._post("tools/list", {}, timeout=10.0)
        return [
            MCPToolInfo(
                server=self.config.name,
                name=item.get("name", ""),
                description=item.get("description", ""),
                input_schema=item.get("inputSchema", {}),
                scope=self.config.scope,
            )
            for item in result.get("tools", [])
            if item.get("name")
        ]

    async def call_tool(self, tool_name: str, arguments: Dict[str, Any]) -> str:
        result = await self._post("tools/call", {"name": tool_name, "arguments": arguments}, timeout=30.0)
        return _flatten_mcp_result(result)

    async def close(self) -> None:
        return None


def _flatten_mcp_result(result: Any) -> str:
    if isinstance(result, dict):
        parts: List[str] = []
        for block in result.get("content", []):
            if isinstance(block, dict) and "text" in block:
                parts.append(str(block["text"]))
            elif isinstance(block, dict):
                parts.append(json.dumps(block))
            else:
                parts.append(str(block))
        if parts:
            return "\n".join(parts)
    return json.dumps(result)


class ScopedMCPManager:
    """Manages Global and per-Workspace mcp.json configs, tool discovery, and tool calls."""

    def __init__(self, workspace_manager: WorkspaceManager) -> None:
        self.ws_mgr = workspace_manager
        self._clients: Dict[str, Any] = {}  # key: f"{scope}:{workspace}:{server_name}"
        self._tools_cache: Dict[str, List[MCPToolInfo]] = {}

    def get_config_path(self, scope: MCPScope, workspace: str = "global") -> Path:
        target = "global" if scope == "global" else workspace
        return self.ws_mgr.get_scope_dir(target) / "mcp.json"

    def read_raw_config(self, scope: MCPScope, workspace: str = "global") -> Dict[str, Any]:
        p = self.get_config_path(scope, workspace)
        if not p.is_file():
            return {"mcpServers": {}}
        try:
            raw = p.read_text(encoding="utf-8-sig")
            parsed = json.loads(raw)
            if isinstance(parsed, dict) and "mcpServers" in parsed:
                return parsed
            if isinstance(parsed, dict):
                return {"mcpServers": parsed}
        except Exception:
            pass
        return {"mcpServers": {}}

    def save_raw_config(self, scope: MCPScope, workspace: str, data: Dict[str, Any]) -> Path:
        p = self.get_config_path(scope, workspace)
        p.parent.mkdir(parents=True, exist_ok=True)
        payload = data if "mcpServers" in data else {"mcpServers": data}
        p.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        # Clear cached tools for affected workspace(s)
        if scope == "global":
            self._tools_cache.clear()
        else:
            self._tools_cache.pop(workspace, None)
        return p

    def _parse_servers(self, scope: MCPScope, workspace: str) -> Dict[str, MCPServerConfig]:
        data = self.read_raw_config(scope, workspace)
        raw_servers = data.get("mcpServers", {})
        servers: Dict[str, MCPServerConfig] = {}
        if not isinstance(raw_servers, dict):
            return servers
        for name, cfg in raw_servers.items():
            if not isinstance(cfg, dict):
                continue
            srv_type = cfg.get("type") or ("http" if cfg.get("url") and not cfg.get("command") else "stdio")
            if srv_type not in ("stdio", "http", "streamable-http"):
                srv_type = "stdio"
            servers[name] = MCPServerConfig(
                name=name,
                type=srv_type,
                command=cfg.get("command"),
                args=list(cfg.get("args", [])),
                url=cfg.get("url"),
                headers=dict(cfg.get("headers", {})),
                env=dict(cfg.get("env", {})),
                enabled=bool(cfg.get("enabled", True)),
                description=str(cfg.get("description", "")),
                scope=scope,
            )
        return servers

    def get_merged_servers(self, workspace: str = "global") -> Dict[str, MCPServerConfig]:
        """Workspace MCP servers override Global MCP servers on the same name."""
        merged = self._parse_servers("global", "global")
        if workspace and workspace.lower() != "global":
            merged.update(self._parse_servers("workspace", workspace))
        return merged

    def _get_client(self, workspace: str, cfg: MCPServerConfig) -> Any:
        key = f"{cfg.scope}:{workspace if cfg.scope == 'workspace' else 'global'}:{cfg.name}"
        client = self._clients.get(key)
        if client is None:
            client = MCPHttpClient(cfg) if cfg.type in ("http", "streamable-http") else MCPStdioClient(cfg)
            self._clients[key] = client
        return client

    async def discover_tools(self, workspace: str = "global", force_refresh: bool = False) -> List[MCPToolInfo]:
        if not force_refresh and workspace in self._tools_cache:
            return self._tools_cache[workspace]

        servers = self.get_merged_servers(workspace)
        tool_map: Dict[str, MCPToolInfo] = {}
        for name, cfg in servers.items():
            if not cfg.enabled:
                continue
            try:
                client = self._get_client(workspace, cfg)
                tools = await client.list_tools()
                for t in tools:
                    tool_map[f"{t.server}:{t.name}"] = t
            except Exception:
                continue
        result = list(tool_map.values())
        self._tools_cache[workspace] = result
        return result

    async def call_tool(
        self, workspace: str, server: str, tool: str, arguments: Dict[str, Any]
    ) -> str:
        servers = self.get_merged_servers(workspace)
        cfg = servers.get(server)
        if not cfg or not cfg.enabled:
            raise ValueError(f"MCP server '{server}' is not configured or disabled in workspace '{workspace}'.")
        client = self._get_client(workspace, cfg)
        return await client.call_tool(tool, arguments)

    async def reload_scope(self, scope: MCPScope, workspace: str = "global") -> List[MCPToolInfo]:
        prefix = f"{scope}:{workspace if scope == 'workspace' else 'global'}:"
        for key in list(self._clients.keys()):
            if key.startswith(prefix):
                try:
                    await self._clients[key].close()
                except Exception:
                    pass
                self._clients.pop(key, None)
        return await self.discover_tools(workspace, force_refresh=True)

    async def close_all(self) -> None:
        for client in list(self._clients.values()):
            try:
                await client.close()
            except Exception:
                pass
        self._clients.clear()

    def format_mcp_prompt(self, tools: List[MCPToolInfo]) -> str:
        if not tools:
            return ""
        lines = [
            "## Available MCP Tools (Global + Workspace):",
            'To invoke an MCP tool, output: <mcp_call server="SERVER" tool="TOOL">{"arg": "value"}</mcp_call>',
            "<mcp_tools>",
        ]
        for t in tools:
            desc = t.description.replace("\n", " ")[:180]
            lines.append(f'  <tool server="{t.server}" name="{t.name}" scope="{t.scope}">{desc}</tool>')
        lines.append("</mcp_tools>")
        return "\n".join(lines)


MCP_CALL_RE = re.compile(
    r'<mcp_call\s+server="([^"]+)"\s+tool="([^"]+)"\s*>([\s\S]*?)</mcp_call>',
    re.IGNORECASE,
)


def extract_mcp_calls(text: str) -> List[Tuple[str, str, Dict[str, Any]]]:
    """Extract <mcp_call server="..." tool="...">{...}</mcp_call> invocations from LLM output."""
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE)
    calls: List[Tuple[str, str, Dict[str, Any]]] = []
    for match in MCP_CALL_RE.finditer(cleaned):
        server = match.group(1).strip()
        tool = match.group(2).strip()
        raw_args = match.group(3).strip()
        try:
            args = json.loads(raw_args) if raw_args else {}
            if not isinstance(args, dict):
                args = {}
        except Exception:
            args = {}
        calls.append((server, tool, args))
    return calls
