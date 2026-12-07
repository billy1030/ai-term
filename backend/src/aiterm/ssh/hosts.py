"""Saved SSH host profiles store and ~/.ssh/config importer."""

import json
import os
import re
import uuid
from pathlib import Path
from typing import List, Literal, Optional
from pydantic import BaseModel, Field

from aiterm.config.settings import get_default_hosts_path


class HostProfile(BaseModel):
    id: str = Field(default_factory=lambda: uuid.uuid4().hex[:12])
    name: str
    host: str
    port: int = 22
    username: str = "root"
    auth_type: Literal["password", "key", "agent"] = "password"
    private_key_path: Optional[str] = None
    password: Optional[str] = None
    group: str = "Default"
    workspace: str = "workspace-linux"
    notes: str = ""
    source: Literal["saved", "ssh_config"] = "saved"


class HostManager:
    """Manages saved SSH host profiles and imports ~/.ssh/config."""

    def __init__(self, hosts_path: Optional[Path] = None) -> None:
        self.hosts_path = hosts_path or get_default_hosts_path()

    def _ensure_parent(self) -> None:
        self.hosts_path.parent.mkdir(parents=True, exist_ok=True)

    def list_hosts(self) -> List[HostProfile]:
        if not self.hosts_path.is_file():
            return []
        try:
            raw = json.loads(self.hosts_path.read_text(encoding="utf-8"))
            return [HostProfile.model_validate(item) for item in raw]
        except Exception:
            return []

    def save_hosts(self, hosts: List[HostProfile]) -> None:
        self._ensure_parent()
        payload = [h.model_dump() for h in hosts]
        self.hosts_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    def upsert_host(self, profile: HostProfile) -> HostProfile:
        hosts = self.list_hosts()
        for idx, existing in enumerate(hosts):
            if existing.id == profile.id:
                hosts[idx] = profile
                self.save_hosts(hosts)
                return profile
        hosts.append(profile)
        self.save_hosts(hosts)
        return profile

    def delete_host(self, host_id: str) -> bool:
        hosts = self.list_hosts()
        filtered = [h for h in hosts if h.id != host_id]
        if len(filtered) == len(hosts):
            return False
        self.save_hosts(filtered)
        return True

    def parse_ssh_config(self, ssh_config_path: Optional[Path] = None) -> List[HostProfile]:
        """Parse OpenSSH ~/.ssh/config entries into HostProfile objects."""
        cfg_path = ssh_config_path or (Path.home() / ".ssh" / "config")
        if not cfg_path.is_file():
            return []

        profiles: List[HostProfile] = []
        current_aliases: List[str] = []
        current_data: dict[str, str] = {}

        def _flush() -> None:
            for alias in current_aliases:
                if "*" in alias or "?" in alias or alias.startswith("!"):
                    continue
                hostname = current_data.get("hostname", alias)
                user = current_data.get("user", os.environ.get("USERNAME") or os.environ.get("USER") or "root")
                try:
                    port = int(current_data.get("port", "22"))
                except ValueError:
                    port = 22
                identity = current_data.get("identityfile")
                if identity:
                    identity = str(Path(identity).expanduser())
                profiles.append(
                    HostProfile(
                        id=f"sshcfg-{re.sub(r'[^a-zA-Z0-9_-]', '_', alias)}",
                        name=alias,
                        host=hostname,
                        port=port,
                        username=user,
                        auth_type="key" if identity else "agent",
                        private_key_path=identity,
                        group="SSH Config",
                        source="ssh_config",
                    )
                )

        for raw_line in cfg_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            parts = re.split(r"[\s=]+", line, maxsplit=1)
            if len(parts) < 2:
                continue
            key, value = parts[0].lower(), parts[1].strip().strip('"')
            if key == "host":
                if current_aliases:
                    _flush()
                current_aliases = value.split()
                current_data = {}
            else:
                if key not in current_data:
                    current_data[key] = value

        if current_aliases:
            _flush()
        return profiles

    def import_ssh_config(self, ssh_config_path: Optional[Path] = None) -> List[HostProfile]:
        """Import non-duplicate hosts from ~/.ssh/config into saved hosts.json."""
        discovered = self.parse_ssh_config(ssh_config_path)
        existing = self.list_hosts()
        existing_keys = {(h.host, h.port, h.username, h.name) for h in existing}
        added: List[HostProfile] = []
        for item in discovered:
            sig = (item.host, item.port, item.username, item.name)
            if sig not in existing_keys:
                item.source = "saved"
                existing.append(item)
                added.append(item)
                existing_keys.add(sig)
        if added:
            self.save_hosts(existing)
        return added
