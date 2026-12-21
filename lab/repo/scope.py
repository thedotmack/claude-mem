import os
import re
from pathlib import Path

SKIP = set(
    "Library Applications Pictures Movies Music Downloads Public .git vendor node_modules target build dist coverage DerivedData Pods __pycache__ venv env virtualenv site-packages caches backups uv-cache".split()
)


def recorded_path(cwd, raw):
    """Resolve literal POSIX references. The recording host may have a different home.

    A shell variable, URI, glob, Windows drive or home shorthand cannot safely
    identify a checkout. Never expand them using this machine's environment.
    """
    if (
        not isinstance(raw, str)
        or not raw
        or not raw.isprintable()
        or re.match(r"^(?:~|%[^%]+%|[a-zA-Z][\w+.-]*:|//)", raw)
        or any(c in raw for c in ("$", "\\", "*", "?"))
        or ".." in raw.split("/")
    ):
        return None
    if os.path.isabs(raw):
        return os.path.normpath(raw)
    if not cwd or not os.path.isabs(cwd):
        return None
    return os.path.normpath(os.path.join(cwd, raw))


def allowed(part):
    return (
        part not in SKIP
        and not part.startswith(".")
        and not part.endswith((".app", ".photoslibrary", ".noindex", ".framework"))
        and not re.search(
            r"(?i)backup|recovery keys|mac storage review|^agent-transcripts$|^credentials?$|^secrets?$",
            part,
        )
    )


PRIVATE_FILES = re.compile(
    r"(?i)^(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|kubeconfig(?:\..*)?|"
    r"(?:api[-_]?keys?|auth|client[-_]?secrets?|service[-_]?account(?:[-_][\w.-]+)?|local[-_.]settings|appsettings(?:\.[\w-]+)?|(?:config|settings)\.local)\.(?:json|toml|ya?ml|ini)|"
    r".*\.(?:pfx|p8|kdbx|keystore|keychain(?:-db)?|tfstate(?:\..*)?|tfvars(?:\.json)?))$"
)


def private_config(rel):
    return bool(
        PRIVATE_FILES.fullmatch(rel.name)
        or (
            any(p in {".claude", ".codex", ".agents"} for p in rel.parts)
            and rel.name.casefold()
            in {
                "config.toml",
                "settings.json",
                "settings.local.json",
                "auth.json",
                "mcp.json",
                "local.json",
            }
        )
    )


def eligible(rel):
    return (
        not rel.is_absolute()
        and not private_config(rel)
        and all(
            allowed(p) or p in {".github", ".claude", ".agents", ".codex"}
            for p in rel.parts
        )
        and not re.search(
            r"(?i)(?:token[s]?|password[s]?|credentials?|secrets?|private[-_]?key|id_rsa)(?:\.|$)|\.(pem|key|p12|jks|mobileprovision)$",
            rel.name,
        )
    )


def discover(roots, excluded=(), deny=None):
    seen = set()
    for root in roots:
        root = Path(root).expanduser().resolve()
        if not root.is_dir():
            continue
        dev = root.stat().st_dev
        for base, dirs, files in os.walk(root, followlinks=False):
            p = Path(base)
            if p in seen or p in excluded or (deny and deny(p)):
                dirs.clear()
                continue
            seen.add(p)
            if (
                p != Path.home()
                and (".git" in dirs or ".git" in files)
                and not (p / ".git").is_symlink()
            ):
                yield p
            keep = []
            for d in dirs:
                if not allowed(d):
                    continue
                try:
                    child = p / d
                    if not child.is_symlink() and child.stat().st_dev == dev:
                        keep.append(d)
                except OSError:
                    pass
            dirs[:] = sorted(keep, reverse=True)


if __name__ == "__main__":
    for path in discover([Path.home()]):
        print(path, flush=True)
