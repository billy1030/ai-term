"""Ollama local provider adapter using OpenAI-compatible /v1 API."""

import asyncio
from typing import AsyncIterator, List, Optional
import httpx
from openai import APIConnectionError, AsyncOpenAI, NotFoundError

from aiterm.providers.base import BaseProvider, ChatMessage
from aiterm.providers.errors import ConnectionError, ModelNotFoundError, ProviderError


class OllamaProvider(BaseProvider):
    def __init__(
        self,
        model: str = "qwen2.5-coder:7b",
        base_url: str = "http://localhost:11434/v1",
        api_key: str = "ollama",
    ) -> None:
        super().__init__(name="ollama", model=model)
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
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
            self._client = AsyncOpenAI(base_url=self.base_url, api_key=self.api_key)
            self._client_loop = current_loop
        return self._client

    def validate_credentials(self) -> None:
        if not self.base_url:
            raise ConnectionError(provider="ollama", url=self.base_url, message="Ollama base_url not configured.")

    async def stream_chat(
        self,
        messages: List[ChatMessage],
        system_prompt: Optional[str] = None,
    ) -> AsyncIterator[str]:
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
            async for chunk in response:
                delta = chunk.choices[0].delta if chunk.choices else None
                if delta and delta.content:
                    yield delta.content
        except (APIConnectionError, httpx.ConnectError) as exc:
            raise ConnectionError(provider="ollama", url=self.base_url) from exc
        except NotFoundError as exc:
            raise ModelNotFoundError(model=self.model, provider="ollama") from exc
        except Exception as exc:
            raise ProviderError(message=f"Ollama error: {exc}") from exc
