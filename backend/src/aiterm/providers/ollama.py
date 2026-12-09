"""Ollama local provider adapter using OpenAI-compatible /v1 API."""

import asyncio
from typing import AsyncIterator, List, Optional
import httpx
from openai import APIConnectionError, AsyncOpenAI, NotFoundError

from aiterm.providers.base import BaseProvider, ChatMessage, LLMUsage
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
        self.last_usage = None
        input_chars = sum(len(m["content"]) for m in payload)
        output_chars = 0
        try:
            response = await self._get_client().chat.completions.create(
                model=self.model,
                messages=payload,
                stream=True,
                stream_options={"include_usage": True},
            )
            async for chunk in response:
                usage_obj = getattr(chunk, "usage", None)
                if usage_obj is not None:
                    p_tok = int(getattr(usage_obj, "prompt_tokens", 0) or 0)
                    c_tok = int(getattr(usage_obj, "completion_tokens", 0) or 0)
                    t_tok = int(getattr(usage_obj, "total_tokens", 0) or (p_tok + c_tok))
                    self.last_usage = LLMUsage(
                        input_tokens=p_tok,
                        output_tokens=c_tok,
                        total_tokens=t_tok,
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
        except (APIConnectionError, httpx.ConnectError) as exc:
            raise ConnectionError(provider="ollama", url=self.base_url) from exc
        except NotFoundError as exc:
            raise ModelNotFoundError(model=self.model, provider="ollama") from exc
        except Exception as exc:
            raise ProviderError(message=f"Ollama error: {exc}") from exc
