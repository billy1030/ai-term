"""Entrypoint for running the AI SSH Terminal backend server."""

import os
import uvicorn


def main() -> None:
    host = os.environ.get("AITERM_HOST", "127.0.0.1")
    port = int(os.environ.get("AITERM_PORT", "18765"))
    uvicorn.run("aiterm.server:app", host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
