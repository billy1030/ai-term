"""Standalone PyInstaller entrypoint for aiterm-backend.exe."""

import os
import uvicorn
from aiterm.server import app


def main() -> None:
    host = os.environ.get("AITERM_HOST", "127.0.0.1")
    port = int(os.environ.get("AITERM_PORT", "18765"))
    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
