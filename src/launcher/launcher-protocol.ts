/**
 * Single source of truth for the on-PATH `claude-mem` launcher's protocol.
 * The launcher prints it for `--version`; the installer and the SessionStart
 * self-heal (plugin/scripts/ensure-launcher.cjs) compare against it to decide
 * whether the placed binary is current. Bump it when the launcher's contract
 * with hooks.json or the installer changes, or when a launcher fix must reach
 * binaries already on PATH: an older protocol is the only signal that makes the
 * installer and the self-heal recompile an existing launcher.
 *
 * History:
 * 1 — initial on-PATH launcher.
 * 2 — Bun discovery fixes: no re-exec loop on Bun < 1.2.16 (#4933, #4940) and
 *     Windows checks explicit/known Bun paths before a bounded where.exe
 *     lookup (#4934, #4966).
 * 3 — `hook` runs the hook-only plugin/scripts/hook-service.cjs when present
 *     (falling back to worker-service.cjs), so a hook no longer parses the
 *     whole worker bundle.
 * 4 — preserve the exit status of the new local messages subcommand.
 * 5 — forward a complete hook JSON payload without waiting for stdin to close.
 * 6 — remember a where.exe Bun path on disk so later hooks skip the lookup
 *     (#6761).
 * 7 — quote a .cmd/.bat Bun shim's arguments for cmd.exe per argument ("" for
 *     embedded quotes) instead of shell:true (#6824).
 * 8 — scope the Claude Code plugin toggle to Claude hooks so installed
 *     launchers still dispatch other hosts' hooks and shared worker commands.
 * 9 — skip retired or staged cache roots even when a host supplies a root hint.
 */
export const LAUNCHER_PROTOCOL = 9;
