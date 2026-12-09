"""Anthropic Claude provider adapter."""

import os
from typing import AsyncIterator, List, Optional
import httpx
from anthropic import (
    APIConnectionError,
    AsyncAnthropic,
    AuthenticationError as AnthropicAuthError,
    RateLimitError as AnthropicRateLimitError,
)

from aiterm.providers.base import BaseProvider, ChatMessage, LLMUsage
from aiterm.providers.errors import AuthenticationError, ConnectionError, ProviderError, RateLimitError


class AnthropicProvider(BaseProvider):
    def __init__(
        self,
        model: str = "claude-3-5-sonnet-20241022",
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
    ) -> None:
        super().__init__(name="anthropic", model=model)
        self.api_key = api_key if api_key is not None else os.environ.get("ANTHROPIC_API_KEY")
        self.base_url = base_url
        self._client: Optional[AsyncAnthropic] = None

    def _get_client(self) -> AsyncAnthropic:
        if self._client is None:
            self.validate_credentials()
            self._client = AsyncAnthropic(api_key=self.api_key, base_url=self.base_url)
        return self._client

    def validate_credentials(self) -> None:
        if not self.api_key or not self.api_key.strip():
            raise AuthenticationError(provider="anthropic", message="Anthropic API key is missing.")

    async def stream_chat(
        self,
        messages: List[ChatMessage],
        system_prompt: Optional[str] = None,
    ) -> AsyncIterator[str]:
        client = self._get_client()
        self.last_usage = None
        payload = [
            {"role": "user" if msg.role in ("user", "system") else "assistant", "content": msg.content}
            for msg in messages
        ]
        try:
            async with client.messages.stream(
                max_tokens=2048,
                model=self.model,
                messages=payload,
                system=system_prompt or "",
            ) as stream:
                async for text in stream.text_stream:
                    yield text
                try:
                    final_msg = await stream.get_final_message()
                    u = getattr(final_msg, "usage", None)
                    if u is not None:
                        in_tok = int(getattr(u, "input_tokens", 0) or 0)
                        out_tok = int(getattr(u, "output_tokens", 0) or 0)
                        c_read = int(getattr(u, "cache_read_input_tokens", 0) or 0)
                        c_write = int(getattr(u, "cache_creation_input_tokens", 0) or 0)
                        self.last_usage = LLMUsage(
                            input_tokens=in_tok + c_read + c_write,
                            output_tokens=out_tok,
                            total_tokens=in_tok + c_read + c_write + out_tok,
                            cache_read_tokens=c_read,
                            cache_write_tokens=c_write,
                            estimated=False,
                        )
                except Exception:
                    pass
        except AnthropicAuthError as exc:
            raise AuthenticationError(provider="anthropic", message=f"Anthropic auth failed: {exc}") from exc
        except AnthropicRateLimitError as exc:
            raise RateLimitError(provider="anthropic", message=f"Anthropic rate limit: {exc}") from exc
        except (APIConnectionError, httpx.ConnectError) as exc:
            raise ConnectionError(provider="anthropic", url=self.base_url or "https://api.anthropic.com") from exc
        except Exception as exc:
            raise ProviderError(message=f"Anthropic error: {exc}") from exc
