import { describe, expect, it } from 'bun:test';
import { isProtectedMutatingShellCommand as protect } from '../../src/shared/write-triage-rules.js';

describe('dart and flutter pub writes', () => {
  it.each([
    'dart pub get',
    'dart pub add rxdart',
    'dart pub add dev:build_runner',
    'dart pub remove rxdart',
    'dart pub upgrade',
    'dart pub downgrade',
    'dart pub publish --force',
    'dart pub install',
    'flutter pub get',
    'flutter pub upgrade --major-versions',
    'flutter pub add intl',
    'flutter create my_app',
    'dart create my_cli',
    'sudo flutter pub get',
  ])('sees the write in %s', command => {
    expect(protect('Bash', { command })).toBe(true);
  });

  it.each([
    'dart pub outdated',
    'dart pub deps',
    'dart pub list package:configs',
    'dart pub cache list',
    'dart pub token list',
    'dart analyze',
    'dart test',
    'dart compile exe bin/main.dart',
    'dart fix --apply',
    'flutter analyze',
    'flutter test',
    'flutter build apk',
    'flutter run',
    'flutter devices',
  ])('does not flag the read in %s', command => {
    expect(protect('Bash', { command })).toBe(false);
  });
});
