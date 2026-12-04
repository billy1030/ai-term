"""VT100 terminal screen mirror using pyte so AI can see the exact live screen output."""

from collections import deque
from typing import List
import pyte

from aiterm.privacy.guard import PrivacyGuard


class TerminalScreenMirror:
    """Maintains an ANSI-rendered virtual terminal screen + rolling history."""

    def __init__(self, cols: int = 120, rows: int = 36, max_history: int = 500) -> None:
        self.cols = cols
        self.rows = rows
        self.screen = pyte.HistoryScreen(cols, rows, history=max_history)
        self.stream = pyte.Stream(self.screen)
        self._raw_chunks: deque[str] = deque(maxlen=400)

    def feed(self, data: str) -> None:
        """Feed raw UTF-8 terminal output into the VT100 emulator."""
        if not data:
            return
        self._raw_chunks.append(data)
        try:
            self.stream.feed(data)
        except Exception:
            # Never crash PTY streaming on malformed escape sequences
            pass

    def resize(self, cols: int, rows: int) -> None:
        if cols > 0 and rows > 0:
            self.cols = cols
            self.rows = rows
            try:
                self.screen.resize(rows, cols)
            except Exception:
                pass

    def get_visible_lines(self) -> List[str]:
        """Return currently visible screen lines with trailing whitespace trimmed."""
        lines = [line.rstrip() for line in self.screen.display]
        while lines and not lines[-1]:
            lines.pop()
        return lines

    def get_scrollback_lines(self, max_history_lines: int = 80) -> List[str]:
        """Return recent scrolled-off lines above the visible viewport."""
        history_top = list(self.screen.history.top)
        if not history_top:
            return []
        recent = history_top[-max_history_lines:]
        rendered: List[str] = []
        for row_dict in recent:
            if not row_dict:
                rendered.append("")
                continue
            max_col = max(row_dict.keys())
            chars = [row_dict.get(i).data if i in row_dict else " " for i in range(max_col + 1)]
            rendered.append("".join(chars).rstrip())
        return rendered

    def get_ai_snapshot(self, max_total_lines: int = 120, redact: bool = True) -> str:
        """Return a clean, redacted snapshot of recent scrollback + current visible screen."""
        visible = self.get_visible_lines()
        remaining = max(0, max_total_lines - len(visible))
        scrollback = self.get_scrollback_lines(remaining) if remaining > 0 else []
        combined = scrollback + visible
        text = "\n".join(combined).strip()
        if redact:
            text = PrivacyGuard.redact_credentials(text)
        return text
