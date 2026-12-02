"""Read-only Project 100 release preflight. Never changes Git configuration."""

import argparse
import json
import os
import subprocess
from pathlib import Path
from urllib.parse import urlparse

WORKSPACE = Path("/Users/davidnkairu/Developer/Project100")
OWNER = "davidkairu1999"
NAME = "David Kairu"
EMAIL = "362967615+davidkairu1999@users.noreply.github.com"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument(
        "repository", help="Explicit davidkairu1999/repository destination"
    )
    parser.add_argument("--allow-no-remote", action="store_true")
    args = parser.parse_args()
    root = args.directory.absolute()
    assert root == root.resolve() and root.is_relative_to(WORKSPACE), (
        "Unsafe target path"
    )
    assert args.repository.startswith(OWNER + "/"), "Unauthorized intended owner"

    def run(*command, optional=False):
        p = subprocess.run(command, cwd=root, text=True, capture_output=True)
        if p.returncode:
            assert optional and p.returncode == 1, f"Check failed: {command[0:2]}"
        return p.stdout.strip()

    account = run("gh", "api", "user", "--jq", ".login")
    assert account == OWNER, "Active account mismatch"
    print("Active GitHub account:", account)
    assert run("pwd", "-P") == str(root)
    assert run("git", "rev-parse", "--show-toplevel") == str(root)
    metadata = Path(run("git", "rev-parse", "--absolute-git-dir"))
    assert metadata == metadata.resolve() and metadata.is_relative_to(root), (
        "Git metadata outside target"
    )
    print("Physical working tree:", root)
    print("Independent Git metadata:", metadata)
    for key, value in [("user.name", NAME), ("user.email", EMAIL)]:
        assert run("git", "config", key) == value, f"{key} mismatch"
    for kind in ["AUTHOR", "COMMITTER"]:
        identity = run("git", "var", f"GIT_{kind}_IDENT")
        assert identity.startswith(f"{NAME} <{EMAIL}> "), f"Effective {kind} mismatch"
        print(f"Effective {kind.lower()}:", identity)
    redirections = [
        k
        for k in os.environ
        if k
        in {
            "GIT_DIR",
            "GIT_COMMON_DIR",
            "GIT_WORK_TREE",
            "GIT_INDEX_FILE",
            "GIT_OBJECT_DIRECTORY",
            "GIT_ALTERNATE_OBJECT_DIRECTORIES",
            "GIT_CONFIG_PARAMETERS",
        }
    ]
    assert not redirections, "Redirecting Git environment present"
    rewrites = run(
        "git",
        "config",
        "--get-regexp",
        r"^url\..*\.(insteadof|pushinsteadof)$",
        optional=True,
    )
    assert not rewrites, "URL rewrite requires manual destination review"
    print("Git URL rewrites and filesystem redirections: absent")
    branch = run("git", "branch", "--show-current")
    assert branch == "main", "Expected main branch"
    remotes = run("git", "remote").splitlines()
    push_config = run(
        "git",
        "config",
        "--get-regexp",
        r"^(remote\.pushdefault|branch\..*\.(remote|pushremote))$",
        optional=True,
    )
    for row in push_config.splitlines():
        key, value = row.split(None, 1)
        assert value in remotes, f"Unexpected destination in {key}"
    print("Branch push destinations:", push_config or "(none)")

    def repository_for_url(url):
        if url.startswith("git@github.com:"):
            name = url.split(":", 1)[1]
        else:
            parsed = urlparse(url)
            assert parsed.scheme in ["https", "ssh"], "Unsupported remote scheme"
            assert parsed.hostname == "github.com", "Unexpected destination host"
            assert parsed.password is None and (
                parsed.username is None or parsed.username == "git"
            ), "Embedded credentials forbidden"
            name = parsed.path.lstrip("/")
        name = name.removesuffix(".git").rstrip("/")
        assert name == args.repository, "Repository destination mismatch"
        return f"https://github.com/{name}.git"

    # Inspect every fetch and push URL, as well as Git's combined remote inventory.
    inventory = run("git", "remote", "-v")
    for row in inventory.splitlines():
        repository_for_url(row.split()[1])
    for remote in remotes:
        for direction in [[], ["--push"]]:
            urls = run(
                "git", "remote", "get-url", *direction, "--all", remote
            ).splitlines()
            assert urls, "Missing effective remote URL"
            for url in urls:
                print(remote, "push" if direction else "fetch", repository_for_url(url))
    if not remotes:
        assert args.allow_no_remote, "Missing remote"
        print(
            "Remotes absent, expected before remote creation; intended destination:",
            args.repository,
        )
    else:
        repo = json.loads(
            run(
                "gh",
                "repo",
                "view",
                args.repository,
                "--json",
                "nameWithOwner,owner,visibility,defaultBranchRef",
            )
        )
        assert (
            repo["owner"]["login"] == OWNER and repo["nameWithOwner"] == args.repository
        )
        assert repo["visibility"] == "PUBLIC", "Repository not public"
        # An empty repository can have {name: ""} before its first commit.
        # Check the configured branch through REST even before a ref exists.
        configured_branch = run(
            "gh", "api", f"repos/{args.repository}", "--jq", ".default_branch"
        )
        assert configured_branch == "main", "Remote default branch mismatch"
        if repo["defaultBranchRef"] and repo["defaultBranchRef"]["name"]:
            assert repo["defaultBranchRef"]["name"] == "main"
        print(
            "Actual GitHub owner, public visibility and destination verified:",
            repo["nameWithOwner"],
        )
    print("PASS: release safeguards")


if __name__ == "__main__":
    main()
