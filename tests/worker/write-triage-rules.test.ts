import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  evaluateWriteTriageRule as evaluate,
  hasToolErrorOrFailure,
  isProtectedMutatingEvent,
  isProtectedMutatingShellCommand,
  isProtectedMutatingTool,
} from '../../src/shared/write-triage-rules.js';

const read = {
  toolName: 'Read', toolInput: { file_path: 'src/a.ts', offset: 1, limit: 100 },
  toolResponse: 'const a = 42;', promptNumber: 1, cwd: '/repo', agentId: 'agent',
  branch: 'main', commitSha: 'abc',
};
const git = { ...read, toolName: 'Bash', toolInput: { command: 'git status' }, toolResponse: '' };

describe('write triage protection', () => {
  it.each([
    'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'write_file', 'edit_file', 'apply_patch',
    'replace_file_content', 'multi_replace_file_content', 'write_to_file', 'create_file',
    'delete_file', 'Patch', 'FileEdit',
  ])('keeps %s and invalidates a preceding read even on failure', toolName => {
    expect(isProtectedMutatingTool(toolName.toUpperCase())).toBe(true);
    const first = evaluate(read);
    for (const toolResponse of ['', { is_error: true }]) {
      const edit = evaluate({ ...read, toolName, toolResponse }, first.readFingerprint);
      expect(edit.action).toBe('keep');
      expect(edit.readFingerprint).toBeNull();
      expect(evaluate(read, edit.readFingerprint).action).toBe('keep');
    }
  });

  it('detects failures before dropping discovery, clean git or repeated reads', () => {
    for (const failure of [
      { is_error: true }, { isError: true }, { is_interrupt: true }, { isInterrupt: true },
      { interrupted: true }, { exitCode: -1 }, { exit_code: 1 }, { status: 2 },
      { error: 'denied' }, { error: {} }, { stderr: 'ERROR' }, { stderr: 'Traceback' },
      { stderr: 'Exception' }, { stderr: 'failed' },
    ]) {
      const output = { stdout: '', ...failure };
      for (const toolResponse of [output, JSON.stringify(output), JSON.stringify(JSON.stringify(output))]) {
        expect(hasToolErrorOrFailure('Bash', toolResponse)).toBe(true);
        for (const toolName of ['Glob', 'Bash', 'Read']) {
          const event = { ...(toolName === 'Bash' ? git : read), toolName, toolResponse };
          expect(evaluate(event, evaluate(event).readFingerprint).action).toBe('keep');
        }
      }
    }
  });

  it.each(['Exit code 1', 'Command failed', 'Error:', 'TypeError:', 'SyntaxError:', 'FAIL test', 'Traceback'])(
    'detects raw %s', text => {
      for (const toolResponse of [text, JSON.stringify(text), { stdout: text }]) {
        expect(hasToolErrorOrFailure('LS', toolResponse)).toBe(true);
        expect(evaluate({ ...read, toolName: 'LS', toolResponse }).action).toBe('keep');
      }
    },
  );

  it('keeps failures inside tool result blocks and stderr', () => {
    for (const toolResponse of [{ content: [{ text: 'Error: missing file' }] }, { stderr: 'Exit code 2' }]) {
      expect(evaluate({ ...git, toolName: 'Glob', toolResponse }).action).toBe('keep');
    }
  });

  it('does not mistake success flags or plain paths for failures', () => {
    expect(isProtectedMutatingTool('Read')).toBe(false);
    expect(hasToolErrorOrFailure('Bash', {
      stdout: 'Exit code 0', stderr: '', exitCode: 0, error: '', is_error: false, interrupted: false,
    })).toBe(false);
    expect(hasToolErrorOrFailure('Glob', 'src/error.ts')).toBe(false);
  });
});

describe('low-value tool events', () => {
  it.each(['Glob', 'LS', 'list_dir', 'find_by_name'])('skips successful %s', toolName => {
    expect(evaluate({ ...read, toolName }).action).toBe('skip');
  });

  it.each(['Bash', 'run_command', 'exec_command', 'PowerShell'])('skips only clean Git checks in %s', toolName => {
    for (const command of [
      'git status', 'git status -s', 'git status --short', 'git status --porcelain',
      'git diff', 'git diff --stat', 'git diff --cached',
    ]) {
      const toolInput = JSON.stringify(toolName === 'exec_command' ? { cmd: command } : { command });
      for (const toolResponse of ['', '  \n', JSON.stringify({ stdout: '', exitCode: 0 })]) {
        expect(evaluate({ ...git, toolName, toolInput, toolResponse }).action).toBe('skip');
      }
    }
  });

  it('keeps ambiguous commands, changed files and missing output', () => {
    for (const command of ['git status; touch a', 'git diff && git add .', 'git status\ngit commit', 'git diff a', 'git add .']) {
      expect(evaluate({ ...git, toolInput: { command } }).action).toBe('keep');
    }
    for (const toolResponse of [' M a.ts', 'Branches have diverged\nnothing to commit, working tree clean', { stdout: '?? x' }, { stdout: '', stderr: 'warning' }, {}, undefined]) {
      expect(evaluate({ ...git, toolResponse }).action).toBe('keep');
    }
    expect(evaluate({ ...git, toolName: 'other' }).action).toBe('keep');
    expect(evaluate({ ...git, toolResponse: 'On branch main\nnothing to commit, working tree clean\n' }).action).toBe('skip');
  });
});

describe('deployment commands', () => {
  it.each([
    'kubectl apply -f app.yaml', 'kubectl -n web delete pod a', 'kubectl --context prod rollout restart deploy/web', 'kubectl scale deploy/web --replicas=3',
    'helm upgrade --install web ./chart', 'helm --kube-context prod rollback web 2', 'terraform apply -auto-approve', 'terraform -chdir=infra destroy',
    'tofu apply', 'terraform state rm aws_s3_bucket.a', 'docker-compose up -d', 'docker-compose -f prod.yml down',
  ])('protects %s', command => {
    expect(isProtectedMutatingShellCommand('Bash', { command })).toBe(true);
  });

  it.each([
    'kubectl get pods -n set', 'kubectl rollout status deploy/web', 'kubectl apply -f app.yaml --dry-run=client', 'kubectl logs run',
    'helm list', 'helm template web ./chart', 'terraform plan', 'terraform state list', 'docker-compose ps', 'docker-compose logs build',
  ])('leaves %s eligible for triage', command => {
    expect(isProtectedMutatingShellCommand('Bash', { command })).toBe(false);
  });
});

describe('consecutive read fingerprint', () => {
  it.each(['Read', 'read_file', 'view_file'])('keeps the first %s and skips identical successors', toolName => {
    const event = { ...read, toolName };
    const first = evaluate(event);
    expect(first.action).toBe('keep');
    expect(first.readFingerprint?.outputHash).toBe(createHash('sha256').update(read.toolResponse).digest('hex'));
    const second = evaluate({ ...event, toolInput: JSON.stringify(event.toolInput) }, first.readFingerprint);
    expect(second.action).toBe('skip');
    expect(evaluate(event, second.readFingerprint).action).toBe('skip');
  });

  it('requires a match on every context, range, path and output field', () => {
    const first = evaluate(read);
    for (const change of [
      { promptNumber: 2 }, { cwd: '/other' }, { agentId: 'other' }, { branch: 'other' },
      { commitSha: 'def' }, { toolResponse: read.toolResponse + ' ' },
      ...[{ offset: 2 }, { limit: 99 }, { file_path: 'other.ts' }].map(fields => ({
        toolInput: { ...read.toolInput, ...fields },
      })),
    ]) {
      expect(evaluate({ ...read, ...change }, first.readFingerprint).action).toBe('keep');
    }
  });

  it('normalizes serialized objects and stops matching after an intervening event', () => {
    const first = evaluate({ ...read, toolResponse: { file: { text: 'x', lines: 1 } } });
    const next = { ...read, toolResponse: JSON.stringify({ file: { lines: 1, text: 'x' } }) };
    expect(evaluate(next, first.readFingerprint).action).toBe('skip');
    for (const event of [git, { ...read, toolName: 'Grep' }, { ...read, toolInput: {} }]) {
      expect(evaluate(next, evaluate(event, first.readFingerprint).readFingerprint).action).toBe('keep');
    }
  });

  it('protects Gemini replace, MCP write tools, and Codex/string failure formats', () => {
    for (const toolName of ['replace', 'apply_diff', 'mcp__filesystem__write_file', 'mcp__fs__edit_file']) {
      expect(evaluate({ ...read, toolName }).action).toBe('keep');
    }
    for (const toolResponse of [
      'Process exited with code 1',
      { metadata: { exit_code: 1 } },
      { success: false, stdout: '' },
      { exit_code: '1' },
      { status: 'error' },
    ]) {
      expect(evaluate({ ...git, toolResponse }).action).toBe('keep');
    }
  });
});

describe('mutating shell events', () => {
  it.each([
    'Bash', 'shell', 'sh', 'zsh', 'exec_command', 'run_command', 'run_shell_command',
    'Terminal', 'mcp__host__exec_command', 'host.run_command', 'mcp__server.Bash',
  ])('recognizes %s across ingestion formats', toolName => {
    const command = 'git add .';
    for (const input of [command, { command }, { cmd: command }, { CommandLine: command }, { script: command }]) {
      for (const toolInput of [input, JSON.stringify(input), JSON.stringify(JSON.stringify(input))]) {
        expect(isProtectedMutatingShellCommand(toolName, toolInput)).toBe(true);
        expect(isProtectedMutatingEvent(toolName, toolInput)).toBe(true);
        expect(evaluate({ ...git, toolName, toolInput }, evaluate(read).readFingerprint))
          .toEqual({ action: 'keep', readFingerprint: null });
      }
    }
  });

  it('skips only clean Git checks in a namespaced shell script', () => {
    const event = { ...git, toolName: 'mcp__host__shell', toolInput: { script: 'git diff' } };
    expect(evaluate(event).reason).toBe('clean_git');
    expect(evaluate({ ...event, toolInput: { script: 'git diff > result' } }).action).toBe('keep');
  });

  it('does not infer shell operations from unrelated tools or missing commands', () => {
    for (const toolName of ['Read', 'Grep', 'nonshell', 'bash_history', 'mcp__bash__read']) {
      expect(isProtectedMutatingEvent(toolName, { command: 'git commit' })).toBe(false);
    }
    for (const input of [null, undefined, {}, [], { command: 1 }, { description: 'rm file' }]) {
      expect(isProtectedMutatingShellCommand('Bash', input)).toBe(false);
    }
    expect(isProtectedMutatingEvent('Write', null)).toBe(true);
  });

  it.each([
    'git status && git add .', 'git diff||touch a', 'pwd;mkdir dir', 'echo abc|tee -a log',
    'sh -c "git add ."', 'bash -lc "git status && rm f"', '2>/dev/null git add file',
    'ls && (git add .)', 'git status && GIT_DIR="repo" git add .', 'GIT_DIR="a repo" git add .',
    'python -m pip install pkg', 'python3 -m pip uninstall pkg', 'find . -delete',
    'ls\ngit push', 'git commit -m "x" && git status', 'echo hi>file', 'cat f >> log',
    'echo hi >|file', 'echo hi &> log', 'echo ok 2>/dev/null > result', 'ls 2>&1 | tee out',
    'git -C "a repo" -c color.ui=false --no-pager add .', 'git stash', 'git stash pop',
    'git tag v1', 'git tag -d old', 'git branch feature', 'git branch -D old', 'git branch -m new',
    'git branch -c copy', 'git config --global user.name test',
    'git branch -v feature', 'git branch --set-upstream-to=origin/main', 'git branch --unset-upstream',
    'git worktree add ../other', 'git worktree remove ../old', 'git remote add origin repo', 'git remote set-url origin repo',
    ...'commit merge rebase cherry-pick reset checkout switch restore revert push pull fetch rm mv apply am init clone clean submodule'.split(' ').map(op => 'git ' + op),
    ...'rm mv cp mkdir rmdir touch chmod chown ln install truncate dd patch apply_patch'.split(' ').map(op => op + ' file'),
    'sed -i.bak s/a/b/ f', 'sed --in-place f', 'sed -ni p f', 'sed -Ei s/a/b/ f', 'perl -pi -e s/a/b/ f',
    'awk -i inplace script file', 'gawk -i inplace script file',
    'npm i', 'pnpm add pkg', 'yarn remove pkg', 'bun rm pkg', 'pip uninstall pkg', 'pip3 install pkg',
    'uv pip install pkg', 'cargo update', 'go install pkg', 'brew upgrade', 'apt update', 'apt-get install pkg',
    'gem publish', 'composer init', 'npm ci', 'npm link', 'npm unlink', 'bun migrate', 'uv sync',
    ...'build run rm stop start compose push pull'.split(' ').map(op => 'docker ' + op),
    'gh pr create', 'gh issue edit', 'gh pr merge', 'gh issue close', 'gh issue reopen', 'gh issue comment',
    'gh release delete', 'gh repo create', 'gh pr ready',
    ...'INSERT update DELETE ALTER CREATE DROP'.split(' ').map(op => 'sqlite3 db "' + op + ' ...;"'),
    'prisma migrate dev', 'npx drizzle-kit push',
    'for f in *.ts; do sed -i s/a/b/ "$f"; done',
    'if git diff --quiet; then git commit -m x; fi',
    '{ rm a; }', '! rm a',
    'grep -rl x | xargs sed -i s/a/b/',
    'grep -rl0 x | xargs -0 -P 4 rm',
    'find . -name "*.tmp" -exec rm {} +',
    'time rm f', 'nohup rm f', 'timeout 5 rm f',
    'sudo -u root rm f', 'env -i FOO=1 rm f',
    'Remove-Item tmp.txt', 'Set-Content out.txt "hi"', 'Out-File log.txt',
    'tar -xf archive.tar', 'unzip bundle.zip', 'rsync -a src/ dst/',
    'curl -o out.txt https://example.com', 'curl -X POST https://example.com', 'wget https://example.com/a',
    'yarn', 'composer require pkg/a', 'go get example.com/pkg', 'go mod tidy', 'poetry add pkg',
    'git update-ref HEAD abc', 'git gc', 'git notes add -m hi',
    'gh pr checkout 123', 'gh pr review 123 --approve', 'gh api -X POST repos/a/b',
  ])('protects %s', command => {
    expect(isProtectedMutatingShellCommand('Bash', { command })).toBe(true);
  });

  it.each([
    'curl -XPOST https://example.com', 'curl -sXDELETE https://example.com/items/1', 'curl --request=PUT https://example.com',
    `curl --json '{"a":1}' https://example.com`, 'curl -sSLo tool.tgz https://example.com/a', 'curl -fsSLO https://example.com/a',
    'curl -d@body.json https://example.com', 'curl -H "Accept: */*" -sX PATCH https://example.com',
  ])('protects %s, with its options joined', command => {
    expect(isProtectedMutatingShellCommand('Bash', { command })).toBe(true);
  });

  it.each([
    'curl -sXGET https://example.com', 'curl -sSL https://example.com', 'curl -Hdo:Xo https://example.com', 'curl -u dO:x https://example.com',
    'curl -so /dev/null -w "%{http_code}" https://example.com',
  ])('leaves %s eligible for triage', command => {
    expect(isProtectedMutatingShellCommand('Bash', { command })).toBe(false);
  });

  it('protects argv array commands (e.g. Codex shell tool)', () => {
    expect(isProtectedMutatingShellCommand('execute_pwsh', { command: 'Remove-Item old.txt' })).toBe(true);
    expect(isProtectedMutatingShellCommand('shell', { command: ['bash', '-lc', 'git add .'] })).toBe(true);
    expect(isProtectedMutatingShellCommand('shell', { command: ['rm', '-f', 'tmp.txt'] })).toBe(true);
    expect(isProtectedMutatingShellCommand('shell', { command: ['git', 'status'] })).toBe(false);
  });

  it.each([
    'git status', 'git diff', 'git log', 'git -C repo status', 'git stash list', 'git stash show -p',
    'git tag 2>/dev/null', 'git branch 2>&1', 'git branch --contains HEAD', 'bash -lc "git status"',
    'git branch -v', 'git branch -l feature', 'git worktree list', 'git remote -v', 'git remote show origin',
    'python -m pip list', 'find . -name "*.ts"', 'GIT_DIR="a repo" git status',
    'git tag', 'git tag -l', 'git tag --list v*', 'git branch', 'git branch -a', 'git branch --show-current',
    'git config --get user.name', 'git config --global --list', 'git config -l',
    'ls', 'cat file', 'rg git', 'grep add', 'find .', 'head file', 'tail file', 'wc file', 'pwd',
    'echo ok 2>/dev/null', 'ls 2>&1', 'ls >/dev/null 2>&1', 'git status && git diff | head',
    'echo "git commit; rm f > out"', 'sed -n 1p file', 'awk -i lib script', 'npm test', 'docker ps',
    'gh pr list', 'sqlite3 db "SELECT * FROM items;"',
  ])('leaves %s eligible for triage', command => {
    expect(isProtectedMutatingEvent('Bash', command)).toBe(false);
  });
});

describe('GitHub CLI writes', () => {
  it.each([
    'gh pr -R acme/web merge 3', 'gh -R acme/web pr merge 3', 'gh --repo=acme/web issue close 4', 'gh -Racme/web pr merge 3',
    'gh api -XDELETE repos/a/b/labels/x', 'gh api --method=PATCH repos/a/b', 'gh release upload v1 app.zip',
    'gh workflow run deploy.yml', 'gh run rerun 12', 'gh secret set TOKEN', 'gh repo clone a/b', 'gh label create bug',
  ])('protects %s', command => {
    expect(isProtectedMutatingShellCommand('Bash', { command })).toBe(true);
  });

  it.each([
    'gh pr -R acme/web list', 'gh -R acme/web pr view 3', 'gh api -XGET repos/a/b', 'gh api --method=GET repos/a/b',
    'gh run list', 'gh run view 12 --log', 'gh workflow view deploy.yml', 'gh secret list',
  ])('leaves %s eligible for triage', command => {
    expect(isProtectedMutatingShellCommand('Bash', { command })).toBe(false);
  });
});

describe('Linux package manager writes', () => {
  it.each([
    'dnf install curl', 'dnf remove curl', 'dnf reinstall curl', 'dnf downgrade curl',
    'yum erase curl', 'yum update', 'zypper in curl', 'zypper rm curl', 'zypper dup',
    'apk add curl', 'apk del curl', 'apk fix',
    'pacman -S curl', 'pacman -Syu', 'pacman -R curl', 'pacman -Rs curl', 'pacman -D --asdeps curl',
    'emerge curl', 'emerge --depclean', 'emerge --unmerge curl',
    'apt-get purge pkg', 'apt autoremove', 'apt-get dist-upgrade', 'apt-get clean',
    'cargo clean', 'cargo fix', 'npm cache clean', 'yarn patch left-pad',
  ])('protects %s', command => {
    expect(isProtectedMutatingShellCommand('Bash', { command })).toBe(true);
  });

  it.each([
    'dnf list installed', 'dnf info curl', 'dnf check-update', 'yum list updates',
    'zypper search curl', 'zypper info curl', 'apk search curl', 'apk info curl',
    'pacman -Q', 'pacman -Qi curl', 'pacman -Ss firefox', 'pacman -Sl', 'pacman -Sw curl',
    'emerge --info', 'emerge --search curl', 'apt list --installed', 'apt-get check',
  ])('leaves %s eligible for triage', command => {
    expect(isProtectedMutatingShellCommand('Bash', { command })).toBe(false);
  });
});
