"""Bounded, deterministic project descriptions. Never render repository prose."""

import os
import re
import stat
from collections import Counter
from pathlib import Path

from profile_graph import identifier

TECHNOLOGIES = {
    "react": "React",
    "react-dom": "React",
    "next": "Next.js",
    "vue": "Vue",
    "svelte": "Svelte",
    "fastapi": "FastAPI",
    "flask": "Flask",
    "django": "Django",
    "express": "Express",
    "electron": "Electron",
    "@tauri-apps": "Tauri",
    "@angular": "Angular",
    "vite": "Vite",
    "vitest": "Vitest",
    "bun": "Bun",
    "bun:test": "Bun",
    "bun:sqlite": "SQLite",
    "sqlite3": "SQLite",
    "better-sqlite3": "SQLite",
    "pytest": "pytest",
    "playwright": "Playwright",
    "@playwright": "Playwright",
    "torch": "PyTorch",
    "pandas": "pandas",
    "numpy": "NumPy",
    "transformers": "Transformers",
    "@supabase": "Supabase",
    "drizzle-orm": "Drizzle",
    "pg": "PostgreSQL",
    "sqlalchemy": "SQLAlchemy",
    "redis": "Redis",
    "matplotlib": "Matplotlib",
    "polars": "Polars",
    "@prisma": "Prisma",
    "prisma": "Prisma",
    "langchain": "LangChain",
    "pydantic": "Pydantic",
    "streamlit": "Streamlit",
    "@modelcontextprotocol": "MCP",
}
DOMAINS = {
    "Agent memory": r"\b(memory retrieval|agent memory|long.term memory|claude.mem|memory for agents)\b",
    "Evaluation": r"\b(benchmark\w*|evaluation suite|evaluation harness)\b",
    "Training": r"\b(fine.tuning|pretraining|model training|train a model|training loop)\b",
    "Research tools": r"\b(research (?:assistant|agent|environment|ide)|scientific discovery|literature review)\b",
    "Developer tools": r"\b(developer tool\w*|coding agent\w*|code editor|cli tool\w*|ide extension)\b",
    "Analytics": r"\b(analytics|reporting|data visuali[sz]ation|metrics dashboard)\b",
    "Desktop": r"\b(macos app|desktop (?:application|app|client)|appkit|swiftui|electron app)\b",
    "Web product": r"\b(web app|website|web application|landing page|frontend)\b",
    "Media": r"\b(video edit\w*|speech recognition|transcription|audio processing|podcast)\b",
    "Search": r"\b(retrieval|semantic search|search engine|information retrieval|embeddings)\b",
    "Automation": r"\b(workflow automation|automate\w*|orchestrat\w*)\b",
}
_ROLES = {
    "Tests": r"(^|/)(__tests__|tests?|specs?)/|[._](test|spec)\.|/test_",
    "Interface": r"(^|/)(ui|frontend|pages|views?|components|renderer|screens|appkit)/",
    "Storage": r"(^|/)(db|sqlite|persistence|storage|database|migrations|store)/",
    "Services": r"(^|/)(api|services?|backend|server|routes?|handlers)/",
    "Integration": r"(^|/)(integrations?|plugins?|connectors?|hooks?)/",
    "Documentation": r"(^|/)(docs?|wiki)/|\.mdx?$",
}
ROLES = [(k, re.compile(v, re.IGNORECASE)) for k, v in _ROLES.items()]


def read_intro(root, name):
    # Only a top-level tracked/indexed README may supply local topic tags.
    if name.lower() not in ("readme.md", "readme.rst", "readme.txt", "readme"):
        return ""
    try:
        path = Path(root, name)
        st = path.lstat()
        if (
            not stat.S_ISREG(st.st_mode)
            or st.st_nlink != 1
            or getattr(st, "st_flags", 0) & 0x40000000
        ):
            return ""
        with os.fdopen(
            os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb"
        ) as f:
            return f.read(4096).decode("utf-8", errors="ignore")
    except OSError:
        return ""


def infer_domains(text):
    return [
        name
        for name, rx in DOMAINS.items()
        if re.search(rx, text[:4096], re.IGNORECASE)
    ][:4]


def architecture(c, root, p, paths, safe):
    tech = Counter()
    roles = Counter()
    sources = {}
    intro = ""
    for path in paths:
        for role, rx in ROLES:
            if rx.search(path):
                roles[role] += 1
                break
        if p["scope"] != "remote" and path.lower() in (
            "readme.md",
            "readme",
            "readme.rst",
            "readme.txt",
        ):
            intro = read_intro(root, path)
    # Only names in a fixed public vocabulary can leave this function.
    for path, imports in c.execute(
        """select f.path,j.value from files f join facts b using(digest),
     json_each(b.imports) j where f.root=?""",
        (root,),
    ):
        if path not in paths or not isinstance(imports, str):
            continue
        key = imports.split("/")[0].split(".")[0]
        if key in TECHNOLOGIES:
            name = TECHNOLOGIES[key]
            tech[name] += 1
            if safe(path):
                sources.setdefault(name, path)
    hubs = Counter()
    for a, b in c.execute("select source,target from edges where root=?", (root,)):
        if a in paths and b in paths:
            hubs[b] += 1
    p.update(
        tech=tech.most_common(10),
        techSources=sources,
        roles=roles,
        domains=infer_domains(intro) if intro else p.get("domains", []),
        hubs=[(k, v) for k, v in hubs.most_common() if v >= 2 and safe(k)][:5],
        edges=sum(hubs.values()),
    )


def inventory_edges(stage, projects):
    for p in projects:
        project = p["key"]
        at = (p.get("latest") or 0) * 1000
        for lang in p["langs"]:
            stage.add(
                "index", project, project, "language", lang, at=at, basis="extension"
            )
        for label, count in p.get("tech", []):
            stage.add("index", project, project, "uses", label, at=at, basis="import")
        for label in p.get("domains", []):
            stage.add(
                "index", project, project, "topic", label, at=at, basis="documentation"
            )
        for label in p.get("roles", {}):
            stage.add(
                "index", project, project, "component", label, at=at, basis="path"
            )
        if p["scope"] != "checkout":
            owner = identifier("owner", p["name"].partition("/")[0])
            stage.add("catalog", project, owner, "owns", project, at=at, basis="GitHub")
        for j, _, _ in p["links"]:
            stage.add(
                "index",
                project,
                project,
                "shares",
                projects[j]["key"],
                at=at,
                basis="exact fingerprint",
            )


def timeline(p, history, safe):
    commits = []
    activity = Counter()
    for week, counts in sorted(history.items()):
        if not re.fullmatch(r"\d{4}-W\d{2}", week):
            continue
        commits.append((week, counts.get("#commits", 0)))
        for name, count in counts.items():
            if name != "#commits" and safe(name):
                activity[name] += count
    p["weeks"] = commits[-12:]
    p["hotspots"] = activity.most_common(5)


def installed(home, safe, patterns=()):
    """Only registry labels. Do not open a SKILL.md, plugin config or credential store."""
    import json

    from main import denied

    skills = {}
    plugins = []
    for folder in [".claude/skills", ".agents/skills", ".codex/skills"]:
        base = home / folder
        if not base.is_dir() or base.resolve() != base or denied(base, patterns):
            continue
        for item in base.iterdir():
            label = item.name
            if (
                not safe(label)
                or not re.fullmatch(r"[\w-]{1,60}", label)
                or item.is_symlink()
                or denied(item, patterns)
                or not item.is_dir()
            ):
                continue
            if (item / "SKILL.md").is_file() and not (item / "SKILL.md").is_symlink():
                skills.setdefault(label, []).append(folder)
    registry = home / ".claude/plugins/installed_plugins.json"
    try:
        if (
            registry.is_file()
            and registry.resolve() == registry
            and registry.stat().st_size < 2_000_000
            and not denied(registry, patterns)
        ):
            data = json.loads(registry.read_text())
            for label in data.get("plugins", {}):
                if (
                    safe(label)
                    and re.fullmatch(r"[\w.-]+@[\w.-]+", label)
                    and not denied(label, patterns)
                ):
                    plugins.append(label)
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    return {"skills": skills, "plugins": sorted(plugins)}
