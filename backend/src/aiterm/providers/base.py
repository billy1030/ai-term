"""Abstract BaseProvider protocol and conversational message models."""

from abc import ABC, abstractmethod
import asyncio
import time
from typing import AsyncIterator, List, Literal, Optional, Tuple
from pydantic import BaseModel, Field


class ChatMessage(BaseModel):
    """Represents a conversational turn in an AI session."""

    role: Literal["system", "user", "assistant"] = Field(..., description="Message author role")
    content: str = Field(..., description="Message textual content")


class LLMUsage(BaseModel):
    """Token, prompt-cache, and reasoning usage returned by an LLM call."""

    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    reasoning_tokens: int = 0
    estimated: bool = False


class BaseProvider(ABC):
    """Abstract base class for all aiterm model provider adapters."""

    def __init__(self, name: str, model: str) -> None:
        self.name = name
        self.model = model
        self.last_usage: Optional[LLMUsage] = None

    @abstractmethod
    def validate_credentials(self) -> None:
        pass

    @abstractmethod
    async def stream_chat(
        self,
        messages: List[ChatMessage],
        system_prompt: Optional[str] = None,
    ) -> AsyncIterator[str]:
        pass

    async def health_check(self, timeout: float = 8.0) -> Tuple[bool, str]:
        start = time.perf_counter()
        try:
            self.validate_credentials()
            ping_messages = [ChatMessage(role="user", content="ping")]

            async def _ping() -> None:
                agen = self.stream_chat(ping_messages, system_prompt="Reply with 'ok' only.")
                try:
                    async for token in agen:
                        if token:
                            break
                finally:
                    if hasattr(agen, "aclose"):
                        try:
                            await agen.aclose()
                        except Exception:
                            pass

            await asyncio.wait_for(_ping(), timeout=timeout)
            elapsed_ms = (time.perf_counter() - start) * 1000.0
            return (True, f"{elapsed_ms:.0f}ms")
        except asyncio.TimeoutError:
            return (False, f"Timed out after {timeout:.0f}s")
        except Exception as exc:
            return (False, str(exc))
