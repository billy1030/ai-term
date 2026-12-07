"""Deterministic risk classification engine ported from aishell."""

import re
import shlex
from enum import Enum
from typing import List, Optional


class RiskLevel(str, Enum):
    """Blast-radius risk tier for proposed shell commands with ordinal ranking."""

    SAFE = "safe"
    MUTATING = "mutating"
    HIGH_RISK = "high_risk"

    @property
    def rank(self) -> int:
        ranks = {
            RiskLevel.SAFE: 0,
            RiskLevel.MUTATING: 1,
            RiskLevel.HIGH_RISK: 2,
        }
        return ranks[self]

    def __lt__(self, other: object) -> bool:
        if isinstance(other, RiskLevel):
            return self.rank < other.rank
        if isinstance(other, str):
            try:
                return self.rank < RiskLevel(other.lower()).rank
            except ValueError:
                return False
        return NotImplemented

    def __le__(self, other: object) -> bool:
        if isinstance(other, RiskLevel):
            return self.rank <= other.rank
        if isinstance(other, str):
            try:
                return self.rank <= RiskLevel(other.lower()).rank
            except ValueError:
                return False
        return NotImplemented

    def __gt__(self, other: object) -> bool:
        if isinstance(other, RiskLevel):
            return self.rank > other.rank
        if isinstance(other, str):
            try:
                return self.rank > RiskLevel(other.lower()).rank
            except ValueError:
                return False
        return NotImplemented

    def __ge__(self, other: object) -> bool:
        if isinstance(other, RiskLevel):
            return self.rank >= other.rank
        if isinstance(other, str):
            try:
                return self.rank >= RiskLevel(other.lower()).rank
            except ValueError:
                return False
        return NotImplemented


_SAFE_ROOT_COMMANDS = {
    "ls", "cat", "head", "tail", "grep", "egrep", "fgrep", "find",
    "df", "du", "ps", "top", "htop", "stat", "file", "uptime",
    "whoami", "id", "uname", "pwd", "which", "whereis", "echo", "printf",
    "env", "printenv", "wc", "diff", "cmp", "comm", "sort", "uniq",
    "cut", "awk", "less", "more", "man", "info", "help", "date", "cal",
    "hostname", "free", "lsblk", "lscpu", "lsof", "netstat", "ss",
    "ping", "traceroute", "dig", "nslookup", "host", "curl", "wget", "tree",
    "journalctl", "ip", "ifconfig", "route", "arp", "dmesg", "vmstat", "iostat",
    # Network switch / router read-only CLI commands (Cisco, Ruckus, Juniper, Arista, Huawei, FortiGate, F5)
    "show", "display", "get", "list",
}

_HIGH_RISK_REGEXES = [
    re.compile(r"\brm\s+-[a-zA-Z0-9]*[rR][a-zA-Z0-9]*[fF]|\brm\s+-[a-zA-Z0-9]*[fF][a-zA-Z0-9]*[rR]", re.IGNORECASE),
    re.compile(r"\brm\s+.*--recursive.*-f|\brm\s+.*-f.*--recursive", re.IGNORECASE),
    re.compile(r"\b(?:mkfs|mkfs\.[a-z0-9]+|fdisk|gdisk|parted|sfdisk)\b", re.IGNORECASE),
    re.compile(r"\bdd\s+.*(?:of=/dev/|if=/dev/)", re.IGNORECASE),
    re.compile(r"\b(?:reboot|shutdown|poweroff|halt|init\s+[06])\b", re.IGNORECASE),
    re.compile(r"\bchmod\s+-[a-zA-Z0-9]*[rR]\s+(?:777|000|a\+rwx|a-rwx)\b", re.IGNORECASE),
    re.compile(r"\bchown\s+-[a-zA-Z0-9]*[rR]\b", re.IGNORECASE),
    re.compile(r"\b(?:iptables\s+-[Ff]|iptables\s+--flush|ufw\s+disable|nft\s+flush)\b", re.IGNORECASE),
    re.compile(r"\b(?:mkswap|swapon|swapoff)\b", re.IGNORECASE),
    re.compile(r">\s*/dev/(?:sd[a-z]|nvme[0-9]|hd[a-z]|vd[a-z]|mmcblk)", re.IGNORECASE),
    re.compile(r">\s*/etc/(?:passwd|shadow|fstab|sudoers)", re.IGNORECASE),
    re.compile(r"(?:curl|wget)\s+[^|]+\|\s*(?:sh|bash|zsh)\b", re.IGNORECASE),
    re.compile(r":\(\)\s*\{\s*:\|:&\s*\};:", re.IGNORECASE),
]

_MUTATING_ROOT_COMMANDS = {
    "touch", "mkdir", "cp", "mv", "rm", "rmdir", "chmod", "chown", "chgrp",
    "truncate", "ln", "unlink", "tar", "unzip", "gzip", "gunzip", "bzip2",
    "bunzip2", "xz", "unxz", "apt", "apt-get", "dnf", "yum", "pacman",
    "zypper", "apk", "npm", "yarn", "pnpm", "pip", "pip3", "pipx", "cargo",
    "gem", "systemctl", "service", "kill", "killall", "pkill", "useradd",
    "userdel", "usermod", "groupadd", "groupdel", "passwd", "chsh", "crontab",
    "make", "docker", "kubectl", "sed",
}


def max_risk(tier_a: str, tier_b: str) -> str:
    try:
        level_a = RiskLevel(tier_a.lower())
    except ValueError:
        level_a = RiskLevel.MUTATING
    try:
        level_b = RiskLevel(tier_b.lower())
    except ValueError:
        level_b = RiskLevel.MUTATING
    return max(level_a, level_b).value


def split_compound_command(command: str) -> List[str]:
    cleaned = command.strip()
    if not cleaned:
        return []

    extracted_subshells: List[str] = []
    for match in re.finditer(r"\$\(([^)]+)\)", cleaned):
        inner = match.group(1).strip()
        if inner:
            extracted_subshells.append(inner)
    for match in re.finditer(r"`([^`]+)`", cleaned):
        inner = match.group(1).strip()
        if inner:
            extracted_subshells.append(inner)

    components: List[str] = []
    current_token: List[str] = []
    in_single_quote = False
    in_double_quote = False
    escape = False
    i = 0
    n = len(cleaned)

    while i < n:
        char = cleaned[i]
        if escape:
            current_token.append(char)
            escape = False
            i += 1
            continue
        if char == "\\":
            escape = True
            current_token.append(char)
            i += 1
            continue
        if char == "'" and not in_double_quote:
            in_single_quote = not in_single_quote
            current_token.append(char)
            i += 1
            continue
        if char == '"' and not in_single_quote:
            in_double_quote = not in_double_quote
            current_token.append(char)
            i += 1
            continue
        if not in_single_quote and not in_double_quote:
            if i + 1 < n and cleaned[i : i + 2] in ("&&", "||"):
                comp = "".join(current_token).strip()
                if comp:
                    components.append(comp)
                current_token = []
                i += 2
                continue
            if char in ("|", ";"):
                comp = "".join(current_token).strip()
                if comp:
                    components.append(comp)
                current_token = []
                i += 1
                continue
        current_token.append(char)
        i += 1

    remaining = "".join(current_token).strip()
    if remaining:
        components.append(remaining)

    return [cmd.strip() for cmd in (components + extracted_subshells) if cmd.strip()]


def _strip_sudo_and_prefixes(cmd: str) -> str:
    current = cmd.strip()
    while True:
        parts = current.split(maxsplit=1)
        if not parts:
            break
        if "=" in parts[0] and not parts[0].startswith(("-", "/")):
            current = parts[1].strip() if len(parts) > 1 else ""
        else:
            break
    if current.startswith("sudo"):
        tokens = current.split()
        idx = 1
        while idx < len(tokens):
            tok = tokens[idx]
            if tok in ("-u", "-g", "-p", "-C", "-D", "-R", "-T"):
                idx += 2
            elif tok.startswith("-"):
                idx += 1
            else:
                break
        current = " ".join(tokens[idx:]).strip() if idx < len(tokens) else ""
    return current


def classify_single_command(cmd: str) -> RiskLevel:
    clean = cmd.strip()
    if not clean:
        return RiskLevel.SAFE

    for pattern in _HIGH_RISK_REGEXES:
        if pattern.search(clean):
            return RiskLevel.HIGH_RISK

    cleaned_null = re.sub(r"[0-9]?>\s*/dev/null|[0-9]?>&[0-9]", "", clean)
    if ">" in cleaned_null:
        return RiskLevel.MUTATING

    stripped = _strip_sudo_and_prefixes(clean)
    if not stripped:
        return RiskLevel.SAFE

    try:
        tokens = shlex.split(stripped)
    except Exception:
        tokens = stripped.split()

    if not tokens:
        return RiskLevel.SAFE

    # RouterOS / network appliance read-only commands (e.g. "/ip address print", "/export")
    if tokens[0].startswith("/") and any(t.lower() in ("print", "export", "monitor") for t in tokens):
        if not any(t.lower() in ("set", "add", "remove", "reset", "reboot", "shutdown", "enable", "disable") for t in tokens):
            return RiskLevel.SAFE

    binary = tokens[0].split("/")[-1].lower()
    args = tokens[1:]

    if binary == "rm" and args:
        has_recursive = any(
            arg in ("-r", "-R", "--recursive")
            or (arg.startswith("-") and not arg.startswith("--") and any(c in "rR" for c in arg))
            for arg in args
        )
        has_force = any(
            arg in ("-f", "-F", "--force")
            or (arg.startswith("-") and not arg.startswith("--") and any(c in "fF" for c in arg))
            for arg in args
        )
        if has_recursive and has_force:
            return RiskLevel.HIGH_RISK
        if has_recursive and any(arg in ("/", "/*", "/etc", "/var", "/usr", "/bin", "/boot") for arg in args):
            return RiskLevel.HIGH_RISK
        return RiskLevel.MUTATING

    if binary == "git" and args:
        subcmd = args[0].lower()
        safe_git = {"status", "log", "diff", "show", "branch", "tag", "remote", "rev-parse", "describe", "config"}
        if subcmd == "branch" and any(arg in ("-d", "-D", "--delete") for arg in args):
            return RiskLevel.MUTATING
        if subcmd in safe_git:
            return RiskLevel.SAFE
        return RiskLevel.MUTATING

    if binary == "systemctl" and args:
        subcmd = args[0].lower()
        if subcmd in ("status", "is-active", "is-enabled", "list-units", "list-unit-files", "show", "cat"):
            return RiskLevel.SAFE
        return RiskLevel.MUTATING

    if binary in ("docker", "podman") and args:
        subcmd = args[0].lower()
        if subcmd in ("ps", "images", "image", "logs", "top", "version", "info", "inspect", "stats"):
            return RiskLevel.SAFE
        return RiskLevel.MUTATING

    if binary == "kubectl" and args:
        subcmd = args[0].lower()
        if subcmd in ("get", "describe", "logs", "cluster-info", "version", "api-resources"):
            return RiskLevel.SAFE
        return RiskLevel.MUTATING

    if binary == "sed" and any("-i" in arg for arg in args):
        return RiskLevel.MUTATING

    if binary in _SAFE_ROOT_COMMANDS:
        return RiskLevel.SAFE

    if binary in _MUTATING_ROOT_COMMANDS:
        return RiskLevel.MUTATING

    return RiskLevel.MUTATING


def classify_risk(command: str, model_risk: Optional[str] = None) -> RiskLevel:
    clean_full = command.strip()
    if not clean_full:
        base_heuristic = RiskLevel.SAFE
    else:
        is_high_risk = any(pattern.search(clean_full) for pattern in _HIGH_RISK_REGEXES)
        if is_high_risk:
            base_heuristic = RiskLevel.HIGH_RISK
        else:
            subcommands = split_compound_command(clean_full)
            highest = RiskLevel.SAFE
            for subcmd in subcommands:
                tier = classify_single_command(subcmd)
                if tier > highest:
                    highest = tier
                if highest == RiskLevel.HIGH_RISK:
                    break
            base_heuristic = highest

    if model_risk:
        return RiskLevel(max_risk(base_heuristic.value, model_risk))
    return base_heuristic
