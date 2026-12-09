"""Google Gemini provider adapter using google-genai SDK."""

import os
from typing import AsyncIterator, List, Optional
from google import genai
from google.genai import types
from google.genai.errors import APIError

from aiterm.providers.base import BaseProvider, ChatMessage, LLMUsage
from aiterm.providers.errors import AuthenticationError, ProviderError, RateLimitError


class GeminiProvider(BaseProvider):
    def __init__(self, model: str = "gemini-2.0-flash", api_key: Optional[str] = None) -> None:
        super().__init__(name="gemini", model=model)
        self.api_key = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY")
        self._client: Optional[genai.Client] = None

    def _get_client(self) -> genai.Client:
        if self._client is None:
            self.validate_credentials()
            self._client = genai.Client(api_key=self.api_key)
        return self._client

    def validate_credentials(self) -> None:
        if not self.api_key or not self.api_key.strip():
            raise AuthenticationError(provider="gemini", message="Google Gemini API key is missing.")

    async def stream_chat(
        self,
        messages: List[ChatMessage],
        system_prompt: Optional[str] = None,
    ) -> AsyncIterator[str]:
        client = self._get_client()
        contents = [
            types.Content(
                role="model" if msg.role == "assistant" else "user",
                parts=[types.Part.from_text(text=msg.content)],
            )
            for msg in messages
        ]
        config = types.GenerateContentConfig(system_instruction=system_prompt, temperature=0.2) if system_prompt else None

        try:
            self.last_usage = None
            response = await client.aio.models.generate_content_stream(
                model=self.model,
                contents=contents,
                config=config,
            )
            async for chunk in response:
                um = getattr(chunk, "usage_metadata", None)
                if um is not None:
                    in_tok = int(getattr(um, "prompt_token_count", 0) or 0)
                    out_tok = int(getattr(um, "candidates_token_count", 0) or 0)
                    tot_tok = int(getattr(um, "total_token_count", 0) or (in_tok + out_tok))
                    c_read = int(getattr(um, "cached_content_token_count", 0) or 0)
                    think_tok = int(getattr(um, "thoughts_token_count", 0) or 0)
                    self.last_usage = LLMUsage(
                        input_tokens=in_tok,
                        output_tokens=out_tok,
                        total_tokens=tot_tok,
                        cache_read_tokens=c_read,
                        reasoning_tokens=think_tok,
                        estimated=False,
                    )
                if chunk.text:
                    yield chunk.text
        except APIError as exc:
            if exc.code in (401, 403):
                raise AuthenticationError(provider="gemini", message=f"Gemini auth failed: {exc}") from exc
            if exc.code == 429:
                raise RateLimitError(provider="gemini", message=f"Gemini rate limit: {exc}") from exc
            raise ProviderError(message=f"Gemini API error ({exc.code}): {exc}") from exc
        except Exception as exc:
            raise ProviderError(message=f"Gemini error: {exc}") from exc
