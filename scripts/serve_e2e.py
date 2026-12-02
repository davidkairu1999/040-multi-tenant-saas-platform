"""Own ephemeral demo storage and credentials for the real browser suite."""

import signal
import tempfile
from pathlib import Path

import uvicorn

from saas.app import create_app
from saas.provision import provision


def main():
    root = Path(__file__).resolve().parents[1]
    qa = root / ".qa"
    qa.mkdir(exist_ok=True)
    credentials = qa / "e2e-credentials.json"

    def stop(_signum, _frame):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, stop)
    with tempfile.TemporaryDirectory(prefix="browser-", dir=qa) as folder:
        app = create_app(Path(folder) / "browser.sqlite3", root / "frontend/dist")
        provision(app.state.auth, credentials, root)
        identity = credentials.stat()
        try:
            uvicorn.run(
                app, host="127.0.0.1", port=8040, log_level="warning", access_log=False
            )
        finally:
            if credentials.exists():
                current = credentials.lstat()
                if (current.st_dev, current.st_ino) == (
                    identity.st_dev,
                    identity.st_ino,
                ):
                    credentials.unlink()


if __name__ == "__main__":
    main()
