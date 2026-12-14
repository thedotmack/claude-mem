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

export function storyOf(view, untagged) {
  const { total, active, sessions, counts, style } = view;
  if (!total) return null;
  if (style) {
    const { kind, label } = style;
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
      total === 1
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
