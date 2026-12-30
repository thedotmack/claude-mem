
import { afterAll, beforeAll, describe, it, expect } from 'bun:test';
import { isEncodedPathExcluded, isProjectExcluded, matchesAnyGlob } from '../../src/utils/project-filter.js';
import { homedir, tmpdir } from 'os';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'fs';
import { join } from 'path';
import { cwdToDashed } from '../../src/services/context/ObservationCompiler.js';

describe('Project Filter', () => {
  describe('isProjectExcluded', () => {
    describe('with empty patterns', () => {
      it('returns false for empty pattern string', () => {
        expect(isProjectExcluded('/Users/test/project', '')).toBe(false);
        expect(isProjectExcluded('/Users/test/project', '   ')).toBe(false);
      });
    });

    describe('saved in settings.json as a JSON list', () => {
      it('excludes what the comma-separated text excludes', () => {
        for (const patterns of [['/tmp/secret', ' client-* '], ['/tmp/secret, client-*'], '/tmp/secret, client-*']) {
          expect(isProjectExcluded('/tmp/secret', patterns)).toBe(true);
          expect(isProjectExcluded('/work/client-a', patterns)).toBe(true);
          expect(isProjectExcluded('/work/app', patterns)).toBe(false);
        }
      });

      it('excludes a folder whose name was written as a number', () => {
        expect(isProjectExcluded('/work/2024', [2024])).toBe(true);
        expect(isProjectExcluded('/work/app', [2024])).toBe(false);
      });

      it('excludes nothing for a list without patterns or a missing setting', () => {
        for (const patterns of [[], [''], [null], null, undefined]) {
          expect(isProjectExcluded('/work/app', patterns)).toBe(false);
        }
      });
    });

    describe('with Windows path casing', () => {
      it('excludes the same folder when the host reports another casing', () => {
        expect(isProjectExcluded('c:\\work\\secret', 'C:\\work\\secret')).toBe(true);
        expect(isProjectExcluded('C:/Work/Secret', 'c:/work/secret')).toBe(true);
        expect(isProjectExcluded('c:\\work\\secret\\api', 'C:\\work\\secret\\**')).toBe(true);
        expect(isProjectExcluded('c:\\work\\secret', 'C:\\work\\secret\\**')).toBe(true);
        expect(isProjectExcluded('C:\\work\\Secret', 'secret')).toBe(true);
        expect(matchesAnyGlob('c:\\work\\secret', ['C:\\work\\*'])).toBe(true);
        expect(isProjectExcluded('c:\\work\\secrets', 'C:\\work\\secret')).toBe(false);
      });

      it('keeps POSIX paths and project names case-sensitive', () => {
        expect(isProjectExcluded('/work/Secret', '/work/secret')).toBe(false);
        expect(isProjectExcluded('/work/Secret', 'secret')).toBe(false);
        expect(isProjectExcluded('Secret', 'secret')).toBe(false);
      });
    });

    describe('with exact path matching', () => {
      it('matches exact paths', () => {
        expect(isProjectExcluded('/tmp/secret', '/tmp/secret')).toBe(true);
        expect(isProjectExcluded('/tmp/public', '/tmp/secret')).toBe(false);
      });

      it('ignores a trailing slash on the pattern', () => {
        expect(isProjectExcluded('/tmp/secret', '/tmp/secret/')).toBe(true);
        expect(isProjectExcluded(`${homedir()}/work/client`, '~/work/client/')).toBe(true);
        expect(isProjectExcluded('/tmp/public', '/tmp/secret/')).toBe(false);
      });
    });

    describe('with trailing slashes on paths', () => {
      it('matches non-existent, relative, and Unicode paths with trailing slashes', () => {
        expect(isProjectExcluded('/old/secret/', '/old/secret')).toBe(true);
        expect(isProjectExcluded('/old/secret/', '/old/secret/')).toBe(true);
        expect(isProjectExcluded('/old/secret///', '/old/secret')).toBe(true);
        expect(isProjectExcluded('/old/secret/', '/old/*')).toBe(true);
        expect(isProjectExcluded('foo/bar/', 'foo/bar')).toBe(true);
        expect(isProjectExcluded('/workspace/中文目录/', '/workspace/中文目录')).toBe(true);
        expect(isProjectExcluded('/workspace/client-🧪/', '/workspace/client-?')).toBe(true);
        expect(matchesAnyGlob('/old/secret/', ['/old/secret'])).toBe(true);
        expect(matchesAnyGlob('/old/secret/', ['/old/*'])).toBe(true);

        expect(isProjectExcluded('/old/secret-copy/', '/old/secret')).toBe(false);
        expect(isProjectExcluded('/old/a/b/', '/old/*')).toBe(false);
        expect(isProjectExcluded('/old/', '/old/*')).toBe(false);
      });

      it('excludes an existing symlinked project directory passed with a trailing slash', () => {
        const tempRoot = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-symlink-slash-')));
        try {
          const workDir = join(tempRoot, 'work');
          const externalTarget = join(tempRoot, 'external', 'client');
          const linkedProject = join(workDir, 'client');
          mkdirSync(workDir, { recursive: true });
          mkdirSync(externalTarget, { recursive: true });
          symlinkSync(externalTarget, linkedProject, 'junction');

          expect(isProjectExcluded(`${linkedProject}/`, `${workDir}/*`)).toBe(true);
          expect(matchesAnyGlob(`${linkedProject}/`, [`${workDir}/*`])).toBe(true);
          expect(isProjectExcluded(`${linkedProject}/nested/`, `${workDir}/*`)).toBe(false);
        } finally {
          rmSync(tempRoot, { recursive: true, force: true });
        }
      });

      it('preserves POSIX roots, Windows drive roots, and UNC share paths', () => {
        expect(isProjectExcluded('/', '/')).toBe(true);
        expect(isProjectExcluded('///', '/')).toBe(true);
        expect(isProjectExcluded('/', '///')).toBe(true);
        expect(isProjectExcluded('', '/')).toBe(false);
        expect(isProjectExcluded('/', '/*')).toBe(true);
        expect(isProjectExcluded('/', '/**')).toBe(true);
        expect(isProjectExcluded('/tmp/', '/')).toBe(false);

        expect(isProjectExcluded('C:\\', 'C:\\')).toBe(true);
        expect(isProjectExcluded('C:\\', 'C:/')).toBe(true);
        expect(isProjectExcluded('C://', 'C:\\')).toBe(true);
        expect(isProjectExcluded('C:', 'C:\\')).toBe(false);
        expect(isProjectExcluded('/work/C:', 'C:\\')).toBe(false);
        expect(isProjectExcluded('C:\\', 'C:/*')).toBe(true);
        expect(isProjectExcluded('C:\\', 'C:\\**')).toBe(true);
        expect(isProjectExcluded('C:\\work\\secret\\', 'C:\\work\\secret')).toBe(true);
        expect(isProjectExcluded('c:\\work\\secret\\', 'C:\\work\\*')).toBe(true);
        expect(isProjectExcluded('C:\\work', 'C:\\')).toBe(false);

        expect(isProjectExcluded('\\\\server\\share\\secret\\', '\\\\server\\share\\secret')).toBe(true);
        expect(isProjectExcluded('\\\\server\\share\\secret\\', '\\\\server\\share\\*')).toBe(true);
        expect(isProjectExcluded('\\\\server\\share\\', '\\\\server\\share')).toBe(true);
        expect(isProjectExcluded('\\\\server\\share\\', '\\\\server\\share\\**')).toBe(true);
        expect(isProjectExcluded('\\\\server\\share\\secret', '\\\\server\\share\\')).toBe(false);
      });
    });

    describe('with * wildcard (single directory level)', () => {
      it('matches any directory name', () => {
        expect(isProjectExcluded('/tmp/secret', '/tmp/*')).toBe(true);
        expect(isProjectExcluded('/tmp/anything', '/tmp/*')).toBe(true);
      });

      it('does not match across directory boundaries', () => {
        expect(isProjectExcluded('/tmp/a/b', '/tmp/*')).toBe(false);
      });
    });

    describe('with ** wildcard (any path depth)', () => {
      it('matches any path depth', () => {
        expect(isProjectExcluded('/Users/test/kunden/client1/project', '/Users/*/kunden/**')).toBe(true);
        expect(isProjectExcluded('/Users/test/kunden/deep/nested/project', '/Users/*/kunden/**')).toBe(true);
      });

      for (const [name, separator] of [
        ['LF', '\n'],
        ['CR', '\r'],
        ['line separator', '\u2028'],
        ['paragraph separator', '\u2029'],
      ]) {
        it(`matches ${name} inside path components for exclusions and deny-lists`, () => {
          const folder = `/workspace/team${separator}one/private`;
          for (const pattern of ['/workspace/**', '/workspace/**/private', '**/private']) {
            expect(isProjectExcluded(folder, pattern)).toBe(true);
            expect(matchesAnyGlob(folder, [pattern])).toBe(true);
          }
          expect(isProjectExcluded(`${folder}/cache`, '/workspace/**/private/**')).toBe(true);
          expect(matchesAnyGlob(`${folder}/cache`, ['/workspace/**/private/**'])).toBe(true);
          expect(isProjectExcluded(`${folder}-copy`, '/workspace/**/private')).toBe(false);
          expect(matchesAnyGlob(`${folder}-copy`, ['/workspace/**/private'])).toBe(false);
          expect(isProjectExcluded(folder, '/workspace/*')).toBe(false);
          expect(matchesAnyGlob(folder, ['/workspace/*'])).toBe(false);
        });
      }
    });

    describe('with **/ matching zero or more directories', () => {
      it('excludes direct children as well as nested matches', () => {
        for (const project of ['/workspace/private', '/workspace/team/private', '/workspace/a/b/private']) {
          expect(isProjectExcluded(project, '/workspace/**/private')).toBe(true);
        }
        expect(isProjectExcluded('/workspace/private-copy', '/workspace/**/private')).toBe(false);
        expect(isProjectExcluded('/workspace/not-private', '/workspace/**/private')).toBe(false);
      });

      it('supports leading and consecutive globstar directory segments', () => {
        expect(isProjectExcluded('private', '**/private')).toBe(true);
        expect(isProjectExcluded('/workspace/private', '/workspace/**/**/private')).toBe(true);
        expect(isProjectExcluded('/workspace/a/b/private', '/workspace/**/**/private')).toBe(true);
      });

      it('normalizes home and Windows paths before matching directory segments', () => {
        expect(isProjectExcluded(`${homedir()}/private`, '~/**/private')).toBe(true);
        expect(isProjectExcluded('C:\\work\\private', 'C:\\work\\**\\private')).toBe(true);
        expect(isProjectExcluded('/workspace/private', '/workspace/*/private')).toBe(false);
      });

      it('uses the same zero-directory match for the shared deny-list matcher', () => {
        expect(matchesAnyGlob('/workspace/private', ['/workspace/**/private/**'])).toBe(true);
        expect(matchesAnyGlob('/workspace/private/cache', ['/workspace/**/private/**'])).toBe(true);
        expect(matchesAnyGlob('/workspace/private-copy', ['/workspace/**/private/**'])).toBe(false);
      });
    });

    describe('with a trailing /** (the directory itself)', () => {
      it('excludes the directory itself as well as everything under it', () => {
        expect(isProjectExcluded('/Users/test/kunden', '/Users/*/kunden/**')).toBe(true);
        expect(isProjectExcluded('/Users/test/kunden/', '/Users/*/kunden/**')).toBe(true);
        expect(isProjectExcluded('/Users/test/kunden/client1', '/Users/*/kunden/**')).toBe(true);
        expect(isProjectExcluded(`${homedir()}/customers`, '~/customers/**')).toBe(true);
        expect(isProjectExcluded('C:\\Users\\test\\kunden', 'C:\\Users\\test\\kunden\\**')).toBe(true);
      });

      it('does not exclude siblings that merely share the prefix', () => {
        expect(isProjectExcluded('/Users/test/kunden-archive', '/Users/*/kunden/**')).toBe(false);
        expect(isProjectExcluded('/Users/test', '/Users/*/kunden/**')).toBe(false);
      });

      it('leaves single-star patterns unchanged', () => {
        expect(isProjectExcluded('/tmp', '/tmp/*')).toBe(false);
      });
    });

    describe('with ? wildcard (single character)', () => {
      it('matches single character', () => {
        expect(isProjectExcluded('/tmp/a', '/tmp/?')).toBe(true);
        expect(isProjectExcluded('/tmp/ab', '/tmp/?')).toBe(false);
      });

      it('matches a supplementary Unicode character as one path character', () => {
        for (const character of ['🧪', '𠀀']) {
          const folder = `/workspace/client-${character}`;
          for (const pattern of ['/workspace/client-?', 'client-?']) {
            expect(isProjectExcluded(folder, pattern)).toBe(true);
            expect(matchesAnyGlob(folder, [pattern])).toBe(true);
          }
          expect(isProjectExcluded(`${folder}${character}`, '/workspace/client-?')).toBe(false);
          expect(matchesAnyGlob(`${folder}/nested`, ['/workspace/client-?'])).toBe(false);
          expect(isProjectExcluded(`${folder}/nested`, '/workspace/client-?/**')).toBe(true);
        }
      });
    });

    describe('with ~ home directory expansion', () => {
      it('expands ~ to home directory', () => {
        const home = homedir();
        expect(isProjectExcluded(`${home}/secret`, '~/secret')).toBe(true);
        expect(isProjectExcluded(`${home}/projects/secret`, '~/projects/*')).toBe(true);
      });

      it('expands a Windows-form ~\\ pattern', () => {
        const home = homedir();
        // `expandHome` recognises `~` and `~/`, not `~\` on POSIX. Expanding before
        // normalising separators left a Windows-written exclusion as a literal `~/...`,
        // which matches no absolute path — so the entry silently stopped excluding.
        expect(isProjectExcluded(`${home}/projects/secret`, '~\\projects\\secret')).toBe(true);
        expect(isProjectExcluded(`${home}/projects/secret`, '~\\projects\\*')).toBe(true);
        expect(isProjectExcluded(home, '~\\')).toBe(true);
      });

      it('does not glue the home directory onto a ~name pattern', () => {
        const home = homedir();
        // `~backup/*` used to expand by concatenation to `<home>backup/*`, a path with no
        // separator between the home directory and the pattern. That excluded a sibling of
        // the home directory nobody named, and left a real `~backup` directory unexcluded.
        expect(isProjectExcluded(`${home}backup/thing`, '~backup/*')).toBe(false);
        expect(isProjectExcluded('/opt/~backup/thing', '~backup/*')).toBe(false);
      });
    });

    describe('with multiple patterns', () => {
      it('returns true if any pattern matches', () => {
        const patterns = '/tmp/*,~/kunden/*,/var/secret';
        expect(isProjectExcluded('/tmp/test', patterns)).toBe(true);
        expect(isProjectExcluded(`${homedir()}/kunden/client`, patterns)).toBe(true);
        expect(isProjectExcluded('/var/secret', patterns)).toBe(true);
        expect(isProjectExcluded('/home/user/public', patterns)).toBe(false);
      });
    });

    describe('with Windows-style paths', () => {
      it('normalizes backslashes to forward slashes', () => {
        expect(isProjectExcluded('C:\\Users\\test\\secret', 'C:/Users/*/secret')).toBe(true);
      });
    });

    describe('real-world patterns', () => {
      it('excludes customer projects', () => {
        const patterns = '~/kunden/*,~/customers/**';
        const home = homedir();

        expect(isProjectExcluded(`${home}/kunden/acme-corp`, patterns)).toBe(true);
        expect(isProjectExcluded(`${home}/customers/bigco/project1`, patterns)).toBe(true);
        expect(isProjectExcluded(`${home}/projects/opensource`, patterns)).toBe(false);
      });

      it('excludes temporary directories', () => {
        const patterns = '/tmp/*,/var/tmp/*';

        expect(isProjectExcluded('/tmp/scratch', patterns)).toBe(true);
        expect(isProjectExcluded('/var/tmp/test', patterns)).toBe(true);
        expect(isProjectExcluded('/home/user/tmp', patterns)).toBe(false);
      });
    });

    describe('with symlinked paths (macOS /tmp -> /private/tmp)', () => {
      let root: string;
      let alias: string;
      let realDir: string;

      beforeAll(() => {
        root = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-project-filter-')));
        realDir = join(root, 'private-tmp');
        mkdirSync(join(realDir, 'scratch', 'nested'), { recursive: true });
        mkdirSync(join(root, 'sibling', 'deep'), { recursive: true });
        alias = join(root, 'tmp');
        // A junction on Windows, which needs no extra rights there; a plain symlink elsewhere.
        symlinkSync(realDir, alias, 'junction');
      });

      afterAll(() => {
        rmSync(root, { recursive: true, force: true });
      });

      it('excludes the resolved hook path when the pattern spells the symlink', () => {
        // macOS hooks receive the realpath: /private/tmp/scratch for a session
        // started in /tmp/scratch. `/tmp/*` must still exclude it.
        expect(isProjectExcluded(join(realDir, 'scratch'), `${alias}/*`)).toBe(true);
        expect(isProjectExcluded(join(realDir, 'scratch', 'nested'), `${alias}/**`)).toBe(true);
        expect(matchesAnyGlob(join(realDir, 'scratch'), [`${alias}/*`])).toBe(true);
      });

      it('excludes the symlink path when the pattern spells the resolved path', () => {
        expect(isProjectExcluded(join(alias, 'scratch'), `${realDir}/*`)).toBe(true);
        expect(isProjectExcluded(alias, realDir)).toBe(true);
        expect(matchesAnyGlob(join(alias, 'scratch'), [`${realDir}/*`])).toBe(true);
      });

      it('excludes the folder itself when the pattern is the symlink without a wildcard', () => {
        expect(isProjectExcluded(realDir, alias)).toBe(true);
        expect(isProjectExcluded(alias, alias)).toBe(true);
      });

      it('keeps wildcard directory boundaries when matching through the symlink', () => {
        expect(isProjectExcluded(join(realDir, 'scratch', 'nested'), `${alias}/*`)).toBe(false);
        expect(isProjectExcluded(realDir, `${alias}/*`)).toBe(false);
      });

      it('does not exclude a sibling of the symlink target', () => {
        expect(isProjectExcluded(join(root, 'sibling'), `${alias}/*`)).toBe(false);
        expect(isProjectExcluded(join(root, 'sibling', 'deep'), `${alias}/**`)).toBe(false);
        expect(matchesAnyGlob(join(root, 'sibling', 'deep'), [`${alias}/**`])).toBe(false);
      });

      it('excludes a child of the symlink target that does not exist yet', () => {
        expect(isProjectExcluded(join(realDir, 'gone'), `${alias}/*`)).toBe(true);
      });

      it('excludes nothing when neither the pattern nor the path exists', () => {
        expect(isProjectExcluded(join(root, 'gone'), `${root}/nowhere/*`)).toBe(false);
        expect(isProjectExcluded(join(root, 'gone'), `${root}/nowhere`)).toBe(false);
      });

      // Windows does not allow `?` or `*` in a folder name.
      it.skipIf(process.platform === 'win32')('never reads a wildcard character in the symlink target as a wildcard', () => {
        for (const [targetName, unrelatedName] of [['client?', 'clientA'], ['team*', 'teamwork']] as const) {
          const target = join(root, targetName);
          const unrelated = join(root, unrelatedName);
          const link = join(root, `link-to-${unrelatedName}`);
          mkdirSync(target);
          mkdirSync(join(unrelated, 'project'), { recursive: true });
          symlinkSync(target, link);

          expect(isProjectExcluded(join(unrelated, 'project'), `${link}/*`)).toBe(false);
          expect(isProjectExcluded(join(unrelated, 'project'), `${link}/**`)).toBe(false);
          expect(isProjectExcluded(unrelated, link)).toBe(false);
        }
      });
    });
  });

  describe('isEncodedPathExcluded', () => {
    const home = homedir();

    it.each([
      ['/srv/clients/secret', '/srv/clients/secret'],
      ['/srv/clients/secret', '/srv/clients/secret/'],
      ['/srv/clients/secret', '/srv/clients/*'],
      ['/srv/clients/a/deep', '/srv/clients/**'],
      ['/srv/clients', '/srv/clients/**'],
      ['/srv/clients/secret', '/srv/**/secret'],
      ['/srv/secret', '/srv/**/secret'],
      ['/srv/clients/app1', '/srv/clients/app?'],
      ['/srv/clients/my_app.v2', 'my_app.v2'],
      [`${home}/work/x`, '~/work/*'],
      [`${home}/work/x`, '~\\work\\*'],
      ['C:\\Clients\\Secret', 'c:/clients/**'],
      ['/srv/clients/secret', 'other, /srv/clients/*'],
    ])('%s is excluded by %s, by path and by folder name', (path, pattern) => {
      expect(isProjectExcluded(path, pattern)).toBe(true);
      expect(isEncodedPathExcluded(cwdToDashed(path), pattern)).toBe(true);
    });

    it.each([
      ['/srv/open/app', '/srv/clients/**'],
      ['/srv/clientside', '/srv/clients/**'],
      ['/srv/clientside', '/srv/client/**'],
      ['/srv/clients/secret', '/srv/clients'],
      ['/srv/clients/secret', 'clients'],
      ['/srv/Clients', '/srv/clients'],
      ['/srv/open/app', ''],
      ['/srv/open/app', ' , '],
    ])('%s is not excluded by %j', (path, pattern) => {
      expect(isProjectExcluded(path, pattern)).toBe(false);
      expect(isEncodedPathExcluded(cwdToDashed(path), pattern)).toBe(false);
    });

    it('skips a folder whose name an excluded one could also have produced', () => {
      expect(isEncodedPathExcluded(cwdToDashed('/srv/work-old'), '/srv/work/*')).toBe(true);
    });
  });
});
