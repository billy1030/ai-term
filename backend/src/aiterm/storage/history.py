"""SQLite command audit log for AI-executed SSH commands."""

import sqlite3
import time
from pathlib import Path
from typing import Dict, List, Optional

from aiterm.config.settings import get_default_history_db_path
from aiterm.privacy.guard import PrivacyGuard


class CommandHistoryStore:
    def __init__(self, db_path: Optional[Path] = None) -> None:
        self.db_path = db_path or get_default_history_db_path()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    def _init_db(self) -> None:
        with sqlite3.connect(self.db_path) as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS command_audit (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp REAL NOT NULL,
                    session_id TEXT NOT NULL,
                    host TEXT NOT NULL,
                    command TEXT NOT NULL,
                    risk_tier TEXT NOT NULL,
                    exit_code INTEGER,
                    output_preview TEXT
                )
                """
            )
            conn.commit()

    def record(
        self,
        session_id: str,
        host: str,
        command: str,
        risk_tier: str,
        exit_code: Optional[int],
        output: str,
    ) -> None:
        preview = PrivacyGuard.redact_credentials(output[:1000])
        with sqlite3.connect(self.db_path) as conn:
            conn.execute(
                """
                INSERT INTO command_audit (timestamp, session_id, host, command, risk_tier, exit_code, output_preview)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (time.time(), session_id, host, command, risk_tier, exit_code, preview),
            )
            conn.commit()

    def list_recent(self, limit: int = 50) -> List[Dict[str, object]]:
        with sqlite3.connect(self.db_path) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                "SELECT * FROM command_audit ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]
