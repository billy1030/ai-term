"""Exception hierarchy for AI providers."""

from typing import Optional


class ProviderError(Exception):
    def __init__(self, message: str, guidance: Optional[str] = None) -> None:
        super().__init__(message)
        self.message = message
        self.guidance = guidance or ""

    def __str__(self) -> str:
        if self.guidance:
            return f"{self.message}\nGuidance: {self.guidance}"
        return self.message


class AuthenticationError(ProviderError):
    ENV_VAR_MAP = {
        "gemini": "GEMINI_API_KEY",
        "openai": "OPENAI_API_KEY",
        "anthropic": "ANTHROPIC_API_KEY",
        "minimax": "MINIMAX_API_KEY",
    }

    def __init__(self, provider: str, message: Optional[str] = None) -> None:
        p_lower = provider.lower()
        env_var = self.ENV_VAR_MAP.get(p_lower, f"{provider.upper()}_API_KEY")
        guidance = (
            f"Set {env_var} or configure [providers.{p_lower}] in "
            f"~/.config/aiterm/config.toml (or ~/.config/aishell/config.toml)."
        )
        super().__init__(message or f"Authentication failed for provider '{provider}'.", guidance=guidance)
        self.provider = provider


class ConnectionError(ProviderError):
    def __init__(self, provider: str, url: Optional[str] = None, message: Optional[str] = None) -> None:
        target = f" at {url}" if url else ""
        guidance = f"Check connectivity to {provider}{target}."
        super().__init__(message or f"Could not connect to {provider}{target}.", guidance=guidance)
        self.provider = provider
        self.url = url


class RateLimitError(ProviderError):
    def __init__(self, provider: str, message: Optional[str] = None) -> None:
        super().__init__(
            message or f"Rate limit exceeded for {provider}.",
            guidance="Wait briefly or switch to another provider in Settings.",
        )
        self.provider = provider


class ModelNotFoundError(ProviderError):
    def __init__(self, model: str, provider: str, message: Optional[str] = None) -> None:
        super().__init__(
            message or f"Model '{model}' not found on provider '{provider}'.",
            guidance=f"Verify the model name '{model}' in config.toml.",
        )
        self.model = model
        self.provider = provider
