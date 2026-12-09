"""OpenAI & OpenAI-compatible provider adapter (OpenAI, MiniMax, DeepSeek, NVIDIA, etc.)."""

import asyncio
import os
from typing import AsyncIterator, List, Optional
import httpx
from openai import AsyncOpenAI
from openai import (
    APIConnectionError,
    AuthenticationError as OpenAIAuthError,
    RateLimitError as OpenAIRateLimitError,
)

from aiterm.providers.base import BaseProvider, ChatMessage, LLMUsage
from aiterm.providers.errors import (
    AuthenticationError,
    ConnectionError,
    ProviderError,
    RateLimitError,
)


class OpenAIProvider(BaseProvider):
    def __init__(
        self,
        model: str = "gpt-4o",
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        name: str = "openai",
    ) -> None:
        super().__init__(name=name, model=model)
        if api_key is not None:
            self.api_key = api_key
        else:
            self.api_key = os.environ.get(f"{name.upper()}_API_KEY") or os.environ.get("OPENAI_API_KEY")
        self.base_url = base_url
        self._client: Optional[AsyncOpenAI] = None
        self._client_loop = None

    def _get_client(self) -> AsyncOpenAI:
        try:
            current_loop = asyncio.get_running_loop()
        except RuntimeError:
            current_loop = None
        if self._client is not None and self._client_loop is not current_loop:
            self._client = None
        if self._client is None:
            self.validate_credentials()
            self._client = AsyncOpenAI(api_key=self.api_key, base_url=self.base_url)
            self._client_loop = current_loop
        return self._client

    def validate_credentials(self) -> None:
        if not self.api_key or not self.api_key.strip():
            raise AuthenticationError(provider=self.name, message=f"{self.name.capitalize()} API key is missing.")

    async def stream_chat(
        self,
        messages: List[ChatMessage],
        system_prompt: Optional[str] = None,
    ) -> AsyncIterator[str]:
        self.validate_credentials()
        self.last_usage = None
        payload = []
        if system_prompt:
            payload.append({"role": "system", "content": system_prompt})
        for msg in messages:
            payload.append({"role": msg.role, "content": msg.content})

        input_chars = sum(len(m["content"]) for m in payload)
        output_chars = 0

        try:
            client = self._get_client()
            try:
                response = await client.chat.completions.create(
                    model=self.model,
                    messages=payload,
                    stream=True,
                    stream_options={"include_usage": True},
                )
            except Exception as opt_exc:
                # Some OpenAI-compatible gateways reject stream_options; retry without it
                if "stream_options" in str(opt_exc).lower() or "400" in str(opt_exc):
                    response = await client.chat.completions.create(
                        model=self.model,
                        messages=payload,
                        stream=True,
                    )
                else:
                    raise

            async with response:
                async for chunk in response:
                    usage_obj = getattr(chunk, "usage", None)
                    if usage_obj is not None:
                        p_tok = int(getattr(usage_obj, "prompt_tokens", 0) or 0)
                        c_tok = int(getattr(usage_obj, "completion_tokens", 0) or 0)
                        t_tok = int(getattr(usage_obj, "total_tokens", 0) or (p_tok + c_tok))
                        p_details = getattr(usage_obj, "prompt_tokens_details", None)
                        c_details = getattr(usage_obj, "completion_tokens_details", None)
                        cache_read = int(
                            (getattr(p_details, "cached_tokens", 0) if p_details else 0)
                            or getattr(usage_obj, "prompt_cache_hit_tokens", 0)
                            or getattr(usage_obj, "cache_read_input_tokens", 0)
                            or 0
                        )
                        cache_write = int(
                            getattr(usage_obj, "cache_creation_input_tokens", 0)
                            or (getattr(p_details, "cache_creation_tokens", 0) if p_details else 0)
                            or 0
                        )
                        reasoning = int(
                            (getattr(c_details, "reasoning_tokens", 0) if c_details else 0)
                            or 0
                        )
                        self.last_usage = LLMUsage(
                            input_tokens=p_tok,
                            output_tokens=c_tok,
                            total_tokens=t_tok,
                            cache_read_tokens=cache_read,
                            cache_write_tokens=cache_write,
                            reasoning_tokens=reasoning,
                            estimated=False,
                        )
                    delta = chunk.choices[0].delta if chunk.choices else None
                    if delta and delta.content:
                        output_chars += len(delta.content)
                        yield delta.content

            if self.last_usage is None:
                est_in = max(1, input_chars // 4)
                est_out = max(1, output_chars // 4) if output_chars else 0
                self.last_usage = LLMUsage(
                    input_tokens=est_in,
                    output_tokens=est_out,
                    total_tokens=est_in + est_out,
                    estimated=True,
                )
        except OpenAIAuthError as exc:
            raise AuthenticationError(provider=self.name, message=f"{self.name} auth failed: {exc}") from exc
        except OpenAIRateLimitError as exc:
            raise RateLimitError(provider=self.name, message=f"{self.name} rate limit: {exc}") from exc
        except (APIConnectionError, httpx.ConnectError) as exc:
            raise ConnectionError(provider=self.name, url=self.base_url or "https://api.openai.com/v1") from exc
        except Exception as exc:
            raise ProviderError(message=f"{self.name} error: {exc}") from exc
