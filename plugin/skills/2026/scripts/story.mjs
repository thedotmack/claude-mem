// The film and identity card tell the same story. Both use aggregates only.
// A daily win is a strict lead, even on days with multiple sessions.
const language = {
  discovery: ['Discoveries', 'Curiosity went undefeated.', 'Always one more question.'],
  feature: ['Features', 'Ideas took shape day after day.', 'Ideas took shape.'],
  decision: ['Decisions', 'Decisions set the pace.', 'You gave ideas direction.'],
  bugfix: ['Bug fixes', 'Fixes stole the show.', 'You found the loose ends.'],
  refactor: ['Refactors', 'Refining became a ritual.', 'Good got a second draft.'],
  change: ['Changes', 'Change was the constant.', 'One more iteration.'],
};
const format = (value) => value.toLocaleString('en-US');
const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// Anchor to the actual cutoff, never to a convenient busy period. The saved
// days already use the generating device's calendar. Work with calendar dates
// (one local day can have 23 or 25 hours) and omit the partial current week.
function recentWeeks(view, stop) {
  const end = new Date(stop);
  const monday = end.getDate() - ((end.getDay() + 6) % 7);
  const dates = Array.from({ length: 21 }, (_, i) =>
    new Date(Date.UTC(end.getFullYear(), end.getMonth(), monday - 21 + i)).toISOString().slice(0, 10),
  );
  if (view.first > dates[0]) return null;
  const counts = new Map(view.days.map(({ date, count }) => [date, count]));
  const days = dates.map((date) => counts.get(date) ?? 0);
  const weeks = [days.slice(0, 7), days.slice(7, 14), days.slice(14)];
  if (weeks.some((week) => week.filter(Boolean).length < 4)) return null;
  const winners = weeks.map((week) => {
    const high = Math.max(...week);
    return week.indexOf(high) === week.lastIndexOf(high) ? week.indexOf(high) : -1;
  });
  const weekdays = days.filter((_, i) => i % 7 < 5);
  const weekends = days.filter((_, i) => i % 7 >= 5);
  const sum = (xx) => xx.reduce((n, x) => n + x, 0);
  const five = sum(weekdays);
  const two = sum(weekends);
  return {
    from: dates[0],
    to: dates[20],
    peak: winners[0] >= 0 && winners.every((i) => i === winners[0]) ? dayNames[winners[0]] : null,
    weekdays: five,
    weekends: two,
    // Require every date and guard against a single outsized day on either side.
    covered: days.every(Boolean) && Math.max(...weekdays) * 2 < five && Math.max(...weekends) * 2 < two,
  };
}

function rhythm(view, untagged, stop) {
  if (!Number.isSafeInteger(stop) || view.style.kind !== untagged.style?.kind) return null;
  const recent = recentWeeks(view, stop);
  if (!recent) return null;
  const check = recentWeeks(untagged, stop);
  if (!check) return null;
  const { from, to, weekdays, weekends, peak } = recent;
  const role = view.style.label.replace(/^The /, '');
  // The selected counts must be within 5% of the larger. Without agent tags,
  // each side must still account for at least 45% of recorded activity.
  if (
    recent.covered &&
    check.covered &&
    Math.min(weekdays, weekends) * 100 >= Math.max(weekdays, weekends) * 95 &&
    Math.min(check.weekdays, check.weekends) * 100 >= (check.weekdays + check.weekends) * 45
  ) {
    const gap = Math.abs(weekdays - weekends);
    const noun = gap === 1 ? 'memory' : 'memories';
    return {
      label: 'The Weekend ' + role,
      line: !gap
        ? 'Two days matched five.'
        : weekdays > weekends
          ? 'Two days nearly beat five.'
          : 'Two days edged out five.',
      proof: gap ? 'Just ' + format(gap) + ' ' + noun + ' apart over three weeks.' : 'Exactly even over three weeks.',
      lines: ['Weekdays vs.', 'weekends.'],
      value: format(gap),
      unit: noun + ' apart',
      weekend: { from, to, weekdays, weekends },
    };
  }
  if (peak && peak === check.peak) {
    const date = (iso) =>
      new Date(iso).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
    const last = from.slice(0, 7) === to.slice(0, 7) ? Number(to.slice(-2)) : date(to);
    return {
      label: 'The ' + peak + ' ' + role,
      line: 'Same day. Most memories.',
      proof: peak + ' led all three weeks, ' + date(from) + '–' + last + '.',
      lines: [peak, 'ranked first.'],
      value: '3/3',
      unit: 'weeks',
    };
  }
  return null;
}

export function storyOf(view, untagged, stop) {
  const { total, active, sessions, counts, style } = view;
  if (!total) return null;
  if (style) {
    const { kind, label } = style;
    const pattern = rhythm(view, untagged, stop);
    if (pattern) return pattern;
    // Co-occurrence is observable. A claim that one caused the other isn't.
    const both = (v) => v.style?.kind === kind && v.active >= 10 && v.discoveryDecisionDays * 2 >= v.active;
    if ((kind === 'discovery' || kind === 'decision') && both(view) && both(untagged))
      return {
        label,
        line: 'Curiosity met conviction.',
        proof: 'Discoveries and decisions on ' + view.discoveryDecisionDays + ' of ' + active + ' active days.',
        lines: ['Discoveries', 'and decisions.'],
        value: view.discoveryDecisionDays + '/' + active,
        unit: 'active days',
      };
    const [plural, perfect, standard] = language[kind];
    const allDays = (v) => v.active >= 7 && v.style?.kind === kind && v.dayLeads[kind] === v.active;
    // Avoid an exceptional superlative that disappears as soon as
    // agent-tagged activity is excluded from the same set of folders.
    if (allDays(view) && allDays(untagged))
      return {
        label,
        line: perfect,
        proof: `${plural} led on all ${active} active days.`,
        lines: [plural, 'ranked first.'],
        value: `${active}/${active}`,
        unit: 'active days',
      };
    const wins = format(view.sessionLeads[kind]);
    return {
      label,
      line: standard,
      proof: `${plural} led in ${wins} of ${format(sessions)} sessions.`,
      lines: [plural, 'ranked first.'],
      value: `${wins}/${format(sessions)}`,
      unit: 'sessions',
    };
  }
  // A short history or a tie deserves artwork too, without a personality claim.
  const breadth = Object.values(counts).filter(Boolean).length;
  const single = active === 1;
  return {
    label: single ? 'Day One' : breadth === 6 ? 'Full Spectrum' : 'My Year',
    line:
      view.moments[0].kind === 'decision' && breadth < 6
        ? 'It started with a decision.'
        : total === 1
          ? 'One memory. The beginning.'
          : single
            ? 'Every story starts somewhere.'
            : breadth === 6
              ? 'All six kinds of memory.'
              : 'A little more to remember.',
    proof:
      total === 1
        ? 'One session. One active day.'
        : `${format(total)} memories ${single ? 'in a single day' : 'across ' + active + ' active days'}.`,
    lines: ['Your year', 'in color.'],
    value: String(breadth),
    unit: breadth === 1 ? 'category' : 'categories',
  };
}
