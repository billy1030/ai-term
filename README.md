# AI Term (`ai_term`)

A **Tauri v2 + React + xterm.js + Python FastAPI/AsyncSSH** desktop SSH terminal with live screen-aware AI assistance, autonomous multi-step execution, deterministic safety gating, and an integrated SFTP file browser.

Designed for **both Linux/Unix servers and network devices** (Ruckus ICX/FastIron, Cisco IOS/NX-OS, Juniper Junos, Arista EOS, Huawei, FortiGate, F5 BIG-IP, and more), reusing the multi-provider LLM architecture, `PrivacyGuard`, and `SafetyClassifier` from `aishell` (`c:\ai\ais`).

![AI Term Layout](design/ai-term-layout.png)

---

## Key Features

- **Tauri v2 Desktop App + `xterm.js`:** Lightweight native Windows desktop window with multi-tab concurrent SSH sessions, draggable split-pane resizers (Hosts sidebar, Terminal ↔ AI Copilot width, SFTP drawer height), and unified dark scrollbars.
- **Universal Raw SSH Execution (Linux + Switches/Routers):**
  - Sends clean, raw CLI commands with zero bash-only wrappers (`show version`, `systemctl status`, etc.).
  - Automatically detects command completion via prompt & idle-settle heuristics.
- **Live Screen-Aware AI Copilot:**
  - Backend `pyte` VT100 terminal mirror keeps a clean, ANSI-stripped, secret-redacted snapshot of the live screen and scrollback (`<terminal_screen untrusted="true">`).
  - **Execution Plan (`<plan>`)** checklist card for multi-step workflows.
  - Distinct bordered message cards with inline editable **Command Proposal Cards**, **Copy** button, **Run / Run All / Insert / Cancel** actions, optional **Auto-Run [SAFE]**, and instant red **Stop** button (`Esc`) that cancels active LLM streams and sends `Ctrl+C` (`\x03`).
- **Deterministic Safety Gate & PrivacyGuard:**
  - Classifies commands into **`SAFE`** (read-only Linux & switch `show`/`display`/`get`/`list`), **`MUTATING`**, and **`HIGH_RISK`** (`rm -rf`, `dd`, `mkfs`, `curl | bash`, etc.) before execution.
  - Redacts API keys, PEM private keys, JWTs, database URIs, and passwords before sending terminal output to any LLM.
- **Multi-Provider LLM Support with Automatic Fallback:**
  - Supports **Volcengine**, **NVIDIA NIM**, **MiniMax**, **OpenAI**, **Google Gemini**, **Anthropic Claude**, **Ollama**, and any custom OpenAI-compatible endpoint.
  - Reuses `config.toml` format from `aishell` and hot-reloads `config.toml` on every turn.
- **Host Manager & SFTP File Browser:**
  - Saved host profiles (`~/.config/aiterm/hosts.json`) with password, private key, or SSH agent auth + 1-click `~/.ssh/config` import.
  - Integrated SFTP drawer (browse, upload, download, mkdir, delete) sharing the active SSH connection.
- **SQLite Audit Log:** Records AI-executed commands, risk tiers, and redacted output previews to `~/.local/state/aiterm/history.db`.

---

## Project Structure

```text
c:\ai\ai_term\
├── backend/                 # Python 3.11+ FastAPI + AsyncSSH + pyte + Multi-Provider AI
│   ├── src/aiterm/
│   │   ├── agent/           # Autonomous multi-step agent loop
│   │   ├── config/          # TOML settings (compatible with aishell)
│   │   ├── privacy/         # PrivacyGuard credential redaction
│   │   ├── providers/       # OpenAI, Gemini, Anthropic, Ollama, custom OpenAI-compatible
│   │   ├── safety/          # Deterministic RiskLevel classifier
│   │   ├── ssh/             # AsyncSSH PTY sessions, pyte screen mirror, hosts, SFTP
│   │   ├── storage/         # SQLite command audit log
│   │   └── server.py        # FastAPI REST + WebSocket server (127.0.0.1:18765)
│   ├── tests/               # pytest unit tests
│   └── run_backend.py       # PyInstaller standalone entrypoint
├── app/                     # Tauri v2 + React + TypeScript + Vite + xterm.js
│   ├── src/                 # React UI (App, TerminalPane, AiCopilotPanel, SftpPanel, HostModal)
│   └── src-tauri/           # Tauri v2 Rust desktop shell + backend sidecar launcher
├── design/                  # FigCraft vector layout (.figcraft + 2x PNG)
├── release/                 # Standalone Windows x64 build (ai-term.exe, aiterm-backend.exe, startup.bat)
└── config.example.toml      # Sample provider configuration
```

---

## Configuration (`config.toml`)

AI Term searches for `config.toml` in the following priority order:
1. `AITERM_CONFIG_FILE` (or `AISHELL_CONFIG_FILE`) environment variable
2. `config.toml` next to `ai-term.exe` / `aiterm-backend.exe` (e.g., `release\config.toml`)
3. `~/.config/aiterm/config.toml`
4. `~/.config/aishell/config.toml` *(automatic fallback to your existing `aishell` config)*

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

## Development Setup

### 1. Backend (Python + `uv`)
```powershell
cd backend
uv venv
$env:UV_LINK_MODE = "copy"
uv pip install -e ".[test]"
.venv\Scripts\pytest -v
```

### 2. Frontend & Tauri Desktop Dev
```powershell
cd app
npm install
npm run tauri dev
```

---

## Building Standalone Release (`release\`)

### 1. Bundle Python Backend (`aiterm-backend.exe`)
```powershell
cd backend
$env:UV_LINK_MODE = "copy"
uv pip install pyinstaller
.venv\Scripts\pyinstaller.exe --noconfirm --clean --onefile --name aiterm-backend --distpath ..\release `
  --hidden-import uvicorn.logging --hidden-import uvicorn.loops --hidden-import uvicorn.loops.auto `
  --hidden-import uvicorn.protocols --hidden-import uvicorn.protocols.http --hidden-import uvicorn.protocols.http.auto `
  --hidden-import uvicorn.protocols.websockets --hidden-import uvicorn.protocols.websockets.auto `
  --hidden-import uvicorn.lifespan --hidden-import uvicorn.lifespan.on --hidden-import websockets `
  --hidden-import asyncssh --hidden-import multipart --collect-submodules asyncssh --collect-submodules pyte `
  run_backend.py
```

### 2. Build Tauri Desktop App (`ai-term.exe`)
```powershell
cd app
npm run tauri build -- --no-bundle
```
Copy the compiled `ai-term.exe` into `release\` alongside `aiterm-backend.exe`, `config.toml`, and `startup.bat`, then double-click **`release\startup.bat`** to launch.

---

## License

MIT License.
