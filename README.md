# SSH Terminal with AI Assistance (`AI-Term`)

<a href="https://buymeacoffee.com/billy1030" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="50"></a>

Desktop SSH terminal app with a built-in AI assistant that connects to multiple remote hosts in one session — built for Linux servers and network devices.

![AI Term Demo](docs/assets/demo.jpg)

---

## Key Features

- **Single Portable Executable:** All-in-one `ai-term.exe` with the SSH/SFTP/AI backend embedded — double-click and go, with automatic cached extraction and clean process-tree shutdown on exit.
- **Multi-Tab SSH Terminal, Keepalive & In-Place Reconnect:**
  - Concurrent SSH sessions with TCP keepalive (`SO_KEEPALIVE`), draggable split-pane resizers (Hosts sidebar, Terminal ↔ AI Assistant width, SFTP drawer height), unified scrollbars, and 5 switchable color themes (Midnight Ocean, Tokyo Night, Dracula, Emerald Matrix, Daylight).
  - **1-Click Reconnect** on closed or dropped SSH tabs that preserves the exact same AI Assistant conversation, Execution Plan, and active Workspace.
  - Switching between multiple SSH tabs preserves each tab's full AI chat history, command cards, and workspace state; per-host AI chat history is also persisted across restarts until you click the **Clear** icon.
- **Universal Raw SSH Execution:** Sends clean, raw CLI commands with automatic prompt/idle completion detection — works seamlessly across Linux/Unix servers, routers, firewalls, and switch consoles.
- **Live Screen-Aware AI Assistant & Multi-Host Linked Sessions:**
  - Sees a clean, ANSI-stripped, secret-redacted view of your live terminal screen and scrollback.
  - **Multi-Host Linked Sessions & Launch Groups:** Save multi-host **Launch Groups** to connect and auto-link 2+ hosts in one click, or manually link open SSH tabs (`Link Hosts:`) into a single AI conversation so the AI reads live screens across devices and routes approved commands to each targeted host.
  - **Highlight → Ask AI (`Alt+Shift+A`):** Select any error or output lines in the terminal and click the floating **Ask AI** pill to attach that exact snippet into the AI prompt.
  - **Command Palette (`Ctrl+K`):** Instant keyboard launcher to launch host groups, connect SSH hosts, switch tabs, or toggle panels.
  - Full GitHub Flavored Markdown (GFM) rendering for headings, lists, inline code, code blocks, and tables.
  - **LLM Telemetry & Token/Cache Statistics:** Displays per-turn and cumulative session statistics at the end of each AI response — input/output/total tokens, prompt cache hit & write counts (with hit %), reasoning tokens, steps, TTFT, elapsed time, and `tok/s` speed.
  - **Execution Plan** checklist for multi-step tasks.
  - Distinct bordered message cards with editable **Command Proposal Cards**, per-card **Target Host selector** in multi-host mode, **Copy** button, **Run / Run All / Insert / Cancel** controls (**Run All** automatically executes all remaining steps for the current request), **Go Ahead** quick action, 4-level **Run Mode** selector (**Ask Always**, **Auto [SAFE]**, **Auto [SAFE+MUT]**, **Full Auto (All)**), instant **Stop** (`Esc`), and 1-click **Export to Markdown (`.md`)** with a native **Save As** dialog.
- **Deterministic Safety Gate & PrivacyGuard:**
  - Classifies commands into **`SAFE`**, **`MUTATING`**, and **`HIGH_RISK`** before execution.
  - Automatically redacts API keys, private keys, JWTs, database URIs, and passwords before sending terminal output to any AI provider.
- **Multi-Provider LLM Support:** Supports any OpenAI-compatible API endpoint with automatic primary/fallback switching, live `config.toml` reload, and smart provider selection showing configured providers (plus any OS-environment API keys).
- **Global + Named Workspaces & `/` Slash Commands + Skills:** Each workspace has its own `system_prompt.md`, scoped **Skills (`SKILL.md`)**, and scoped **MCP (`mcp.json`)** (stdio + HTTP/Streamable-HTTP) layered on top of Global scope, plus per-host default workspace binding. Type **`/`** in the AI chat box to run built-in commands (`/compact`, `/clear`, `/export`, `/import`, `/screen`, `/learn`, `/stats`, `/help`) or wake up any skill (`/skill-name` or `@skill-name`).
- **Learn Skill:** One-click session analysis in AI Assistant that extracts reusable `SKILL.md` skills or workspace rules from your troubleshooting sessions with human review and scope selection (`workspace` vs `global`).
- **Built-In Zero-API-Key Web Search & Fetch (`@web-search`, `@web-fetch`):** Searches the web and reads documentation locally from your workstation (no API key needed) — works even when SSH'd into air-gapped network devices or servers.
- **Host Manager, Groups & SFTP Browser:** Dedicated **Hosts** and **Groups** sidebar tabs with live search, compact expandable host cards, `~/.ssh/config` import, password/key/agent auth, delete confirmation modal, 1-click **Backup Export & Import (`.zip`)** for all configs/hosts/workspaces/skills, and an integrated SFTP file browser (browse, upload, native **Save As** download, mkdir, delete, with automatic timeout & clean handling on devices that do not support SFTP).

---

## Configuration (`config.toml`)

AI Term searches for `config.toml` in the following order:
1. `AITERM_CONFIG_FILE` (or `AISHELL_CONFIG_FILE`) environment variable
2. `config.toml` in the same folder as `ai-term.exe`
3. `~/.config/aiterm/config.toml`
4. `~/.config/aishell/config.toml`

Example (`config.example.toml`):
```toml
[general]
default_provider = "primary"
fallback_provider = "fallback"
max_agent_steps = 100
auto_approve_safe = false

[providers.primary]
base_url = "https://api.example.com/v1"
api_key = "your-api-key-here"
model = "your-model-name"

[providers.fallback]
base_url = "https://fallback-api.example.com/v1"
api_key = "your-fallback-api-key-here"
model = "your-fallback-model-name"
```

---

## Quick Start

1. Download and unzip the latest release package (`ai-term-v0.2.4-win-x64.zip`).
2. Double-click `ai-term.exe` (or `startup.bat`), then open **Settings (⚙)** to configure your LLM API endpoint, API key, and model directly on screen (or edit `config.toml` from `config.example.toml`).

---

## Multi-Host: Link Remote Hosts into One AI Session

1. **Connect 2 or more hosts** from the left **SSH Hosts** sidebar (or **`+ New SSH`** in the top bar) — each host opens in its own tab.
2. In the **AI Assistant** panel, use the **`Link Hosts:`** bar to click **`+ <HostName>`** for any other open SSH tab you want included (linked hosts highlight as **`✓ <HostName>`**).
3. Ask the AI to compare configs, diagnose cross-host connectivity, or migrate policies between devices:
   - The AI receives labeled live terminal screens (`<terminal_screen host="...">`) from **all linked hosts**.
   - Every **Command Proposal Card** shows an **`@ <HostName>`** target selector so you can verify or change which remote host executes each command before clicking **Run** or **Run All**.

---

## License

MIT License.
