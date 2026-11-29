import { describe, expect, it } from 'bun:test';
import type { Request, WorkProductKind } from '../../../src/ui/my-work/src/data';
import {
  DELIVERABLE_GROUP, deliverableName, deliverablesInOpeningOrder, isCardDeliverable, isRepositoryListed,
} from '../../../src/ui/my-work/src/lib/deliverables';
import { repositoryOf } from '../../../src/ui/my-work/src/live/request-page';
import { openTasksFirst } from '../../../src/ui/my-work/src/lib/tasks';

/**
 * Phase 5 fix round (pro-max-v16, Q16): the request card's and the request page's deliverable rules (with design pass
 * Phase 9's names for what a recorded command left unexpanded, read where they are shown), and the workstream task
 * order, with no browser. The worker bundles lib/deliverables.ts too (src/services/work-view/overview.ts counts the
 * card's deliverables with isCardDeliverable), so these rules run on both sides.
 */
type Product = Request['workProduct'][number];
const product = (kind: WorkProductKind, label: string, href?: string, extra: Partial<Product> = {}): Product => ({ kind, label, ...(href === undefined ? {} : { href }), ...extra });

describe('deliverableName', () => {
  it('keeps the recorded title whenever it says more than its address’s host', () => {
    expect(deliverableName(product('Doc', 'notes.md', '/api/deliverables/1/notes.md'))).toBe('notes.md');
    expect(deliverableName(product('Commit', 'abc1234 fix the card', undefined))).toBe('abc1234 fix the card');
    expect(deliverableName(product('Link', 'v12.1.0 release notes', 'https://github.com/thedotmack/claude-mem/releases/tag/v12.1.0'))).toBe('v12.1.0 release notes');
  });

  it('reads a GitHub pull request as its number, then its title', () => {
    expect(deliverableName(product('PR', 'Phase 7 fix report', 'https://github.com/thedotmack/claude-mem/pull/6229'))).toBe('#6229 · Phase 7 fix report');
    // A price or an issue number in the title is not a shell variable.
    expect(deliverableName(product('PR', 'Rehost #6241 for $5', 'https://github.com/thedotmack/claude-mem/pull/6242'))).toBe('#6242 · Rehost #6241 for $5');
  });

  it('names a GitHub pull request by repository and number when its title says nothing', () => {
    const pullRequest = 'https://github.com/thedotmack/claude-mem/pull/6229';
    expect(deliverableName(product('PR', 'github.com', pullRequest))).toBe('claude-mem #6229');
    // The worker's own fallback, and a bare number, only repeat the number.
    expect(deliverableName(product('PR', 'PR #6229', pullRequest))).toBe('claude-mem #6229');
    expect(deliverableName(product('PR', '#6229', pullRequest))).toBe('claude-mem #6229');
    // A title the record kept before the shell filled it in starts with what the shell was to fill: a variable, a
    // command's output or a positional value. Those words are not the title GitHub shows.
    for (const recorded of ['$t (rehost #6241)', '$t (rehost #${n})', '${n}', '${title:-Fix} again', '$(cat title.txt)', '$1']) {
      expect(deliverableName(product('PR', recorded, pullRequest))).toBe('claude-mem #6229');
    }
  });

  it('keeps a pull request title that names a variable inside its words, as it was typed', () => {
    const pullRequest = 'https://github.com/thedotmack/claude-mem/pull/6472';
    // Real titles from this repository's history.
    expect(deliverableName(product('PR', 'fix(launcher): recognize ${HOME} spellings', pullRequest))).toBe('#6472 · fix(launcher): recognize ${HOME} spellings');
    expect(deliverableName(product('PR', 'Update README with $CMEM links', pullRequest))).toBe('#6472 · Update README with $CMEM links');
    // `--title 'fix: stage events under $HOME'`: single quotes, which the shell never fills in, so the record holds the
    // title GitHub shows.
    expect(deliverableName(product('PR', 'fix: stage events under $HOME', pullRequest))).toBe('#6472 · fix: stage events under $HOME');
  });

  it('names a GitHub commit or release from its address when the title is only the host', () => {
    expect(deliverableName(product('Commit', 'github.com', 'https://github.com/thedotmack/claude-mem/commit/0123456789abcdef0123456789abcdef01234567')))
      .toBe('claude-mem @0123456');
    expect(deliverableName(product('Link', 'github.com', 'https://github.com/thedotmack/claude-mem/releases/tag/v12.1.0'))).toBe('claude-mem v12.1.0');
    // The tag reads decoded; one whose escapes do not decode reads as the address spells it.
    expect(deliverableName(product('Link', 'github.com', 'https://github.com/thedotmack/claude-mem/releases/tag/release%2F2026-11'))).toBe('claude-mem release/2026-11');
    expect(deliverableName(product('Link', 'github.com', 'https://github.com/thedotmack/claude-mem/releases/tag/v1%FF'))).toBe('claude-mem v1%FF');
  });

  it('invents nothing where the address names no pull request, commit or release', () => {
    expect(deliverableName(product('Page', 'example.com', 'https://example.com/index.html'))).toBe('example.com');
    expect(deliverableName(product('Link', 'github.com', 'https://github.com/thedotmack/claude-mem/issues/12'))).toBe('github.com');
    expect(deliverableName(product('Link', 'github.com', 'https://github.com/thedotmack/claude-mem/releases'))).toBe('github.com');
    // A "www." address is not GitHub's pull request or release shape, so the recorded title stays as it is.
    expect(deliverableName(product('PR', 'github.com', 'https://www.github.com/thedotmack/claude-mem/pull/1'))).toBe('github.com');
    expect(deliverableName(product('Link', 'github.com', 'https://www.github.com/thedotmack/claude-mem/releases/tag/v1'))).toBe('github.com');
  });
});

describe('isRepositoryListed', () => {
  it('leaves out a branch whose recorded name is only a shell variable, or the bare "$" a `HEAD:$(...)` push leaves', () => {
    for (const name of ['$head', '${head}', '$b', '$1', '$']) expect(isRepositoryListed(product('Branch', name, undefined))).toBe(false);
  });

  it('lists every other branch, one with literal words around a variable too, and every commit', () => {
    // `git push origin HEAD:fix/$n` recorded "fix/$n": its literal part still says which branch it was.
    for (const name of ['fix/$n', 'feature/cards', 'main']) expect(isRepositoryListed(product('Branch', name, undefined))).toBe(true);
    expect(isRepositoryListed(product('Commit', '$head', undefined))).toBe(true);
    const request = { workProduct: [product('Branch', '$head', undefined), product('Branch', 'fix/$n', undefined), product('Commit', '0123456 fix', undefined), product('PR', '$t', 'https://github.com/o/r/pull/1')] };
    expect(repositoryOf(request).map((each) => each.label)).toEqual(['fix/$n', '0123456 fix']);
  });
});

describe('DELIVERABLE_GROUP', () => {
  it('puts pull requests, commits and branches under Code, and everything a person opens to read under Docs and pages', () => {
    expect(DELIVERABLE_GROUP).toEqual({
      PR: 'code', Commit: 'code', Branch: 'code', Page: 'docs-and-pages', Deck: 'docs-and-pages', Doc: 'docs-and-pages', File: 'docs-and-pages', Link: 'docs-and-pages',
    });
  });
});

describe('deliverablesInOpeningOrder', () => {
  it('lists what opens first, by kind, then what has nothing to open, and commits last, keeping recorded order within a kind', () => {
    const products = [
      product('Commit', 'first commit', 'https://github.com/o/r/commit/1111111'),
      product('Doc', 'local notes'),
      product('Branch', 'feature/cards', undefined),
      product('Doc', 'report one', '/api/deliverables/1/one.md'),
      product('PR', 'the PR', 'https://github.com/o/r/pull/1'),
      product('Commit', 'second commit', undefined),
      product('Page', 'the page', 'https://example.com'),
      product('Doc', 'report two', '/api/deliverables/2/two.md'),
    ];
    const before = [...products];
    expect(deliverablesInOpeningOrder(products).map((each) => each.label)).toEqual([
      'the PR', 'the page', 'report one', 'report two', 'local notes', 'feature/cards', 'first commit', 'second commit',
    ]);
    expect(products).toEqual(before);
  });
});

describe('isCardDeliverable', () => {
  it('keeps commits and branches in the drawer unless claude-mem kept them as deliverables', () => {
    expect(isCardDeliverable(product('Commit', 'a commit', 'https://github.com/o/r/commit/1111111'))).toBe(false);
    expect(isCardDeliverable(product('Branch', 'a branch'))).toBe(false);
    expect(isCardDeliverable(product('Commit', 'kept', undefined, { deliverable: true }))).toBe(true);
    for (const kind of ['PR', 'Page', 'Deck', 'Doc', 'File', 'Link'] as const) expect(isCardDeliverable(product(kind, kind))).toBe(true);
  });
});

describe('openTasksFirst', () => {
  it('lists open tasks before done ones, each group in its recorded order, without changing the list it was given', () => {
    const tasks = [{ name: 'a', done: true }, { name: 'b', done: false }, { name: 'c', done: true }, { name: 'd', done: false }];
    const before = structuredClone(tasks);
    expect(openTasksFirst(tasks).map((task) => task.name)).toEqual(['b', 'd', 'a', 'c']);
    expect(tasks).toEqual(before);
    expect(openTasksFirst([])).toEqual([]);
  });
});
