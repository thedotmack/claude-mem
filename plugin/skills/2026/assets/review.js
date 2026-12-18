(() => {
  'use strict';
  const el = (id) => document.getElementById(id);
  const data = JSON.parse(
    new TextDecoder().decode(Uint8Array.from(atob(el('data').textContent), (c) => c.charCodeAt(0))),
  );
  const n = (x) => x.toLocaleString('en-US');
  const pct = (num, den) =>
    den ? ((100 * num) / den).toLocaleString('en-US', { maximumFractionDigits: 1 }) + '%' : '—';
  const plural = (num, single, more = single + 's') => n(num) + ' ' + (num === 1 ? single : more);
  const date = (day, long = false) =>
    new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', {
      timeZone: 'UTC',
      month: long ? 'long' : 'short',
      day: 'numeric',
    });
  const month = (mo) => new Date(mo + '-01T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long' });
  const dayRange = (from, to) => (from === to ? date(from) : date(from) + ' – ' + date(to));
  function localAt(t, time = false) {
    try {
      return new Date(t).toLocaleString('en-US', {
        timeZone: data.zone,
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        ...(time ? { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' } : {}),
      });
    } catch {
      return new Date(t).toISOString();
    }
  }
  const cutoff = localAt(Date.parse(data.endExclusive) - 1);
  const names = {
    discovery: 'Discoveries',
    feature: 'Features',
    bugfix: 'Bug fixes',
    refactor: 'Refactors',
    decision: 'Decisions',
    change: 'Changes',
  };
  const singular = {
    discovery: 'Discovery',
    feature: 'Feature',
    bugfix: 'Bug fix',
    refactor: 'Refactor',
    decision: 'Decision',
    change: 'Change',
  };
  const s = data.scope;
  let agents = true,
    temp = false;
  let v,
    film,
    panel = '';
  const selected = () => data.views[temp ? (agents ? 'all' : 'untaggedAll') : agents ? 'standard' : 'untagged'];
  const scopeText = () =>
    (agents ? 'Agent tags included' : 'Agent tags excluded') +
    ' · ' +
    (temp ? 'Temp folders included' : 'Temp folders excluded');
  const action = (key, text, extra = '') => `<button class="action ${extra}" data-action="${key}">${text}</button>`;
  const rows = (items) =>
    items.map(([label, x]) => `<div class="pair"><span>${label}</span><strong>${x}</strong></div>`).join('');

  const player = el('player'),
    stage = el('stage'),
    dialog = el('details'),
    notes = el('notes');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let dismissed = false;

  // Keep the tool comparison local. The card projection below deliberately
  // receives no tool labels, account status or usage by application.
  function toolLine(view) {
    const [first, second] = view.tools;
    if (!second) return null;
    if (first.sessions === second.sessions) {
      const known = view.tools.reduce((sum, tool) => sum + tool.sessions, 0);
      const line = plural(known, 'labeled session') + ' across ' + plural(view.tools.length, 'tool');
      return { film: line, detail: line + '.' };
    }
    const count = n(first.sessions) + ' of ' + plural(view.sessions, 'session');
    return { film: first.name + ' · ' + count, detail: count + ' came from <strong>' + first.name + '</strong>.' };
  }

  function toolBreakdown() {
    if (!v.tools.length) return '';
    let sessions = v.sessions, memories = v.total;
    const line = (label, count, saved) => [label, plural(count, 'session') + ' · ' + plural(saved, 'memory', 'memories')];
    const list = v.tools.map((tool) => {
      sessions -= tool.sessions;
      memories -= tool.memories;
      return line(tool.name, tool.sessions, tool.memories);
    });
    if (sessions) list.push(line('Other or unknown', sessions, memories));
    return `<details id="tool-mix"><summary>Your AI tools</summary>
      <p>Each session counts once under its saved tool label. Older sessions can carry a default label. These counts measure recorded sessions. Tool names stay off your cards.</p>
      ${rows(list)}</details>`;
  }

  function comparison() {
    const { weekdays, weekends, from, to } = v.story.weekend;
    return dayRange(from, to) + ' · ' + n(weekdays) + ' weekday memories and ' + n(weekends) + ' weekend memories.';
  }
  function cardDescription() {
    return [v.story.label + '.', v.story.line, v.story.proof, v.story.weekend ? comparison() : ''].join(' ').trim();
  }

  // Explicit allowlist. The title opt-in only affects the private details panel.
  // No card or film gets a reference to account state or a saved title.
  function project(view) {
    const { total, active, sessions, counts, first, last, peak, streak, months, days } = view;
    const firstKind = view.moments[0].kind;
    const streakTotal = days
      .filter((d) => d.date >= streak.from && d.date <= streak.to)
      .reduce((sum, d) => sum + d.count, 0);
    return {
      total,
      active,
      sessions,
      counts,
      first,
      last,
      peak,
      firstKind,
      hero: view.story,
      kind: view.style?.kind ?? firstKind,
      hasStyle: !!view.style,
      sample: data.sample,
      scope: data.sample ? 'SAMPLE' : !agents || temp ? 'FILTERED' : 'LOCAL',
      days: days.map((d) => d.count),
      dayLabels: days.map((d) => date(d.date).toUpperCase()),
      months: Array.from({ length: 12 }, (_, i) => months['2026-' + String(i + 1).padStart(2, '0')] ?? 0),
      streak: { ...streak, total: streakTotal },
    };
  }

  function score(trial) {
    const days = plural(v.active, 'active day');
    const sessions = plural(v.sessions, 'session');
    if (trial) return days + ' · ' + (v.tools.length ? plural(v.tools.length, 'AI tool') : sessions);
    return plural(v.total, 'memory', 'memories') + ' · ' + days + (v.tools.length > 1 ? '' : '<span> · ' + sessions + '</span>');
  }

  function draw() {
    v = selected();
    const deck = el('deck'),
      story = el('story');
    deck.replaceChildren();
    deck.hidden = !v.total;
    if (!v.total) {
      film = null;
      const message = s.included
        ? 'Check your filters to include more of your saved history.'
        : data.closed
          ? 'There are no eligible memories from 2026 on this computer. Check the active profile and the counting rules.'
          : 'Start a fresh Claude-Mem session and work through a question. Once a memory is saved here, run /2026 again.';
      story.innerHTML = `<div class="label mono">Claude-Mem /2026</div>
      <h1>No memories in this view.</h1><p>${message}</p>
      ${action('counts', 'See what counted', 'secondary')}`;
      return;
    }
    const discovery = toolLine(v);
    film = makeFilm(project(v), el('mark'), el('word'), discovery?.film);
    deck.append(...film.cards);
    const summary = [plural(v.total, 'memory', 'memories'), plural(v.active, 'active day'), plural(v.sessions, 'session')].join(' · ');
    const trial = !dismissed && !data.sample && data.cloud === 'offer';
    const cloud = dismissed ? '' : cloudJourney(data.cloud, data.sample, v.tools, v.total);
    story.innerHTML = `<div class="label mono">${data.sample ? 'SAMPLE · ' : ''}Year in Review /2026</div>
    <h1>I remember.</h1>
    <p class="score">${score(trial)}</p>
    <p class="identity">${discovery?.detail ?? '<strong>' + v.story.label + '.</strong> ' + v.story.proof}</p>
    ${trial ? cloud : ''}
    <div class="actions"><div id="featured"></div>${action('export', 'More cards', 'quiet')}${action('replay', 'Replay', 'quiet')}</div>
    <p id="share-note" role="status"></p>
    ${trial ? '' : cloud}`;
    imageActions(film.cards[0], 'identity-portrait', el('featured'), el('share-note'), true);
    if (!data.sample && data.post && Date.now() < data.postExpiry) {
      const support = document.createElement('a');
      support.className = 'action support-post';
      support.textContent = 'Support on X ↗';
      support.href = data.post;
      support.target = '_blank';
      support.rel = 'noopener noreferrer';
      support.setAttribute('aria-label', 'Open the Claude-Mem launch post on X. Reposting is optional.');
      el('featured').parentElement.append(support);
    }
    el('film').setAttribute(
      'aria-label',
      `It started with ${kinds[v.moments[0].kind][0].toLowerCase()} on ${date(v.first, true)}. ${summary}. ${discovery ? discovery.film + '. ' : ''}${cardDescription()}`,
    );
  }

  // Keep elapsed time while hidden or paused, including a pause during a tab switch.
  let frame = 0,
    elapsed = 0,
    lastTick = null,
    paused = false;
  function present() {
    cancelAnimationFrame(frame);
    const focus = player.contains(document.activeElement);
    player.hidden = true;
    stage.hidden = false;
    if (focus) el('scene').focus({ preventScroll: true });
    if (v.total) el('live').textContent = cardDescription();
  }
  function paint() {
    const canvas = el('film'),
      { width, height } = el('screen').getBoundingClientRect();
    const ratio = width < height ? 9 / 16 : 16 / 9;
    const scale = Math.min(2, devicePixelRatio || 1);
    const w = Math.max(1, Math.min(width, height * ratio));
    const pixels = Math.max(1, Math.min(ratio < 1 ? 1080 : 1920, Math.round(w * scale)));
    if (canvas.width !== pixels || canvas.height !== Math.round(pixels / ratio)) {
      canvas.width = pixels;
      canvas.height = Math.round(pixels / ratio);
      canvas.style.aspectRatio = String(ratio);
    }
    canvas.style.setProperty('--width', Math.floor(w) + 'px');
    film.render(canvas, elapsed);
    el('progress').value = elapsed;
  }
  function tick(now) {
    if (player.hidden || paused || document.hidden) return;
    if (lastTick !== null) elapsed += (now - lastTick) / 1000;
    lastTick = now;
    if (elapsed >= duration) {
      present();
      return;
    }
    try {
      paint();
    } catch {
      present();
      return;
    }
    frame = requestAnimationFrame(tick);
  }
  function resume() {
    cancelAnimationFrame(frame);
    lastTick = null;
    if (!player.hidden && !paused && !document.hidden) frame = requestAnimationFrame(tick);
  }
  function play() {
    elapsed = 0;
    paused = false;
    stage.hidden = true;
    player.hidden = false;
    el('pause').textContent = 'Pause';
    el('live').textContent = '';
    paint();
    resume();
  }
  el('pause').onclick = () => {
    paused = !paused;
    el('pause').textContent = paused ? 'Resume' : 'Pause';
    resume();
  };
  el('skip').onclick = present;
  document.addEventListener('visibilitychange', resume);
  addEventListener('resize', () => {
    if (!player.hidden) paint();
  });
  motion.addEventListener('change', () => {
    if (motion.matches && !player.hidden) present();
  });
  document.addEventListener('keydown', (event) => {
    if (player.hidden) return;
    if (event.key === 'Escape') present();
    if (event.code === 'Space' && event.target.tagName !== 'BUTTON') {
      event.preventDefault();
      el('pause').click();
    }
  });

  stage.addEventListener('click', (event) => {
    if (event.target.closest('[data-cloud="decline"]')) {
      dismissed = true;
      // Preserve the prepared PNG and any fallback after a denied share.
      el('story').querySelector('.carry').remove();
      el('story').querySelector('.score').innerHTML = score(false);
      const featured = el('featured').firstElementChild;
      featured?.classList.replace('secondary', 'primary');
      featured?.focus({ preventScroll: true });
      return;
    }
    switch (event.target.closest('[data-action]')?.dataset.action) {
      case 'export':
        openExport();
        break;
      case 'counts':
        openCounts();
        break;
      case 'replay':
        play();
        el('pause').focus({ preventScroll: true });
        break;
    }
  });

  function filter(id, title, on, description) {
    return `<label class="filter"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}>
 <span>${title}<small>${description}</small></span></label>`;
  }
  function breakdown() {
    const base = temp ? data.views.all : data.views.standard;
    const line = (name, x) => (x ? [name, '−' + n(x)] : null);
    const excluded = [
      line('Unmatched sessions', s.unmatched),
      line('Manual save channel', s.manual),
      line('Imported or unclear origin', s.imported),
      line('Unsupported or sensitive types', s.other),
      line('Ambiguous prompt matches', s.ambiguous),
      line('No eligible prompt link', s.unlinked),
      line('Opening this review', s.recap),
    ].filter(Boolean);
    const selectedRows = [
      ['Prompt-linked memories', n(s.included)],
      !temp && line('Temporary folders', s.temporary),
      !agents && line('Agent tags', base.tagged),
    ].filter(Boolean);
    const sum = `<div class="math">${rows([['Local records', n(s.local)], ...excluded])}
 <div class="subtotal">${rows(selectedRows)}</div>
 <div class="answer">${rows([['In this review', n(v.total)]])}</div></div>`;
    const periods = v.total
      ? `<p>Records in this view run from <strong>${dayRange(v.first, v.last)}</strong>. Earlier or missing dates can reflect gaps in history.</p>`
      : '';
    const tags = base.memoryTags + base.promptTags - base.tagged;
    const titleNotice = data.titles
      ? 'This file includes saved titles. The cards leave them out.'
      : 'This file contains dates, categories and aggregate counts. It contains no titles or prompts.';
    return `<p class="intro-note">${data.closed ? '2026' : 'Jan 1 through ' + cutoff} · ${data.zone.replaceAll('_', ' ')}<br>Local records retained when this review was made.</p>
  <div class="filters">
  ${filter('agents', 'Include agent tags', agents, plural(base.tagged, 'memory', 'memories') + ' tagged on the record or prompt. Missing tags can still include automation.')}
  ${filter('temp', 'Include temporary folders', temp, plural(s.temporary, 'linked memory', 'linked memories') + ' in known temp locations, including this system’s temporary directory. These can include tests or real work.')}
  </div>
  <div aria-live="polite">${sum}</div>${periods}
  ${
    v.total
      ? `${toolBreakdown()}
  <details><summary>Your memory mix</summary>${categoryList()}</details>
  <details><summary>First and last memories</summary><div id="moments"></div></details>
  <details><summary>Daily counts</summary>${daysList()}</details>`
      : ''
  }
  <details><summary>How the counts work</summary>
  <p>One memory means one retained observation in a supported category. Records must match a unique local prompt by session and turn. Both timestamps must fall in the year up to the cutoff, with the prompt first or simultaneous. The count skips memories generated by the /2026 command itself.</p>
  <p>Synced-in records, sessions marked private and deleted history are outside the starting count. Manual saves and transcript imports stay separate. A local prompt still counts when you approve it for Cloud Sync. In a resumed session, both the prompt and the memory must be newer than the deletion.</p>
  <p>One prompt can produce several memories. Sessions are distinct local session IDs with qualifying records. Each session and prompt number pair counts once. Counts measure stored activity and do not establish productive time or completed tasks.</p>
  <p>${n(base.memoryTags)} memory tags + ${n(base.promptTags)} prompt tags − ${n(tags)} overlaps = ${n(base.tagged)} tagged records in ${temp ? 'all folders' : 'the selected folders'}. A tag means a nonempty agent ID or type on the memory, or an agent ID on its prompt. A main-thread prompt alone does not count as tagged.</p>
  <p>A day counts once if it contains a qualifying record. A streak spans consecutive calendar dates. The earliest streak wins ties. The review uses the generating device’s time zone, including daylight saving changes.</p>
  ${v.story?.weekend ? `<p>${comparison()} The comparison uses the last three complete Monday–Sunday weeks. All 21 days have records. The smaller total is at least 95% of the larger. Excluding agent tags, each side still has at least 45% of the memories.</p>` : ''}
  <p>For a recurring peak, the same day of the week must lead each of the last three complete weeks, even without agent tags. Each week needs at least four active days. A day with discoveries and decisions counts once if both categories appear that day.</p>
  <p>Exact end, excluded <strong>${localAt(data.endExclusive, true)}</strong>. A later run can change when history is added or removed.</p></details>
  <details><summary>Why some stats are missing</summary>
  <p>This archive cannot establish a global rank, an invoice difference, hours saved or a complete list of memories recalled. None of those claims is inferred from record volume.</p>
  <p>${titleNotice} No report data is sent to a server. Saving a card creates a separate PNG on this device.</p></details>
  <div class="fine">Counting rule · ${data.version}</div>`;
  }
  function daysList() {
    return (
      `<p>${plural(v.total, 'memory', 'memories')} across ${plural(v.active, 'active day')}.</p>` +
      Object.entries(v.months)
        .map(
          ([mo, total]) =>
            `<h3>${month(mo)} · ${n(total)}</h3>${v.days
              .filter((d) => d.date.startsWith(mo))
              .map(
                (d) => `<div class="day-row">
  <span>${date(d.date)}</span><div><i style="width:${(100 * d.count) / v.peak.count}%"></i></div><b>${n(d.count)}</b></div>`,
              )
              .join('')}`,
        )
        .join('') +
      `<p class="fine">Only dates with qualifying records appear. ${scopeText()}.</p>`
    );
  }
  function categoryList() {
    const sorted = Object.entries(v.counts)
      .map(([k, count]) => ({ k, count }))
      .sort((a, b) => b.count - a.count);
    return `<p>${v.style ? '“' + v.style.label + '” is a nickname for the leading memory category. It says how Claude-Mem labeled the records.' : 'This review uses category counts alone.'}</p>
 <table><thead><tr><th>Category</th><th>Records</th><th>Days led</th><th>Sessions led</th></tr></thead><tbody>
 ${sorted.map((x) => `<tr><td>${names[x.k]}</td><td>${n(x.count)}</td><td>${n(v.dayLeads[x.k])}</td><td>${n(v.sessionLeads[x.k])}</td></tr>`).join('')}
 <tr><td>Tied</td><td></td><td>${n(v.dayLeads.tie)}</td><td>${n(v.sessionLeads.tie)}</td></tr>
 <tr><th>Total</th><th>${n(v.total)}</th><th>${n(v.active)}</th><th>${n(v.sessions)}</th></tr>
 </tbody></table>
 <p>Each day and each session gives one vote to its most frequent category. Ties never earn a win. Tied sessions stay in the denominator and give no category a vote. This gives shorter sessions the same weight as longer ones.</p>
 <p>Nicknames require at least 10 records, 3 recorded days and 5 sessions. The same category must lead by at least 5 percentage points in both counts, with more session wins than ties. This describes the recorded mix alone.</p>
 ${v.sessions > 8 ? `<p>The eight largest sessions contain ${n(v.top8)} records (${pct(v.top8, v.total)} of the total).</p>` : ''}
 <p class="fine">${scopeText()}.</p>`;
  }

  function show(key, title, html) {
    panel = key;
    dialog.dataset.panel = key;
    el('detailTitle').textContent = title;
    notes.innerHTML = html;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    el('detailTitle').focus({ preventScroll: true });
  }
  function openCounts() {
    show('counts', 'What counted', breakdown());
    for (const entry of v.moments) {
      const p = document.createElement('p');
      p.textContent = [entry.label, date(entry.day), singular[entry.kind], entry.title].filter(Boolean).join(' · ');
      el('moments').append(p);
    }
  }
  el('info').onclick = openCounts;
  el('close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    panel = '';
    notes.replaceChildren();
    delete dialog.dataset.panel;
  });
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
  });
  notes.addEventListener('change', (e) => {
    if (panel !== 'counts') return;
    const id = e.target.id;
    if (id === 'agents') agents = e.target.checked;
    else if (id === 'temp') temp = e.target.checked;
    else return;
    draw();
    openCounts();
    el(id).focus({ preventScroll: true });
  });

  const cards = ['identity', 'run', 'year'];
  let card = 'identity',
    format = 'portrait';
  function openExport() {
    card = 'identity';
    format = 'portrait';
    const tabs = (name, entries) =>
      entries.map(([value, label]) => `<button data-${name}="${value}">${label}</button>`).join('');
    show(
      'export',
      'Share my card',
      `
    <div class="choices" role="group" aria-label="Card">
      ${tabs('card', [
        ['identity', 'Identity'],
        ['run', v.streak.length > 1 ? 'Streak' : 'Peak day'],
        ['year', 'Year'],
      ])}
    </div>
    <div class="choices" role="group" aria-label="Image size">
      ${tabs('format', [
        ['portrait', 'Portrait 4∶5'],
        ['story', 'Story 9∶16'],
      ])}
    </div>
    <div id="image-preview"></div>
    <div id="suggested-caption"></div>
    <p class="fine">Sharing sends only the image you see here. Copy the caption separately if you like.</p>`,
    );
    preview();
  }
  function preview() {
    const box = el('image-preview');
    box.replaceChildren();
    for (const b of box.parentElement.querySelectorAll('[data-card],[data-format]')) {
      b.setAttribute('aria-pressed', String(b.dataset.card === card || b.dataset.format === format));
    }
    const preview = document.createElement('canvas');
    const original = format === 'portrait' ? film.cards[cards.indexOf(card)] : film.card(card, true);
    preview.width = original.width;
    preview.height = original.height;
    preview.getContext('2d').drawImage(original, 0, 0);
    const description = {
      identity: cardDescription(),
      run:
        v.streak.length > 1
          ? v.streak.length + ' consecutive days · ' + dayRange(v.streak.from, v.streak.to)
          : plural(v.peak.count, 'memory', 'memories') + ' · ' + date(v.peak.date),
      year:
        plural(v.total, 'memory', 'memories') +
        ' · ' +
        plural(v.active, 'active day') +
        ' · ' +
        plural(v.sessions, 'session'),
    };
    preview.setAttribute('role', 'img');
    preview.setAttribute('aria-label', description[card]);
    const actions = document.createElement('div');
    actions.className = 'actions';
    const note = document.createElement('span');
    note.setAttribute('role', 'status');
    note.className = 'fine';
    box.append(preview, actions, note);
    imageActions(preview, card + '-' + format, actions, note, false);
    captionForCard(project(v), card);
  }

  // Use the same public fields as the artwork. The link is always the public
  // landing page, never the private report, a referral or an account link.
  function captionForCard(view, kind) {
    const line = {
      identity: view.hasStyle
        ? 'I’m ' + view.hero.label + '. What are you?'
        : 'My 2026 in code, remembered. What does your card say?',
      run: view.streak.length > 1
        ? 'My longest Claude-Mem streak was ' + plural(view.streak.length, 'day') + '. What was yours?'
        : 'My busiest day had ' + plural(view.peak.count, 'memory', 'memories') + '. What was yours?',
      year: 'Claude-Mem saved ' + plural(view.total, 'memory', 'memories') + ' for me in 2026. How about you?',
    };
    const caption = document.createElement('p');
    caption.id = 'card-caption';
    const lead = view.sample ? 'What would your Claude-Mem Wrapped card say?'
      : (view.scope === 'FILTERED' ? 'In my filtered recap — ' : '') + line[kind];
    caption.textContent = lead + '\nhttps://cmem.ai/2026';
    const copy = document.createElement('button');
    copy.className = 'quiet';
    copy.textContent = 'Copy caption and link';
    copy.setAttribute('aria-describedby', caption.id);
    const status = document.createElement('span');
    status.className = 'fine';
    status.setAttribute('role', 'status');
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(caption.textContent);
        status.textContent = 'Caption copied.';
      } catch {
        if (!caption.isConnected) return;
        window.getSelection()?.selectAllChildren(caption);
        status.textContent = 'Copy the selected caption manually.';
      }
    };
    el('suggested-caption').replaceChildren(caption, copy, status);
  }

  // Prepare the exact visible PNG before the click. Web Share and clipboard
  // writes must start inside the gesture, even when reduced motion skips the film.
  function imageActions(canvas, id, actions, note, featured) {
    const link = document.createElement('a');
    link.className = featured && el('story').querySelector('.trial-offer') ? 'action secondary' : 'action primary';
    link.textContent = featured ? 'Save my card' : 'Save PNG';
    link.download = 'Claude-Mem-2026-' + id + '.png';
    if (featured) link.dataset.action = 'featured';
    try {
      link.href = canvas.toDataURL('image/png');
      if (!link.href.startsWith('data:image/png;base64,')) throw Error('Missing PNG');
    } catch {
      note.textContent = 'This browser blocked PNG export. Try opening the file in a current browser.';
      return;
    }
    actions.append(link);
    const copy = featured && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined';
    const share = navigator.share && navigator.canShare;
    if (!share && !copy) return;

    let file;
    try {
      const png = atob(link.href.split(',')[1]);
      const bytes = new Uint8Array(png.length);
      for (let i = 0; i < png.length; i++) bytes[i] = png.charCodeAt(i);
      file = new File([bytes], link.download, { type: 'image/png' });
    } catch {
      return; // The download still works without file APIs.
    }
    const payload = { files: [file] };
    let native = false;
    try {
      native = share && navigator.canShare(payload);
    } catch {
      // Some browsers expose Web Share but reject file requests.
    }
    if (!native && !copy) return;
    const button = document.createElement('button');
    button.className = link.className;
    button.textContent = native ? (featured ? 'Share my card' : 'Share image') : 'Copy my card';
    button.dataset.action = featured ? 'featured' : 'share';
    button.onclick = async () => {
      button.disabled = true;
      note.textContent = '';
      try {
        if (native) await navigator.share(payload);
        else {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': file })]);
          note.textContent = 'Card copied. Paste it into a post or chat.';
        }
      } catch (error) {
        if (native && error?.name === 'AbortError') return;
        if (featured) {
          link.className = button.className;
          button.replaceWith(link);
          link.focus({ preventScroll: true });
          note.textContent = (native ? 'Sharing' : 'Copying') + ' is unavailable. Save your card as a PNG instead.';
        } else note.textContent = 'Sharing is unavailable. Use Save PNG to keep a local copy.';
      } finally {
        button.disabled = false;
      }
    };
    if (featured) link.replaceWith(button);
    else {
      link.className = 'action quiet';
      actions.prepend(button);
    }
  }
  notes.addEventListener('click', (event) => {
    if (panel !== 'export') return;
    const button = event.target.closest('[data-card],[data-format]');
    if (!button) return;
    if (button.dataset.card) card = button.dataset.card;
    if (button.dataset.format) format = button.dataset.format;
    preview();
  });

  async function start() {
    await Promise.all([
      el('word').decode(),
      el('mark').decode(),
      document.fonts.load('700 40px Geist'),
      document.fonts.load('600 40px Mono'),
    ]);
    draw();
    el('startup').hidden = true;
    if (v.total && !motion.matches) play();
    else present();
  }
  start().catch(() => {
    if (film) return present();
    stage.hidden = true;
    el('startup').hidden = false;
    el('startup').textContent =
      'Your recap could not be drawn here. Open this file in a current browser or run /2026 again.';
  });
})();
