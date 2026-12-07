"""Configuration management for aiterm — compatible with aishell config.toml."""

import os
import sys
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
