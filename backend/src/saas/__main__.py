"""Local-only server and explicit disposable demo provisioning."""

import argparse
from pathlib import Path

import uvicorn

from .app import create_app
from .auth import Auth
from .db import Database
from .provision import provision


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Synthetic local multi-tenant workspace"
    )
    commands = parser.add_subparsers(dest="command", required=True)
    setup = commands.add_parser("provision-demo")
    setup.add_argument("--db", type=Path, default=Path(".data/saas.sqlite3"))
    setup.add_argument("--credentials-file", type=Path, required=True)
    serve = commands.add_parser("serve")
    serve.add_argument("--db", type=Path, default=Path(".data/saas.sqlite3"))
    serve.add_argument("--port", type=int, default=8040)
    serve.add_argument("--frontend", type=Path)
    args = parser.parse_args()
    if args.command == "provision-demo":
        root = next(
            (
                path
                for path in [Path.cwd(), *Path.cwd().parents]
                if (path / ".git").is_dir()
            ),
            None,
        )
        if root is None:
            parser.error("Run provisioning from inside the project repository")
        try:
            path = provision(Auth(Database(args.db)), args.credentials_file, root)
        except (ValueError, OSError):
            parser.error(
                "Provisioning failed; inspect the owned database and credential path"
            )
        print(path)
        return
    if not 1 <= args.port <= 65535:
        parser.error("Port must be between 1 and 65535")
    app = create_app(
        args.db,
        args.frontend,
        allowed_origins=(f"http://127.0.0.1:{args.port}", "http://127.0.0.1:5040"),
    )
    uvicorn.run(
        app, host="127.0.0.1", port=args.port, log_level="warning", access_log=False
    )


if __name__ == "__main__":
    main()
