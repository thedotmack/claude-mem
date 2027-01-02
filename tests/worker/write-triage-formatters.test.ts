import { describe, expect, it } from 'bun:test';
import { isProtectedMutatingShellCommand as protect } from '../../src/shared/write-triage-rules.js';

describe('code formatter rewrites', () => {
  it.each([
    'eslint --fix src/',
    'eslint . --fix',
    'prettier --write src/app.ts',
    'prettier -w src/app.ts',
    'prettier src/app.ts',
    'biome format --write src/',
    'biome check --apply src/',
    'ruff format src/',
    'ruff check --fix src/',
    'ruff check --fix-only src/',
    'black src/',
    'black .',
    'isort src/',
    'isort .',
    'gofmt -w main.go',
    'goimports -w main.go',
    'rustfmt src/main.rs',
    'rustfmt --edition 2021 src/main.rs',
    'clang-format -i src/main.cpp',
    'terraform fmt',
    'tofu fmt',
  ])('sees the rewrite in %s', command => {
    expect(protect('Bash', { command })).toBe(true);
  });

  it.each([
    'eslint src/',
    'eslint --fix-dry-run src/',
    'prettier --check src/app.ts',
    'prettier -c src/app.ts',
    'prettier --list-different src/',
    'prettier --version',
    'biome check src/',
    'biome format src/',
    'ruff check src/',
    'ruff format --check src/',
    'ruff format --diff src/',
    'ruff check --no-fix src/',
    'black --check src/',
    'black --diff src/',
    'isort --check-only src/',
    'isort --diff src/',
    'gofmt main.go',
    'gofmt -l .',
    'goimports main.go',
    'rustfmt --check src/main.rs',
    'clang-format src/main.cpp',
    'terraform fmt -check',
    'terraform plan',
  ])('does not flag the check in %s', command => {
    expect(protect('Bash', { command })).toBe(false);
  });
});
