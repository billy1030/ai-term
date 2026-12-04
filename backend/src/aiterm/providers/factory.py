"""Provider factory resolving standard and custom OpenAI-compatible providers."""

import os
from typing import Dict, Optional

from aiterm.config.settings import AitermSettings, get_settings
from aiterm.providers.anthropic import AnthropicProvider
from aiterm.providers.base import BaseProvider
from aiterm.providers.gemini import GeminiProvider
from aiterm.providers.ollama import OllamaProvider
from aiterm.providers.openai import OpenAIProvider

_DEFAULT_MODELS: Dict[str, str] = {
    "ollama": "qwen2.5-coder:7b",
    "gemini": "gemini-2.0-flash",
    "openai": "gpt-4o",
    "anthropic": "claude-3-5-sonnet-20241022",
    "minimax": "MiniMax-M3.1-Flash",
}


def get_provider(
    name: Optional[str] = None,
    model: Optional[str] = None,
    settings: Optional[AitermSettings] = None,
    validate: bool = True,
) -> BaseProvider:
    conf = settings or get_settings()
    provider_name = (name or conf.general.default_provider).strip().lower()
    provider_cfg = conf.providers.get_provider_config(provider_name)

    target_model = model
    if not target_model:
        if provider_cfg.model:
            target_model = provider_cfg.model
        elif conf.general.default_provider.lower() == provider_name and conf.general.model:
            target_model = conf.general.model
        else:
            target_model = _DEFAULT_MODELS.get(provider_name, "default")

    provider: BaseProvider
    if provider_name == "ollama":
        provider = OllamaProvider(
            model=target_model,
            base_url=conf.providers.ollama.base_url or "http://localhost:11434/v1",
        )
    elif provider_name == "gemini":
        provider = GeminiProvider(model=target_model, api_key=conf.providers.gemini.api_key)
    elif provider_name == "openai":
        provider = OpenAIProvider(
            name="openai",
            model=target_model,
            api_key=conf.providers.openai.api_key,
            base_url=conf.providers.openai.base_url,
        )
    elif provider_name == "minimax":
        minimax_cfg = conf.providers.get_provider_config("minimax")
        provider = OpenAIProvider(
            name="minimax",
            model=target_model,
            api_key=minimax_cfg.api_key or os.environ.get("MINIMAX_API_KEY"),
            base_url=minimax_cfg.base_url or "https://api.minimaxi.com/v1",
        )
    elif provider_name in ("anthropic", "claude"):
        provider = AnthropicProvider(
            model=target_model,
            api_key=conf.providers.anthropic.api_key,
            base_url=conf.providers.anthropic.base_url,
        )
    else:
        custom_cfg = conf.providers.get_provider_config(provider_name)
        env_prefix = provider_name.upper().replace("-", "_")
        provider = OpenAIProvider(
            name=provider_name,
            model=target_model,
            api_key=custom_cfg.api_key or os.environ.get(f"{env_prefix}_API_KEY") or os.environ.get("OPENAI_API_KEY"),
            base_url=custom_cfg.base_url or os.environ.get(f"{env_prefix}_BASE_URL") or os.environ.get("OPENAI_BASE_URL"),
        )

    if validate:
        provider.validate_credentials()
    return provider
