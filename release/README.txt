AI Term — Single-Executable Release (Windows x64)
=================================================

Files in this folder:
  - ai-term.exe           All-in-one desktop app (UI + embedded SSH/SFTP/AI backend)
  - config.example.toml   Sample AI provider configuration

Quick Start:
  1. Copy config.example.toml to config.toml and add your API key (checked in order):
       a) ./config.toml  (right next to ai-term.exe in this folder)
       b) %USERPROFILE%\.config\aiterm\config.toml
       c) %USERPROFILE%\.config\aishell\config.toml  (automatically reused!)
  2. Double-click ai-term.exe.
     On first launch, it extracts the embedded backend once into
     %LOCALAPPDATA%\ai-term\bin\, starts it silently on 127.0.0.1:18765,
     and shuts down the full backend process tree cleanly when you close the window.
