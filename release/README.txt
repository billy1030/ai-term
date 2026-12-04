AI Term — Standalone Release (Windows x64)
==========================================

Files in this folder:
  - ai-term.exe           Tauri v2 desktop app (embedded React + xterm.js UI)
  - aiterm-backend.exe    Standalone AsyncSSH + VT100 screen mirror + SFTP + AI engine
  - config.example.toml   Sample AI provider configuration (compatible with aishell)

Quick Start:
  1. Place your config.toml in one of these locations (checked in order):
       a) ./config.toml  (right next to ai-term.exe in this folder)
       b) %USERPROFILE%\.config\aiterm\config.toml
       c) %USERPROFILE%\.config\aishell\config.toml  (automatically reused!)
  2. Double-click ai-term.exe.
     It automatically starts aiterm-backend.exe in the background on 127.0.0.1:18765
     and shuts it down cleanly when you close the window.
