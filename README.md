# SSH Terminal with AI Assistance (`AI-Term`)

<a href="https://buymeacoffee.com/billy1030" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="50"></a>

A desktop SSH terminal with live screen-aware AI assistance, autonomous multi-step execution, deterministic safety gating, and an integrated SFTP file browser.

Designed for **both Linux/Unix servers and network devices**, reusing the multi-provider LLM architecture, `PrivacyGuard`, and `SafetyClassifier` from `aishell`.

![AI Term Demo](docs/assets/demo.jpg)

---

## Key Features

- **Multi-Tab SSH Terminal & Color Themes:** Concurrent SSH sessions with draggable split-pane resizers (Hosts sidebar, Terminal ↔ AI Assistant width, SFTP drawer height), unified scrollbars, and 5 switchable color themes (Midnight Ocean, Tokyo Night, Dracula, Emerald Matrix, Daylight).
- **Universal Raw SSH Execution:** Sends clean, raw CLI commands with automatic prompt/idle completion detection — works across Linux servers and network device consoles.
- **Live Screen-Aware AI Assistant:**
  - Sees a clean, ANSI-stripped, secret-redacted view of your live terminal screen and scrollback.
  - Full GitHub Flavored Markdown (GFM) rendering for headings, lists, inline code, code blocks, and tables.
  - **Execution Plan** checklist for multi-step tasks.
  - Distinct bordered message cards with editable **Command Proposal Cards**, **Copy** button, **Run / Run All / Insert / Cancel** controls, **Go Ahead** quick action, optional **Auto-Run [SAFE]**, instant **Stop** (`Esc`), and 1-click **Export to Markdown (`.md`)**.
- **Deterministic Safety Gate & PrivacyGuard:**
  - Classifies commands into **`SAFE`**, **`MUTATING`**, and **`HIGH_RISK`** before execution.
  - Automatically redacts API keys, private keys, JWTs, database URIs, and passwords before sending terminal output to any AI provider.
- **Multi-Provider LLM Support:** Supports any OpenAI-compatible API endpoint with automatic primary/fallback switching.
- **Global + Named Workspaces (`workspace-linux`, `workspace-ruckus`, custom):** Each workspace has its own `system_prompt.md`, scoped **Skills (`SKILL.md`)**, and scoped **MCP (`mcp.json`)** (stdio + HTTP/Streamable-HTTP) layered on top of Global scope, plus per-host default workspace binding.
- **Learn Skill:** One-click session analysis in AI Assistant that extracts reusable `SKILL.md` skills or workspace rules from your troubleshooting sessions with human review and scope selection (`workspace` vs `global`).
- **Built-In Zero-API-Key Web Search & Fetch (`@web-search`, `@web-fetch`):** Searches the web and reads documentation locally from your workstation (no API key needed) — works even when SSH'd into air-gapped network switches or servers.
- **Host Manager & SFTP Browser:** Saved host profiles (`~/.ssh/config` import, password/key/agent auth, separated Connect/Edit/Delete with delete confirmation modal) and an integrated SFTP file browser (browse, upload, download, mkdir, delete).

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

1. Copy `config.example.toml` to `config.toml` and fill in your API key(s).
2. Run `startup.bat` (or launch `ai-term.exe`).

---

## License

MIT License.
