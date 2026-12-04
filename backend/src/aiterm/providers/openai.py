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

from aiterm.providers.base import BaseProvider, ChatMessage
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
        payload = []
        if system_prompt:
            payload.append({"role": "system", "content": system_prompt})
        for msg in messages:
            payload.append({"role": msg.role, "content": msg.content})

        try:
            response = await self._get_client().chat.completions.create(
                model=self.model,
                messages=payload,
                stream=True,
            )
            async with response:
                async for chunk in response:
                    delta = chunk.choices[0].delta if chunk.choices else None
                    if delta and delta.content:
                        yield delta.content
        except OpenAIAuthError as exc:
            raise AuthenticationError(provider=self.name, message=f"{self.name} auth failed: {exc}") from exc
        except OpenAIRateLimitError as exc:
            raise RateLimitError(provider=self.name, message=f"{self.name} rate limit: {exc}") from exc
        except (APIConnectionError, httpx.ConnectError) as exc:
            raise ConnectionError(provider=self.name, url=self.base_url or "https://api.openai.com/v1") from exc
        except Exception as exc:
            raise ProviderError(message=f"{self.name} error: {exc}") from exc
