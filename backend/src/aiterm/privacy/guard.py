"""Privacy Guard providing credential redaction before sending terminal output to LLMs."""

import re
from typing import Dict, Pattern, Tuple

SAFE_ENV_ALLOWLIST = {
    "PATH",
    "SHELL",
    "USER",
    "LOGNAME",
    "TERM",
    "LANG",
    "PWD",
    "HOME",
    "EDITOR",
    "PAGER",
}

SAFE_ENV_PREFIXES = ("LC_", "DISTRO_")

_REDACTION_PATTERNS: list[Tuple[Pattern[str], str]] = [
    (
        re.compile(r"-----BEGIN [A-Z ]+PRIVATE KEY-----[^-]+-----END [A-Z ]+PRIVATE KEY-----", re.DOTALL),
        "[REDACTED:PRIVATE_KEY]",
    ),
    (
        re.compile(r"(?:postgres|postgresql|mysql|mongodb|redis)://[^\s'\"]+", re.IGNORECASE),
        "[REDACTED:DATABASE_URI]",
    ),
    (
        re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
        "[REDACTED:AWS_KEY]",
    ),
    (
        re.compile(r"\bsk-ant-[a-zA-Z0-9_\-]{20,}\b"),
        "[REDACTED:API_KEY]",
    ),
    (
        re.compile(r"\bsk-[a-zA-Z0-9]{20,}\b"),
        "[REDACTED:API_KEY]",
    ),
    (
        re.compile(r"\bAIza[0-9A-Za-z_-]{35,}\b"),
        "[REDACTED:API_KEY]",
    ),
    (
        re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_\-\.]{10,}\b"),
        "[REDACTED:JWT]",
    ),
    (
        re.compile(
            r"((?:api[_-]?key|secret|token|password|pwd)\s*[:=]\s*['\"]?)([a-zA-Z0-9_\-\.]{8,})(['\"]?)",
            re.IGNORECASE,
        ),
        r"\1[REDACTED:SECRET]\3",
    ),
]


class PrivacyGuard:
    """Sanitizes terminal output and credentials before LLM transmission."""

    @classmethod
    def redact_credentials(cls, text: str) -> str:
        if not text:
            return ""
        result = text
        for pattern, replacement in _REDACTION_PATTERNS:
            result = pattern.sub(replacement, result)
        return result

    @classmethod
    def redact(cls, text: str) -> str:
        return cls.redact_credentials(text)

    @classmethod
    def is_env_allowed(cls, var_name: str) -> bool:
        u_name = var_name.upper()
        if u_name in SAFE_ENV_ALLOWLIST:
            return True
        return any(u_name.startswith(prefix) for prefix in SAFE_ENV_PREFIXES)

    @classmethod
    def sanitize_env_vars(cls, env: Dict[str, str]) -> Dict[str, str]:
        return {k: cls.redact_credentials(v) for k, v in env.items() if cls.is_env_allowed(k)}
