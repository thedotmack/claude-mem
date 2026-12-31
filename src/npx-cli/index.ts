/**
 * The `claude-mem` command.
 *
 * Install-side commands (install, repair, update, uninstall, prune) run here
 * under Node and need no Bun. Runtime commands (start, stop, status, search,
 * mcp…) are handed to the installed plugin, which runs under Bun. A bare
 * `npx claude-mem`, or one that starts with a flag, means install.
 */
// Thanks to Divam Gupta, Casey, and Victoria.
import { parseArgs, styleText } from 'node:util';
import { readPluginVersion } from './utils/paths.js';
import type { InstallOptions } from './commands/install.js';
import { resolveInstallerProviderChoice } from './installer-provider-choice.js';
import { parseWebRef } from './install/web-ref.js';
import { SETUP_MODES, type SetupMode } from '../shared/setup-install.js';
import { captureCliEvent } from '../services/telemetry/cli-telemetry.js';
import { cliCommandFeature } from '../services/telemetry/usage.js';

const args = process.argv.slice(2);
const firstArg = args[0]?.toLowerCase() ?? '';
// If the first token is a flag (e.g. `npx claude-mem --provider claude`),
// treat the invocation as `install` with those flags. Help/version flags are
// handled directly so they don't get swallowed by the install path.
const HELP_OR_VERSION_FLAGS = new Set(['-h', '--help', '-v', '--version']);
const command =
  firstArg.startsWith('-') && !HELP_OR_VERSION_FLAGS.has(firstArg)
    ? 'install'
    : firstArg;

function printHelp(): void {
  const version = readPluginVersion();

  console.log(`
${styleText('bold', 'claude-mem')} v${version} — your coding agent remembers between sessions

${styleText('bold', 'Install Commands')} (no Bun required):
  ${styleText('cyan', 'npx claude-mem')}                     Interactive install
  ${styleText('cyan', 'npx claude-mem install')}              Interactive install (also puts the claude-mem hook launcher on PATH)
  ${styleText('cyan', 'npx claude-mem install --teambrain [invite-link]')}   Install with included Cloud Sync and team folders (--no-share to skip sharing)
  ${styleText('cyan', 'npx claude-mem repo-index setup')}     Choose workspace folders for the local repository index
  Installing for a user who is available? Run npx claude-mem install --setup browser and keep it running.
  User unavailable? Use --setup defer to leave their choices for the first visit to the web GUI.
  ${styleText('cyan', 'npx claude-mem install --setup browser|defer')}   Open web setup now, or save it for later (works from agent shells)
  ${styleText('cyan', 'npx claude-mem install --ide <id>')}   Install for specific IDE
  ${styleText('cyan', 'npx claude-mem install --ide dsh --dsh-profile <name>')}   Install DeepSeek Harness (default profile: web)
  ${styleText('cyan', 'npx claude-mem install --provider claude|codex|gemini|openrouter|host')}   Set LLM provider explicitly. Without install flags, agent shells save setup for the web GUI. codex, gemini and openrouter need a cmem.ai sign-in in a browser; claude and host need no claude-mem account
  ${styleText('cyan', 'npx claude-mem install --model <id>')}   Set Claude or Codex model (when provider=claude|codex)
  ${styleText('cyan', 'npx claude-mem install --no-auto-start')}   Skip worker auto-start at the end
  ${styleText('cyan', 'npx claude-mem install --disable-auto-memory')}   Explicitly disable Claude Code native auto-memory
  ${styleText('cyan', 'npx claude-mem install --runtime worker|server')}   Select runtime non-interactively (server prints the docker compose command for pg+redis without running it, and provisions a hook API key only when CLAUDE_MEM_SERVER_DATABASE_URL is set; otherwise set CLAUDE_MEM_SERVER_DATABASE_URL before running npx claude-mem server keys rotate once Postgres is up)
  ${styleText('cyan', 'npx claude-mem install --runtime server --server-url <url>')}   Point the server runtime at a specific base URL
  ${styleText('cyan', 'npx claude-mem repair')}                Repair runtime (re-runs Bun setup and bun install in plugin cache)
  ${styleText('cyan', 'npx claude-mem prune [--dry-run] [--keep <n>] [--npx]')}   Remove superseded plugin cache versions (default) or claude-mem npx cache entries with --npx (keeps newest 1 version + entries younger than 24 h)
  ${styleText('cyan', 'npx claude-mem update')}               Update while keeping your setup; asks only for missing configuration
  ${styleText('cyan', 'npx claude-mem uninstall')}            Remove plugin, configs and the hook launcher
  ${styleText('cyan', 'npx claude-mem version')}              Print version
  ${styleText('cyan', 'claude-mem messages status|enable|disable')}   Show or change the "Messages from Claude-Mem" note (on by default)

${styleText('bold', 'Year in Review')} (requires Bun and local Claude-Mem history):
  ${styleText('cyan', 'npx claude-mem@latest 2026')}         Watch your 2026 recap and share a card

${styleText('bold', 'Runtime Commands')} (requires Bun, delegates to installed plugin):
  ${styleText('cyan', 'npx claude-mem sync connect --account <account-id>')}   Connect an installed computer without importing history
  ${styleText('cyan', 'npx claude-mem sync setup')}           Connect your existing Cloud Sync account and import this workspace's last 30 days of prompts
  ${styleText('cyan', 'npx claude-mem start')}                Start worker service
  ${styleText('cyan', 'npx claude-mem stop')}                 Stop worker service
  ${styleText('cyan', 'npx claude-mem restart')}              Restart worker service
  ${styleText('cyan', 'npx claude-mem status')}               Show worker status
  ${styleText('cyan', 'npx claude-mem doctor')}               Diagnose install/runtime health (Bun, hook launcher, worker)
  ${styleText('cyan', 'npx claude-mem codex')}                Launch Codex with the Claude-Mem banner
  ${styleText('cyan', 'npx claude-mem codex desktop [path]')} Launch the Codex Desktop workspace
  ${styleText('cyan', 'npx claude-mem connection <platform>')}  Check recent local capture receipts in the current project
  ${styleText('cyan', 'npx claude-mem telemetry status|enable|disable')}   Manage anonymous telemetry (on by default, opt-out)
  ${styleText('cyan', 'npx claude-mem top-of-mind import <path> [--off]')}   Import a how-to graph file into top of mind (--off turns it off)
  ${styleText('cyan', 'npx claude-mem me')}                   Open your personal AI page, a private memory of you on this computer; ${styleText('cyan', 'npx claude-mem me --help')} lists the rest
  ${styleText('cyan', 'npx claude-mem server start')}         Start server service
  ${styleText('cyan', 'npx claude-mem server stop')}          Stop server service
  ${styleText('cyan', 'npx claude-mem server restart')}       Restart server service
  ${styleText('cyan', 'npx claude-mem server status')}        Show server status
  ${styleText('cyan', 'npx claude-mem server api-key create|list|revoke')}   Manage API keys
  ${styleText('cyan', 'npx claude-mem worker start|stop|restart|status')}    Worker compatibility aliases
  ${styleText('cyan', 'npx claude-mem wire <command>')}       Run the wire gateway (agent model traffic relay; separate from the worker); ${styleText('cyan', 'npx claude-mem wire')} lists its commands
  ${styleText('cyan', 'npx claude-mem search <query>')}       Search observations
  ${styleText('cyan', 'npx claude-mem mcp')}                    Start the stdio MCP server
  ${styleText('cyan', 'npx claude-mem hook cursor <event>')}    Run Cursor hook forwarding
  ${styleText('cyan', 'npx claude-mem adopt [--dry-run] [--branch <name>]')}    Stamp merged worktrees into parent project
  ${styleText('cyan', 'npx claude-mem cleanup [--dry-run]')}    Run one-time v12.4.3 pollution cleanup (or preview counts)
  ${styleText('cyan', 'npx claude-mem cleanup --chroma')}       Remove the old search index after confirmation (or use --yes)
  ${styleText('cyan', 'npx claude-mem project merge <from> <into> [--dry-run]')}    Fold one project's memory into another (non-destructive, syncs)
  ${styleText('cyan', 'npx claude-mem backup run|status|list')}   Manage local DB snapshots
  ${styleText('cyan', 'npx claude-mem restore <file>')}       Restore the DB from a snapshot
  ${styleText('cyan', 'npx claude-mem import chats --workspace | <file or folder> [--apply]')}    Preview or replay the last 30 days of chat history into dated observations
  ${styleText('cyan', 'npx claude-mem work-state recover --from opencode [--apply]')}   Preview or recover lost work_state_write entries from a host SQLite DB
  ${styleText('cyan', 'npx claude-mem import --from mem0 --source-account <label> --user <id> --project <name>')}   Import Mem0 memories (MEM0_API_KEY)
  ${styleText('cyan', 'npx claude-mem import --from supermemory --source-account <label> --namespace <id> --project <name>')}   Import Supermemory memories (SUPERMEMORY_API_KEY); add --documents for source text, --platform <host> for a host other than Claude Code, or --dry-run to preview
  ${styleText('cyan', 'npx claude-mem observer backfill-titans [--apply]')}   Preview or fill historical conversation memories across projects on your Claude-Mem observer. See --help for limits
  ${styleText('cyan', 'npx claude-mem observer dream --project NAME --question TEXT [--dynamic] [--apply]')}   Preview matching transcript events or re-observe them with your Claude-Mem observer. See --help for turn ranges and saving
  ${styleText('cyan', 'npx claude-mem transcript watch [--config <path>]')}     Start transcript watcher
  ${styleText('cyan', 'npx claude-mem memory ingest [--source <dir> | --all] [--dry-run] [--require-cwd]')}   Import Claude Code auto-memory notes as observations
  ${styleText('cyan', 'npx claude-mem antigravity-cli install|status|uninstall')}   Manage Antigravity CLI hooks + MCP config
  ${styleText('cyan', 'npx claude-mem kimi install|status|uninstall')}   Manage Kimi Code CLI hooks + MCP config
  ${styleText('cyan', 'npx claude-mem hermes install --mcp-only --project-cwd <absolute-directory>')}   Connect Hermes MCP without selecting a memory provider
  ${styleText('cyan', 'npx claude-mem hermes status')}   Inspect the selected Hermes profile, provider, and MCP registration
  ${styleText('cyan', 'npx claude-mem hermes uninstall')}   Remove the owned Hermes integration; keep other settings and memories
  ${styleText('cyan', 'npx claude-mem imessage setup')}       Connect a Photon iMessage line for the group chat observer
  ${styleText('cyan', 'npx claude-mem imessage observe')}     Turn every group chat the line is in into Claude-Mem observations (one project per chat)
  ${styleText('cyan', 'npx claude-mem imessage mac chats')}   List the chats on this Mac; the Claude-Mem Messages app picks which ones to observe
  ${styleText('cyan', 'npx claude-mem gbrain import [--apply] [--limit N | --all]')}   Preview, then send new or changed GBrain pages as observations in the gbrain project (one observer call per page)
  ${styleText('cyan', 'npx claude-mem aider install|status|uninstall|sync')}   Manage Aider file-based context
  ${styleText('cyan', 'npx claude-mem gemini install|status|uninstall')}   Manage Gemini CLI capture hooks
  ${styleText('cyan', 'npx claude-mem devin connect')}      Connect a Devin cloud organization and its Bots
  ${styleText('cyan', 'npx claude-mem devin install|status|uninstall')}   Manage Devin CLI / Devin Desktop hooks + MCP
  ${styleText('cyan', 'npx claude-mem cursor install|status|uninstall')}  Manage automatic recall in the current Cursor checkout
  ${styleText('cyan', 'npx claude-mem zcode install|status|uninstall')}   Manage ZCode hooks + MCP
  ${styleText('cyan', 'npx claude-mem kiro install|status|uninstall')}   Manage Kiro IDE hooks + MCP
  ${styleText('cyan', 'npx claude-mem mcode install|status|uninstall')}   Manage MiniMax Code hooks + MCP
  ${styleText('cyan', 'npx claude-mem muse-code install|status|uninstall')}   Manage Muse Code hooks + MCP
  ${styleText('cyan', 'npx claude-mem atomcode install|status|uninstall')}   Manage AtomCode hooks + MCP
  ${styleText('cyan', 'npx claude-mem t3code status|uninstall [--settings <path>]')}   Inspect or disable T3 Code provider plugins
  ${styleText('cyan', 'npx claude-mem pi install|status|uninstall')}   Manage the native Pi extension
  ${styleText('cyan', 'npx claude-mem grok install|status|uninstall')}   Load recalled memory into Grok Build sessions (current folder)

${styleText('bold', 'TeamBrain')} (one shared brain for your team; your own memory stays private):
  ${styleText('cyan', 'npx claude-mem teambrain start')}                Create a team on cmem.ai
  ${styleText('cyan', 'npx claude-mem teambrain join <invite-link>')}   Join a team, then choose which projects to share
  ${styleText('cyan', 'npx claude-mem teambrain status|share|leave')}   Check your teams, change what you share, or leave
  ${styleText('cyan', 'npx claude-mem teambrain backfill --days 30')}   Copy recent shared observations into the team feed (1–90 days)

${styleText('bold', 'Claude Code Hooks')}:
  Each hook runs ${styleText('cyan', 'claude-mem hook claude-code <event>')} directly, with no shell.
  That ${styleText('cyan', 'claude-mem')} is a small launcher the installer places on PATH:
  ~/.local/bin (macOS/Linux) or %LOCALAPPDATA%\\claude-mem\\bin (Windows).
  Hook error 'Executable not found in $PATH: "claude-mem"'? Run ${styleText('cyan', 'npx claude-mem install')},
  restart your terminal or IDE, then check ${styleText('cyan', 'npx claude-mem doctor')}.

${styleText('bold', 'Agent IDs')} (for --ide):
  claude-code, cursor, grok-bot, opencode, openclaw, omp, hermes, pi, dsh,
  windsurf, codex-cli, t3code (aliases: t3, t3-code), kimi, devin, copilot-cli, copilot-vscode, jetbrains-air, junie, antigravity, goose,
  roo-code, warp, zed, amp, zcode, kiro, mcode, muse-code, atomcode
`);
}

function parseInstallOptions(argv: string[]): InstallOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      ide: { type: 'string' },
      provider: { type: 'string' },
      model: { type: 'string' },
      runtime: { type: 'string' },
      setup: { type: 'string' },
      'server-url': { type: 'string' },
      'dsh-profile': { type: 'string' },
      ref: { type: 'string' },
      'no-share': { type: 'boolean' },
      'no-auto-start': { type: 'boolean' },
      'disable-auto-memory': { type: 'boolean' },
    },
    strict: false,
    allowPositionals: true,
  });
  const flag = (name: string): string | undefined =>
    typeof values[name] === 'string' ? (values[name] as string) : undefined;
  const provider = flag('provider');
  if (provider !== undefined && provider !== 'claude' && provider !== 'codex' && provider !== 'gemini' && provider !== 'openrouter' && provider !== 'host') {
    console.error(`Unknown --provider: ${provider}. Allowed: claude, codex, gemini, openrouter, host`);
    process.exit(1);
  }
  const runtime = flag('runtime');
  if (runtime !== undefined && runtime !== 'worker' && runtime !== 'server' && runtime !== 'server-beta') {
    console.error(`Unknown --runtime: ${runtime}. Allowed: worker, server`);
    process.exit(1);
  }
  const setup = flag('setup');
  if (setup !== undefined && !SETUP_MODES.includes(setup as SetupMode)) {
    console.error(`Unknown --setup: ${setup}. Allowed: browser, defer`);
    process.exit(1);
  }
  if (setup && (provider || (runtime && runtime !== 'worker') || values['no-auto-start'] === true && setup === 'browser')) {
    console.error('--setup requires the worker runtime without --provider; --setup browser also requires auto-start.');
    process.exit(1);
  }
  const ide = flag('ide');
  let resolvedProvider = provider as InstallOptions['provider'];
  // Non-TTY grok-bot: CMEM Pro is the user default. The 'cmem' sentinel is
  // prompt-only (install.ts maps it to openrouter + cmem-observer + OAuth).
  // Interactive installs still get the CMEM/Claude prompt. `--provider host`
  // stays an explicit loopback-shim opt-in.
  if (!setup && !resolvedProvider && process.stdin.isTTY !== true) {
    const implicit = resolveInstallerProviderChoice({ ide });
    if (implicit) {
      resolvedProvider = implicit as InstallOptions['provider'];
    }
  }
  return {
    ide,
    provider: resolvedProvider,
    // Both the explicit flag and the grok-bot implicit cmem default are
    // explicit product choices; install.ts only defaults when this is unset.
    providerSource: resolvedProvider ? 'flag' : undefined,
    model: flag('model'),
    noShare: values['no-share'] === true,
    noAutoStart: values['no-auto-start'] === true,
    disableAutoMemory: values['disable-auto-memory'] === true,
    runtime: runtime as InstallOptions['runtime'],
    setup: setup as InstallOptions['setup'],
    serverUrl: flag('server-url'),
    dshProfile: flag('dsh-profile'),
    webRef: parseWebRef(flag('ref')),
  };
}

// Handle help before running commands that would otherwise ignore or reject it,
// including after a verb (`kimi uninstall --help`). TeamBrain prints its own
// help, and search accepts a free-form query that can contain either help flag.
const HELP_AWARE_COMMANDS = new Set([
  '', 'install', 'update', 'upgrade', 'uninstall', 'remove', 'repair', 'prune',
  'start', 'stop', 'restart', 'status', 'doctor', 'connection', 'mcp', 'hook',
  'adopt', 'cleanup', 'work-state',
  'memory', 'import', 'telemetry', 'project', 'backup', 'restore', 'server', 'worker', 'transcript',
  'gemini', 'kimi', 'hermes', 'imessage', 'gbrain', 'aider', 'devin', 'cursor', 'zcode', 'kiro', 'mcode', 'muse-code', 'atomcode', 'antigravity-cli', 'pi', 't3code', 't3-code', 't3', 'grok',
]);

async function main(): Promise<void> {
  // A private review runs entirely from this package, even before the worker
  // is started. The shared launcher counts recap attempts. Skip cli_command.
  if (command === '2026') {
    const { runYearReview } = await import('./commands/year-review.js');
    process.exitCode = runYearReview(args.slice(1));
    return;
  }
  // Sent alongside the command, not before it, so a slow network never delays
  // the command; awaited after it, and captureCliEvent bounds itself to one
  // 2s timeout. A command that calls process.exit before the post finishes
  // loses this event, which is accepted. Opt-out returns before any network
  // call. Install, update, uninstall, hook and start already have their own
  // events and are not counted here.
  const feature = cliCommandFeature(command);
  const cliCommandCapture = feature && !(HELP_AWARE_COMMANDS.has(command) && args.slice(1).some((arg) => arg === '--help' || arg === '-h'))
    ? captureCliEvent('cli_command', { feature })
    : undefined;
  try {
    await runCommand();
  } finally {
    await cliCommandCapture;
  }
}

async function runCommand(): Promise<void> {
  // `uninstall --help` must show help, not run the uninstall.
  if (HELP_AWARE_COMMANDS.has(command) && args.slice(1).some((arg) => arg === '--help' || arg === '-h')) {
    if (command === 'devin' && args[1]?.toLowerCase() === 'connect') {
      const { DEVIN_CONNECT_HELP } = await import('./commands/devin-connect.js');
      console.log(DEVIN_CONNECT_HELP);
      return;
    }
    if (command === 'gbrain') {
      const { GBRAIN_USAGE } = await import('./commands/gbrain.js');
      console.log(GBRAIN_USAGE);
      return;
    }
    printHelp();
    return;
  }

  switch (command) {
    case 'repo-index': {
      const { runRepoIndex } = await import('./commands/repository-pilot.js');
      process.exitCode = runRepoIndex(args.slice(1));
      break;
    }
    case 'messages': {
      const { runMessagesCommand } = await import('../cli/messages-command.js');
      process.exitCode = runMessagesCommand(args.slice(1));
      break;
    }
    case 'sync': {
      const { runSyncCommand } = await import('./commands/sync-setup.js');
      process.exitCode = await runSyncCommand(args.slice(1));
      break;
    }
    case 'work-state': {
      const subCommand = args[1]?.toLowerCase();
      if (subCommand === 'recover') {
        const { runWorkStateRecoverCommand } = await import('./commands/runtime.js');
        runWorkStateRecoverCommand(args.slice(2));
      } else {
        console.error(styleText('red', `Unknown work-state subcommand: ${subCommand ?? '(none)'}`));
        console.error(`Usage: npx claude-mem work-state recover --from opencode [--apply]`);
        process.exit(1);
      }
      break;
    }
    case 'import': {
      if (args[1] === 'chats') {
        const { runHistoricalChatImportCommand } = await import('./commands/runtime.js');
        runHistoricalChatImportCommand(args.slice(2));
        break;
      }
      const { runImportCommand } = await import('./commands/import-memory.js');
      await runImportCommand(args.slice(1));
      break;
    }
    case '':
    case 'install': {
      if (args.includes('--teambrain')) {
        const { runTeamInstall } = await import('./commands/teambrain-install.js');
        process.exitCode = await runTeamInstall(firstArg === 'install' ? args.slice(1) : args);
        break;
      }
      const { runInstallCommand } = await import('./commands/install.js');
      await runInstallCommand(parseInstallOptions(args));
      break;
    }

    case 'repair': {
      const { runRepairCommand } = await import('./commands/install.js');
      await runRepairCommand();
      break;
    }

    case 'update':
    case 'upgrade': {
      const { runInstallCommand } = await import('./commands/install.js');
      await runInstallCommand({ update: true });
      break;
    }

    case 'uninstall':
    case 'remove': {
      const { runUninstallCommand } = await import('./commands/uninstall.js');
      await runUninstallCommand();
      break;
    }

    case 'version':
    case '--version':
    case '-v': {
      console.log(readPluginVersion());
      break;
    }

    case 'help':
    case '--help':
    case '-h': {
      printHelp();
      break;
    }

    case 'start': {
      const { runStartCommand } = await import('./commands/runtime.js');
      runStartCommand();
      break;
    }
    case 'stop': {
      const { runStopCommand } = await import('./commands/runtime.js');
      runStopCommand();
      break;
    }
    case 'restart': {
      const { runRestartCommand } = await import('./commands/runtime.js');
      runRestartCommand();
      break;
    }
    case 'status': {
      const { runStatusCommand } = await import('./commands/runtime.js');
      runStatusCommand();
      break;
    }

    case 'doctor': {
      const { runDoctorCommand } = await import('./commands/doctor.js');
      await runDoctorCommand();
      break;
    }

    case 'codex': {
      const { runCodexCommand } = await import('./commands/codex.js');
      process.exitCode = runCodexCommand(args.slice(1));
      break;
    }

    case 'connection': {
      const { runConnectionCommand } = await import('./commands/connection.js');
      await runConnectionCommand(args.slice(1));
      break;
    }

    case 'prune': {
      const { runPruneCommand } = await import('./commands/prune.js');
      await runPruneCommand(args.slice(1));
      break;
    }

    case 'top-of-mind': {
      const { runTopOfMindCommand } = await import('./commands/top-of-mind.js');
      process.exitCode = await runTopOfMindCommand(args.slice(1));
      break;
    }

    case 'me': {
      const { runMeCommand } = await import('./commands/me.js');
      process.exitCode = await runMeCommand(args.slice(1));
      break;
    }

    case 'telemetry': {
      const { runTelemetryCommand } = await import('./commands/telemetry.js');
      await runTelemetryCommand(args.slice(1));
      break;
    }

    case 'teambrain': {
      const { runTeamBrainCommand } = await import('./commands/teambrain.js');
      process.exitCode = await runTeamBrainCommand(args.slice(1));
      break;
    }

    case 'server': {
      const { runServerCommand } = await import('./commands/server.js');
      await runServerCommand(args.slice(1));
      break;
    }

    case 'wire': {
      const { runWireCommand } = await import('./commands/wire.js');
      runWireCommand(args.slice(1));
      break;
    }

    case 'antigravity-cli': {
      const { handleAntigravityCliCommand } = await import('../services/integrations/AntigravityCliHooksInstaller.js');
      const exitCode = await handleAntigravityCliCommand(args[1]?.toLowerCase(), args.slice(2));
      if (typeof exitCode === 'number') {
        process.exit(exitCode);
      }
      break;
    }

    case 't3':
    case 't3-code':
    case 't3code': {
      const { t3CodeStatus, uninstallT3Code } = await import('../services/integrations/T3CodeInstaller.js');
      const { values } = parseArgs({ args: args.slice(2), options: { settings: { type: 'string' } } });
      const options = { settingsPath: values.settings };
      if (args[1] === 'status') process.exit(t3CodeStatus(options));
      if (args[1] === 'uninstall') process.exit(uninstallT3Code(options));
      console.error('Usage: npx claude-mem t3code status|uninstall [--settings <path>]');
      console.error('Install with: npx claude-mem install --ide t3code');
      process.exit(1);
      break;
    }

    case 'pi': {
      const { installPiExtension, uninstallPiExtension, piExtensionStatus } = await import('../services/integrations/PiInstaller.js');
      const action = args[1]?.toLowerCase();
      const code = action === 'install' ? installPiExtension()
        : action === 'uninstall' ? uninstallPiExtension()
        : action === 'status' ? piExtensionStatus() : 1;
      if (!['install', 'uninstall', 'status'].includes(action ?? '')) console.error('Usage: npx claude-mem pi install|status|uninstall');
      process.exitCode = code;
      break;
    }
    case 'gemini': {
      const { handleGeminiCommand } = await import('../services/integrations/GeminiHooksInstaller.js');
      process.exit(await handleGeminiCommand(args[1]?.toLowerCase()));
    }
    case 'kimi': {
      const { handleKimiCommand } = await import('../services/integrations/KimiHooksInstaller.js');
      const exitCode = await handleKimiCommand(args[1]?.toLowerCase(), args.slice(2));
      if (typeof exitCode === 'number') {
        process.exit(exitCode);
      }
      break;
    }
    case 'hermes': {
      const { runHermesCommand } = await import('./commands/hermes.js');
      process.exitCode = await runHermesCommand(args[1]?.toLowerCase(), args.slice(2));
      break;
    }
    case 'imessage': {
      const { runImessageCommand } = await import('./commands/imessage.js');
      process.exitCode = await runImessageCommand(args[1]?.toLowerCase(), args.slice(2));
      break;
    }
    case 'gbrain': {
      const { runGbrainCliCommand } = await import('./commands/gbrain.js');
      process.exitCode = await runGbrainCliCommand(args[1]?.toLowerCase(), args.slice(2));
      break;
    }
    case 'aider': {
      const { handleAiderCommand } = await import('../services/integrations/AiderInstaller.js');
      const exitCode = await handleAiderCommand(args[1]?.toLowerCase(), args.slice(2));
      if (typeof exitCode === 'number') {
        process.exit(exitCode);
      }
      break;
    }
    case 'cursor': {
      const { handleCursorContextCommand } = await import('../services/integrations/CursorHooksInstaller.js');
      process.exitCode = await handleCursorContextCommand(args[1]?.toLowerCase());
      break;
    }
    case 'devin': {
      if (args[1]?.toLowerCase() === 'connect') {
        const { runDevinConnect } = await import('./commands/devin-connect.js');
        process.exitCode = await runDevinConnect(args.slice(2));
        break;
      }
      const { handleDevinCommand } = await import('../services/integrations/DevinHooksInstaller.js');
      process.exit(await handleDevinCommand(args[1]?.toLowerCase(), args.slice(2)));
    }
    case 'zcode': {
      const { handleZCodeCommand } = await import('../services/integrations/ZCodeHooksInstaller.js');
      process.exit(await handleZCodeCommand(args[1]?.toLowerCase(), args.slice(2)));
    }
    case 'kiro': {
      const { handleKiroCommand } = await import('../services/integrations/KiroHooksInstaller.js');
      process.exit(await handleKiroCommand(args[1]?.toLowerCase(), args.slice(2)));
    }
    case 'mcode': {
      const { handleMCodeCommand } = await import('../services/integrations/MCodeHooksInstaller.js');
      process.exit(await handleMCodeCommand(args[1]?.toLowerCase(), args.slice(2)));
    }
    case 'muse-code': {
      const { handleMuseCodeCommand } = await import('../services/integrations/MuseCodeHooksInstaller.js');
      process.exit(await handleMuseCodeCommand(args[1]?.toLowerCase(), args.slice(2)));
    }
    case 'atomcode': {
      const { handleAtomCodeCommand } = await import('../services/integrations/AtomCodeHooksInstaller.js');
      process.exit(await handleAtomCodeCommand(args[1]?.toLowerCase(), args.slice(2)));
    }

    case 'grok': {
      const { handleGrokCommand } = await import('../services/integrations/GrokBuildInstaller.js');
      process.exit(await handleGrokCommand(args[1]?.toLowerCase(), args.slice(2)));
    }

    case 'worker': {
      const { runWorkerAliasCommand } = await import('./commands/server.js');
      runWorkerAliasCommand(args.slice(1));
      break;
    }

    case 'search': {
      const { runSearchCommand } = await import('./commands/runtime.js');
      await runSearchCommand(args.slice(1));
      break;
    }

    case 'mcp': {
      const { runMcpCommand } = await import('./commands/runtime.js');
      runMcpCommand();
      break;
    }

    case 'hook': {
      const { runHookCommand } = await import('./commands/runtime.js');
      runHookCommand(args.slice(1));
      break;
    }

    case 'adopt': {
      const { runAdoptCommand } = await import('./commands/runtime.js');
      runAdoptCommand(args.slice(1));
      break;
    }

    case 'project': {
      const { runProjectCommand } = await import('./commands/runtime.js');
      runProjectCommand(args.slice(1));
      break;
    }

    case 'cleanup': {
      if (args.includes('--chroma')) {
        const { runChromaCleanupCommand } = await import('./commands/chroma-cleanup.js');
        await runChromaCleanupCommand(args.slice(1));
        break;
      }
      const { runCleanupCommand } = await import('./commands/runtime.js');
      runCleanupCommand(args.slice(1));
      break;
    }

    case 'backup': {
      const { runBackupCommand } = await import('./commands/backup.js');
      await runBackupCommand(args.slice(1));
      break;
    }

    case 'restore': {
      const { runRestoreCommand } = await import('./commands/restore.js');
      await runRestoreCommand(args.slice(1));
      break;
    }

    case 'transcript': {
      const subCommand = args[1]?.toLowerCase();
      if (subCommand === 'watch') {
        const { runTranscriptWatchCommand } = await import('./commands/runtime.js');
        runTranscriptWatchCommand(args.slice(2));
      } else {
        console.error(styleText('red', `Unknown transcript subcommand: ${subCommand ?? '(none)'}`));
        console.error(`Usage: npx claude-mem transcript watch [--config <path>]`);
        process.exit(1);
      }
      break;
    }

    case 'memory': {
      const subCommand = args[1]?.toLowerCase();
      if (subCommand === 'ingest') {
        const { runMemoryIngestCommand } = await import('./commands/runtime.js');
        runMemoryIngestCommand(args.slice(2));
      } else {
        console.error(styleText('red', `Unknown memory subcommand: ${subCommand ?? '(none)'}`));
        console.error(`Usage: npx claude-mem memory ingest [--source <dir> | --all] [--dry-run] [--require-cwd]`);
        process.exit(1);
      }
      break;
    }

    case 'observer': {
      const subCommand = args[1]?.toLowerCase();
      if (subCommand === 'gaps' || subCommand === 'recover' || subCommand === 'dream' || subCommand === 'backfill-titans') {
        const { runObserverSubcommand } = await import('./commands/runtime.js');
        runObserverSubcommand(subCommand, args.slice(2));
      } else {
        console.error(styleText('red', `Unknown observer subcommand: ${subCommand ?? '(none)'}`));
        console.error(`Usage: npx claude-mem observer <gaps|recover|dream|backfill-titans> ...`);
        process.exit(1);
      }
      break;
    }

    default: {
      console.error(styleText('red', `Unknown command: ${command}`));
      console.error(`Run ${styleText('bold', 'npx claude-mem --help')} for usage information.`);
      process.exit(1);
    }
  }
}

main().catch((error) => {
  console.error(styleText('red', 'Fatal error:'), error.message || error);
  process.exit(1);
});
