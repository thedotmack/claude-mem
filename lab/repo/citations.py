"""Stream successful same-turn reads cited by Claude. Never retain message contents."""

import hashlib
import json
import os
import re

from context import usable
from scope import recorded_path
from signals import locate


def cited(path, selected):
    prompt = None
    turn = 0
    current = None
    reads = {}
    confirmed = set()
    with path.open("rb") as stream:
        for raw in stream:
            try:
                row = json.loads(raw)
            except ValueError:
                prompt = None
                continue
            if (
                not isinstance(row, dict)
                or row.get("isSidechain")
                or row.get("type") not in ("user", "assistant")
            ):
                continue
            cwd = row.get("cwd")
            root = locate(cwd, selected) if isinstance(cwd, str) else None
            msg = row.get("message")
            if not root or not isinstance(msg, dict):
                prompt = None
                continue
            content = msg.get("content")
            if row["type"] == "user" and isinstance(content, str):
                turn += 1
                identity = row.get("uuid") or turn
                prompt = content if not row.get("isMeta") and usable(content) else None
                current = root
                reads.clear()
                confirmed.clear()
                continue
            if not isinstance(content, list) or root != current or not prompt:
                continue
            if row["type"] == "user" and not all(
                isinstance(b, dict) and b.get("type") == "tool_result" for b in content
            ):
                prompt = None
                continue
            for block in content:
                if not isinstance(block, dict):
                    continue
                if row["type"] == "user":
                    k = block.get("tool_use_id")
                    if isinstance(k, str) and k in reads and not block.get("is_error"):
                        confirmed.add(reads[k])
                elif block.get("type") == "tool_use" and block.get("name") == "Read":
                    args = block.get("input")
                    name = args.get("file_path") if isinstance(args, dict) else None
                    if isinstance(name, str) and isinstance(block.get("id"), str):
                        full = recorded_path(cwd, name)
                        if locate(full, selected) == root:
                            reads[block["id"]] = os.path.relpath(full, root)
                elif block.get("type") == "text" and isinstance(block.get("text"), str):
                    for rel in confirmed:
                        if rel in block["text"]:
                            key = hashlib.sha256(
                                json.dumps([identity, prompt]).encode()
                            ).hexdigest()
                            yield root, key, prompt, rel


def reconcile(c, selected, base):
    # Inspect only the top-level transcript folders of explicitly enrolled checkouts.
    folders = {base / re.sub("[^a-zA-Z0-9]", "-", root) for root in selected}
    evidence = []
    for folder in folders:
        if folder.is_symlink():
            continue
        for path in folder.glob("*.jsonl"):
            if not path.is_file() or path.is_symlink():
                continue
            event = "read-" + hashlib.sha256(path.stem.encode()).hexdigest()
            try:
                for root, turn, q, rel in cited(path, selected):
                    evidence.append((root, event + ":" + turn, q, rel))
            except OSError:
                continue
    from knowledge import reconcile_links

    reconcile_links(c, selected, evidence, "citation")
