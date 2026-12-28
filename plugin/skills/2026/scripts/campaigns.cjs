'use strict';
// What differs between the two invitations: names, dates, address and words.
// announcement.cjs holds everything they share, above all the limits.
const { join } = require('node:path');
const { personalAiStarted } = require('./profile.cjs');
const names = require('./campaigns.json');

const wrapped = {
  ...names.wrapped, name: 'wrapped',
  start: Date.parse('2026-12-18T00:00:00Z'),
  end: Date.parse('2027-01-13T08:00:00Z'),
  launch: join(__dirname, 'launch.json'),
  address: ({ postUrl }) => postDestination(postUrl),
  // Only someone with a year to look back on is invited, with their own counts.
  history: true,
  // Half see one main button and half see two.
  comparesLayouts: true,
  mark: 'winter-mark.json',
  panel: wrappedPanel, message: wrappedMessage,
};
function postDestination(raw) {
  if (typeof raw !== 'string') return '';
  return /^https:\/\/x\.com\/Claude_Memory\/status\/[1-9][0-9]{0,19}$/.test(raw) ? raw : '';
}
function wrappedCopy(kind, stats) {
  const count = stats.total.toLocaleString('en-US');
  const memories = count + (stats.total === 1 ? ' memory' : ' memories');
  const days = stats.active + (stats.active === 1 ? ' day' : ' days');
  const headline = {
    welcome: '🎁 Your 2026 CMEM Wrapped is ready.',
    compact: 'Remember day one?',
    discovery: 'You built more than you think.',
    final: 'One last trip down memory lane?',
  }[kind];
  const summary = kind === 'compact' ? headline + ' · ' + memories : memories + ' · ' + days + ' of building';
  return { headline, summary };
}
function wrappedPanel(kind, compact, stats) {
  const { headline, summary } = wrappedCopy(kind, stats);
  // A compact strip only has one line after the Wrapped label.
  const line = compact && (kind === 'discovery' || kind === 'final')
    ? headline : summary.replace(/ of building$/, '');
  return { headline: headline.replace(/^🎁 /, ''), line };
}
const menuCommand = 'npx claude-mem@latest 2026 --menu';
function wrappedMessage(kind, stats, command, fallback = false) {
  if (fallback && kind === 'compact') return '❄ 2026 · ' + command + ' · Hide → ' + menuCommand;
  if (stats.eligible && kind === 'compact') return '❄ Wrapped · Remember day one? → ' + command;
  if (stats.eligible) return '🎁 Your 2026 Claude-Mem Wrapped is ready. · View recap → ' + command +
    '\nOptions or hide permanently → ' + menuCommand;
  const { headline, summary } = wrappedCopy(kind, stats);
  const options = (fallback ? '\nOptions or hide permanently → ' : ' · Options → ') + menuCommand;
  if (kind === 'compact') return '❄ Wrapped · ' + summary + ' → ' + command;
  return ['✳ ' + headline.replace(/^🎁 /, ''), summary, 'View recap → ' + command + options].join('\n');
}

const personalAi = {
  ...names['personal-ai'], name: 'personal-ai',
  // From the day it ships, for six weeks.
  start: Date.parse('2026-12-28T00:00:00Z'),
  end: Date.parse('2027-02-08T08:00:00Z'),
  // Blank until the page is public. Blank leaves the spot to Wrapped.
  launch: join(__dirname, '..', '..', 'me', 'launch.json'),
  // One fixed page and nothing else, so a changed file can't send anyone elsewhere.
  address: ({ pageUrl }) => pageUrl === 'https://cmem.ai/me' ? pageUrl : '',
  // Whoever has started one doesn't need an invitation to it.
  unneeded: personalAiStarted,
  mark: 'picture-cards.json',
  panel: personalAiPanel, message: personalAiMessage,
};
const personalAiHeadlines = {
  welcome: 'Your AI can know you now.',
  compact: 'Your AI can know you now.',
  discovery: 'Want your AI to know you?',
  final: 'One last invitation.',
};
// The Windows panel has 340 points for this line. Keep it to about 40 letters.
function personalAiPanel(kind, compact) {
  const line = compact || kind === 'final' ? 'A private memory of you, on your computer.'
    : kind === 'discovery' ? 'You choose what it can look at.'
    : 'Your stories. Private, on your computer.';
  return { headline: personalAiHeadlines[kind], line };
}
const hideCommand = 'npx claude-mem@latest me hide';
// Every line fits an 80-column hook message.
function personalAiMessage(kind, _stats, command, _fallback, link) {
  if (kind === 'compact') return 'A private memory of you, on your computer. Open → ' + command +
    '\nHide this for good → ' + hideCommand;
  return ['✳ ' + personalAiHeadlines[kind],
    'Your stories, your people, what you like. Private, on your computer.',
    'Open your Personal AI → ' + command + ' · Watch → ' + link,
    'Hide this for good → ' + hideCommand].join('\n');
}

module.exports = { wrapped, personalAi };
