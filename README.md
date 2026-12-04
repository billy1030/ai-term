# AI Term (`ai_term`)

A desktop SSH terminal with live screen-aware AI assistance, autonomous multi-step execution, deterministic safety gating, and an integrated SFTP file browser.

Designed for **both Linux/Unix servers and network devices**, reusing the multi-provider LLM architecture, `PrivacyGuard`, and `SafetyClassifier` from `aishell`.

![AI Term Layout](design/ai-term-layout.png)

---

## Key Features

- **Multi-Tab SSH Terminal:** Concurrent SSH sessions with draggable split-pane resizers (Hosts sidebar, Terminal ↔ AI Copilot width, SFTP drawer height) and unified dark scrollbars.
- **Universal Raw SSH Execution:** Sends clean, raw CLI commands with automatic prompt/idle completion detection — works across Linux servers and network device consoles.
- **Live Screen-Aware AI Copilot:**
  - Sees a clean, ANSI-stripped, secret-redacted view of your live terminal screen and scrollback.
  - **Execution Plan** checklist for multi-step tasks.
  - Distinct bordered message cards with editable **Command Proposal Cards**, **Copy** button, **Run / Run All / Insert / Cancel** controls, optional **Auto-Run [SAFE]**, and instant **Stop** (`Esc`).
- **Deterministic Safety Gate & PrivacyGuard:**
  - Classifies commands into **`SAFE`**, **`MUTATING`**, and **`HIGH_RISK`** before execution.
  - Automatically redacts API keys, private keys, JWTs, database URIs, and passwords before sending terminal output to any AI provider.
- **Multi-Provider LLM Support:** Supports Volcengine, NVIDIA NIM, MiniMax, OpenAI, Google Gemini, Anthropic Claude, Ollama, and custom OpenAI-compatible endpoints with automatic fallback.
- **Host Manager & SFTP Browser:** Saved host profiles (`~/.ssh/config` import, password/key/agent auth) and an integrated SFTP file browser (browse, upload, download, mkdir, delete).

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
default_provider = "volcengine"
fallback_provider = "nvidia"
max_agent_steps = 100
auto_approve_safe = false

[providers.volcengine]
base_url = "https://ark.cn-beijing.volces.com/api/plan/v3"
api_key = "ark-your-key-here"
model = "deepseek-v4-1-flash-economy-261017"

[providers.nvidia]
base_url = "https://integrate.api.nvidia.com/v1"
api_key = "nvapi-your-key-here"
model = "nvidia/nemotron-3.5-lightning-30b-a3b"
```

---

## Quick Start

1. Copy `config.example.toml` to `config.toml` and fill in your API key(s).
2. Run `startup.bat` (or launch `ai-term.exe`).

---

## License

MIT License.
