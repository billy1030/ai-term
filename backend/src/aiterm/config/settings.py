"""Configuration management for aiterm — compatible with aishell config.toml."""

import json
import os
import re
import sys
import tomllib
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Type
from pydantic import BaseModel, ConfigDict, Field
from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
    TomlConfigSettingsSource,
)


def get_default_config_dir() -> Path:
    """Get the default configuration directory."""
    xdg_config = os.environ.get("XDG_CONFIG_HOME")
    if xdg_config:
        return Path(xdg_config) / "aiterm"
    return Path.home() / ".config" / "aiterm"


def get_aishell_config_path() -> Path:
    """Fallback config.toml from aishell (~/.config/aishell/config.toml)."""
    xdg_config = os.environ.get("XDG_CONFIG_HOME")
    if xdg_config:
        return Path(xdg_config) / "aishell" / "config.toml"
    return Path.home() / ".config" / "aishell" / "config.toml"


def get_default_config_path() -> Path:
    """Resolve config.toml path: env var > exe-dir/config.toml > ./config.toml > ~/.config/aiterm/config.toml > ~/.config/aishell/config.toml."""
    custom_path = os.environ.get("AITERM_CONFIG_FILE") or os.environ.get("AISHELL_CONFIG_FILE")
    if custom_path:
        return Path(custom_path)
    if getattr(sys, "frozen", False):
        exe_cfg = Path(sys.executable).resolve().parent / "config.toml"
        if exe_cfg.is_file():
            return exe_cfg
    local_cfg = Path.cwd() / "config.toml"
    if local_cfg.is_file():
        return local_cfg
    aiterm_cfg = get_default_config_dir() / "config.toml"
    if aiterm_cfg.is_file():
        return aiterm_cfg
    aishell_cfg = get_aishell_config_path()
    if aishell_cfg.is_file():
        return aishell_cfg
    return aiterm_cfg


def get_default_state_dir() -> Path:
    """Get the default state directory."""
    xdg_state = os.environ.get("XDG_STATE_HOME")
    if xdg_state:
        return Path(xdg_state) / "aiterm"
    return Path.home() / ".local" / "state" / "aiterm"


def get_default_hosts_path() -> Path:
    """Path to saved SSH host profiles JSON."""
    return get_default_config_dir() / "hosts.json"


def get_default_history_db_path() -> Path:
    """Path to SQLite command audit database."""
    return get_default_state_dir() / "history.db"


class GeneralConfig(BaseModel):
    """General AI SSH terminal configuration."""

    default_provider: str = Field(default="ollama", description="Active AI provider")
    model: str = Field(default="qwen2.5-coder:7b", description="Model name or endpoint identifier")
    theme: str = Field(default="dark", description="Terminal theme: dark or light")
    max_agent_steps: int = Field(default=30, description="Maximum autonomous agent loop steps per goal")
    system_prompt: Optional[str] = Field(default=None, description="Optional custom system prompt")
    auto_approve_safe: bool = Field(
        default=False,
        description="Automatically execute [SAFE] read-only commands without confirmation",
    )
    fallback_provider: Optional[str] = Field(
        default=None,
        description="Backup AI provider used if the primary provider fails",
    )
    fallback_model: Optional[str] = Field(
        default=None,
        description="Backup AI model used with fallback_provider",
    )


class ExecutionConfig(BaseModel):
    """SSH command execution & screen buffer configuration."""

    timeout_seconds: float = Field(default=120.0, description="Command execution timeout")
    max_output_buffer_kb: int = Field(default=50, description="Max in-memory output buffer in KB")
    screen_scrollback_lines: int = Field(default=500, description="Max scrollback lines sent/kept for AI")


class StorageConfig(BaseModel):
    """Audit and history persistence configuration."""

    history_db_path: Path = Field(
        default_factory=get_default_history_db_path,
        description="Path to SQLite history database",
    )
    hosts_path: Path = Field(
        default_factory=get_default_hosts_path,
        description="Path to saved SSH host profiles JSON",
    )
    max_history_records: int = Field(default=10000, description="FIFO history retention limit")


class ProviderConfig(BaseModel):
    """Individual provider settings."""

    api_key: Optional[str] = Field(default=None, description="API key or token")
    base_url: Optional[str] = Field(default=None, description="Custom endpoint base URL")
    model: Optional[str] = Field(default=None, description="Default model for this provider")


class ProvidersConfig(BaseModel):
    """AI providers collection, supporting standard and arbitrary custom providers."""

    model_config = ConfigDict(extra="allow")

    gemini: ProviderConfig = Field(default_factory=ProviderConfig)
    openai: ProviderConfig = Field(default_factory=ProviderConfig)
    anthropic: ProviderConfig = Field(default_factory=ProviderConfig)
    ollama: ProviderConfig = Field(
        default_factory=lambda: ProviderConfig(base_url="http://localhost:11434/v1")
    )
    minimax: ProviderConfig = Field(
        default_factory=lambda: ProviderConfig(base_url="https://api.minimaxi.com/v1")
    )

    def get_provider_config(self, name: str) -> ProviderConfig:
        """Get provider config by name, returning custom extra config or default."""
        name_lower = name.lower()
        if hasattr(self, name_lower):
            val = getattr(self, name_lower)
            if isinstance(val, ProviderConfig):
                return val
        extra = getattr(self, "__pydantic_extra__", {}) or {}
        if name_lower in extra:
            raw = extra[name_lower]
            if isinstance(raw, dict):
                return ProviderConfig(**raw)
            if isinstance(raw, ProviderConfig):
                return raw
        return ProviderConfig()

    def list_configured_providers(
        self,
        default_provider: Optional[str] = None,
        fallback_provider: Optional[str] = None,
    ) -> List[str]:
        """Return only providers actually configured in config.toml (plus default/fallback)."""
        names: List[str] = []

        def _add(name: Optional[str]) -> None:
            if not name:
                return
            key = name.strip().lower()
            if key and key not in names:
                names.append(key)

        _add(default_provider)
        _add(fallback_provider)

        # Custom providers defined in [providers.<name>]
        extra = getattr(self, "__pydantic_extra__", {}) or {}
        for k in extra:
            _add(k)

        # Built-in providers only if explicitly configured with an api_key or model
        for builtin in ("ollama", "minimax", "openai", "gemini", "anthropic"):
            cfg = getattr(self, builtin, None)
            if isinstance(cfg, ProviderConfig) and (cfg.api_key or cfg.model):
                _add(builtin)

        return names or ["ollama"]


class AitermSettings(BaseSettings):
    """Layered configuration for aiterm (compatible with aishell config.toml)."""

    model_config = SettingsConfigDict(
        env_prefix="AITERM_",
        env_nested_delimiter="__",
        extra="ignore",
    )

    config_file: Optional[Path] = Field(default=None, exclude=True)

    general: GeneralConfig = Field(default_factory=GeneralConfig)
    execution: ExecutionConfig = Field(default_factory=ExecutionConfig)
    storage: StorageConfig = Field(default_factory=StorageConfig)
    providers: ProvidersConfig = Field(default_factory=ProvidersConfig)

    def model_post_init(self, __context: Any) -> None:
        if not self.providers.gemini.api_key:
            self.providers.gemini.api_key = os.environ.get("GEMINI_API_KEY")
        if not self.providers.openai.api_key:
            self.providers.openai.api_key = os.environ.get("OPENAI_API_KEY")
        if not self.providers.anthropic.api_key:
            self.providers.anthropic.api_key = os.environ.get("ANTHROPIC_API_KEY")
        if not self.providers.minimax.api_key:
            self.providers.minimax.api_key = os.environ.get("MINIMAX_API_KEY")

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: Type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> Tuple[PydanticBaseSettingsSource, ...]:
        config_path = get_default_config_path()
        toml_source = TomlConfigSettingsSource(
            settings_cls, toml_file=config_path if config_path.is_file() else None
        )
        return (init_settings, env_settings, toml_source)


def load_settings(config_path: Optional[Path] = None) -> AitermSettings:
    """Load settings from the specified or default config file path."""
    if config_path and config_path.is_file():
        os.environ["AITERM_CONFIG_FILE"] = str(config_path)
    return AitermSettings()


get_settings = load_settings


# ---------------------------------------------------------------------------
# Safe config.toml read / update / atomic write helpers
# ---------------------------------------------------------------------------

_BARE_TOML_KEY_RE = re.compile(r"^[A-Za-z0-9_-]+$")
_PROVIDER_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,47}$")


def mask_api_key(key: Optional[str]) -> str:
    """Return a masked preview of an API key (never expose plaintext over HTTP)."""
    if not key:
        return ""
    raw = key.strip()
    if len(raw) <= 8:
        return "*" * max(4, len(raw))
    return f"{raw[:4]}...{raw[-4:]}"


def _format_toml_key(key: str) -> str:
    if _BARE_TOML_KEY_RE.match(key):
        return key
    return json.dumps(key)


def _format_toml_value(val: Any) -> str:
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, int):
        return str(val)
    if isinstance(val, float):
        return repr(val)
    if isinstance(val, Path):
        return json.dumps(str(val))
    if isinstance(val, str):
        return json.dumps(val)
    if isinstance(val, (list, tuple)):
        return "[" + ", ".join(_format_toml_value(item) for item in val) + "]"
    return json.dumps(str(val))


def _serialize_toml_table(data: Dict[str, Any], prefix: Tuple[str, ...] = ()) -> List[str]:
    lines: List[str] = []
    scalars: List[Tuple[str, Any]] = []
    subtables: List[Tuple[str, Dict[str, Any]]] = []
    for k, v in data.items():
        if v is None:
            continue
        if isinstance(v, dict):
            subtables.append((k, v))
        else:
            scalars.append((k, v))

    if prefix and (scalars or not subtables):
        header = ".".join(_format_toml_key(part) for part in prefix)
        lines.append(f"[{header}]")
    for k, v in scalars:
        lines.append(f"{_format_toml_key(k)} = {_format_toml_value(v)}")
    if scalars and subtables:
        lines.append("")

    for idx, (k, sub) in enumerate(subtables):
        sub_lines = _serialize_toml_table(sub, prefix + (k,))
        if sub_lines:
            if lines and lines[-1] != "":
                lines.append("")
            lines.extend(sub_lines)
            if idx < len(subtables) - 1:
                lines.append("")
    return lines


def read_raw_config_toml(config_path: Optional[Path] = None) -> Dict[str, Any]:
    """Read existing config.toml into a plain nested dict (or empty dict if missing)."""
    path = config_path or get_default_config_path()
    if not path.is_file():
        return {}
    with path.open("rb") as f:
        return tomllib.load(f)


def write_raw_config_toml(data: Dict[str, Any], config_path: Optional[Path] = None) -> Path:
    """Atomically write nested dict to config.toml."""
    path = config_path or get_default_config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    # Keep well-known top-level sections in a clean, readable order
    ordered: Dict[str, Any] = {}
    for section in ("general", "execution", "storage", "providers"):
        if section in data:
            ordered[section] = data[section]
    for k, v in data.items():
        if k not in ordered:
            ordered[k] = v

    content = "\n".join(_serialize_toml_table(ordered)).rstrip() + "\n"
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(content, encoding="utf-8")
    os.replace(tmp_path, path)
    return path


def normalize_provider_name(name: str) -> str:
    cleaned = name.strip().lower()
    if not cleaned or not _PROVIDER_NAME_RE.match(cleaned):
        raise ValueError(
            "Provider name must be 1–48 lowercase letters, digits, hyphens, or underscores (e.g. openai, deepseek, my-llm)."
        )
    return cleaned


def upsert_provider_in_config(
    name: str,
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
    clear_api_key: bool = False,
    model: Optional[str] = None,
    set_as_default: bool = False,
    set_as_fallback: bool = False,
    config_path: Optional[Path] = None,
) -> Path:
    """Add or update [providers.<name>] in config.toml and optionally set as default/fallback."""
    pname = normalize_provider_name(name)
    data = read_raw_config_toml(config_path)
    providers = data.setdefault("providers", {})
    if not isinstance(providers, dict):
        providers = {}
        data["providers"] = providers

    existing = providers.get(pname)
    entry: Dict[str, Any] = dict(existing) if isinstance(existing, dict) else {}

    if base_url is not None:
        cleaned_url = base_url.strip()
        if cleaned_url:
            entry["base_url"] = cleaned_url
        else:
            entry.pop("base_url", None)

    if clear_api_key:
        entry.pop("api_key", None)
    elif api_key is not None and api_key.strip():
        entry["api_key"] = api_key.strip()

    if model is not None:
        cleaned_model = model.strip()
        if cleaned_model:
            entry["model"] = cleaned_model
        else:
            entry.pop("model", None)

    providers[pname] = entry

    general = data.setdefault("general", {})
    if not isinstance(general, dict):
        general = {}
        data["general"] = general

    if set_as_default:
        general["default_provider"] = pname
        if entry.get("model"):
            general["model"] = entry["model"]
    if set_as_fallback:
        general["fallback_provider"] = pname
        if entry.get("model"):
            general["fallback_model"] = entry["model"]

    return write_raw_config_toml(data, config_path)


def delete_provider_in_config(name: str, config_path: Optional[Path] = None) -> Tuple[bool, Path]:
    """Remove [providers.<name>] from config.toml."""
    pname = normalize_provider_name(name)
    data = read_raw_config_toml(config_path)
    providers = data.get("providers")
    removed = False
    if isinstance(providers, dict) and pname in providers:
        del providers[pname]
        removed = True

    general = data.get("general")
    if isinstance(general, dict):
        if str(general.get("fallback_provider", "")).strip().lower() == pname:
            general.pop("fallback_provider", None)
            general.pop("fallback_model", None)
        if str(general.get("default_provider", "")).strip().lower() == pname:
            remaining = list(providers.keys()) if isinstance(providers, dict) else []
            if remaining:
                general["default_provider"] = remaining[0]
                next_model = providers[remaining[0]].get("model") if isinstance(providers[remaining[0]], dict) else None
                if next_model:
                    general["model"] = next_model
            else:
                general.pop("default_provider", None)

    saved_path = write_raw_config_toml(data, config_path)
    return removed, saved_path


def update_general_in_config(
    default_provider: Optional[str] = None,
    model: Optional[str] = None,
    fallback_provider: Optional[str] = None,
    clear_fallback: bool = False,
    max_agent_steps: Optional[int] = None,
    auto_approve_safe: Optional[bool] = None,
    config_path: Optional[Path] = None,
) -> Path:
    """Update [general] settings in config.toml."""
    data = read_raw_config_toml(config_path)
    general = data.setdefault("general", {})
    if not isinstance(general, dict):
        general = {}
        data["general"] = general

    if default_provider is not None and default_provider.strip():
        general["default_provider"] = normalize_provider_name(default_provider)
    if model is not None:
        cleaned_model = model.strip()
        if cleaned_model:
            general["model"] = cleaned_model
    if clear_fallback:
        general.pop("fallback_provider", None)
        general.pop("fallback_model", None)
    elif fallback_provider is not None:
        cleaned_fb = fallback_provider.strip()
        if cleaned_fb:
            general["fallback_provider"] = normalize_provider_name(cleaned_fb)
        else:
            general.pop("fallback_provider", None)
            general.pop("fallback_model", None)
    if max_agent_steps is not None and max_agent_steps > 0:
        general["max_agent_steps"] = int(max_agent_steps)
    if auto_approve_safe is not None:
        general["auto_approve_safe"] = bool(auto_approve_safe)

    return write_raw_config_toml(data, config_path)
