import path from "node:path";

export function escapeProjectKeyForAnnotation(value: string): string {
  return value
    .replaceAll("%", "%25")
    .replaceAll(";", "%3b")
    .replaceAll("<", "%3c")
    .replaceAll(">", "%3e")
    .replaceAll("\r", "%0d")
    .replaceAll("\n", "%0a");
}

export function normalizeGitRemoteToProjectKey(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim().replace(/^git:/i, "");
  if (!trimmed) {
    return null;
  }

  // SCP-style git@github.com:owner/repo(.git)
  const scpMatch = /^(?:[^@\s]+@)?([a-z0-9.-]+):([^/\s][^\s]*)$/i.exec(trimmed);
  if (scpMatch) {
    const host = scpMatch[1]!.toLowerCase();
    const repoPath = scpMatch[2]!.replace(/^\/+/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
    if (!repoPath) {
      return null;
    }
    return escapeProjectKeyForAnnotation(`${host}/${repoPath}`);
  }

  // URL-style https://github.com/owner/repo(.git) or ssh://git@github.com/owner/repo.git
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const repoPath = parsed.pathname.replace(/^\/+/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
    if (!host || !repoPath) {
      return null;
    }
    return escapeProjectKeyForAnnotation(`${host}/${repoPath}`);
  } catch {
    return null;
  }
}

export function normalizeProjectKey(raw: string | undefined | null): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith("path:")) {
    return `path:${escapeProjectKeyForAnnotation(path.resolve(trimmed.slice(5)))}`;
  }
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("ssh://") ||
    trimmed.startsWith("git@") ||
    trimmed.startsWith("git:")
  ) {
    return normalizeGitRemoteToProjectKey(trimmed);
  }
  // Already normalized host/owner/repo key
  const cleaned = trimmed.replace(/\.git$/i, "").replace(/^\/+/, "").replace(/\/+$/, "");
  const slashIdx = cleaned.indexOf("/");
  if (slashIdx > 0) {
    const host = cleaned.slice(0, slashIdx).toLowerCase();
    const rest = cleaned.slice(slashIdx + 1);
    return escapeProjectKeyForAnnotation(`${host}/${rest}`);
  }
  return escapeProjectKeyForAnnotation(cleaned.toLowerCase());
}

export function normalizeActiveProjectKeys(keys: readonly string[] | undefined): string[] {
  if (!keys || keys.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of keys) {
    for (const part of raw.split(";")) {
      const normalized = normalizeProjectKey(part);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        result.push(normalized);
      }
    }
  }
  return result;
}

export function extractProjectKeysFromTags(tags: readonly string[] | undefined): string[] {
  if (!tags || tags.length === 0) {
    return [];
  }
  const rawKeys: string[] = [];
  for (const tag of tags) {
    const trimmed = tag.trim();
    if (trimmed.startsWith("project:")) {
      rawKeys.push(trimmed.slice("project:".length));
    } else if (trimmed.startsWith("repo:")) {
      rawKeys.push(trimmed.slice("repo:".length));
    }
  }
  return normalizeActiveProjectKeys(rawKeys);
}

export function projectKeysMatch(
  storedProjectKey: string | null | undefined,
  activeKeys: readonly string[],
): "exact" | "global" | "mismatch" {
  if (!storedProjectKey) {
    return "global";
  }
  if (activeKeys.length === 0) {
    return "exact";
  }
  const activeSet = new Set(activeKeys);
  const storedList = storedProjectKey
    .split(";")
    .map((k) => k.trim())
    .filter(Boolean);
  if (storedList.length === 0) {
    return "global";
  }
  return storedList.some((key) => activeSet.has(key)) ? "exact" : "mismatch";
}
