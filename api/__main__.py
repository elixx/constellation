"""Run the API: python -m api"""
import os

import uvicorn

from .app import create_app


def main():
    host = os.environ.get("CONSTELLATION_API_HOST", "127.0.0.1")
    port = int(os.environ.get("CONSTELLATION_API_PORT", "8766"))
    uvicorn.run(create_app(), host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
