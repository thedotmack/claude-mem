(() => {
  'use strict';
  // No sink in the saved file. The live receiver accepts only named actions,
  // never a report, URL, source text, image, selection, or account state.
  const receiver = document.querySelector('meta[name="local-actions"]');
  const local = receiver?.content;
  const expires = Number(receiver?.dataset.until);
  const reported = new Set();
  function live() {
    return local && Date.now() < expires && v.total && !data.sample && navigator.doNotTrack !== '1';
  }
  function countAction(name) {
    if (!live() || reported.has(name)) return;
    reported.add(name);
    try {
      fetch(local + '/' + name, {method: 'POST', mode: 'cors', credentials: 'omit',
        referrerPolicy: 'no-referrer', redirect: 'error', keepalive: true}).catch(() => {});
    } catch { /* Analytics cannot block a user action. */ }
  }
  const el = (id) => document.getElementById(id);
  const data = JSON.parse(
    new TextDecoder().decode(Uint8Array.from(atob(el('data').textContent), (c) => c.charCodeAt(0))),
  );
  const n = (x) => x.toLocaleString('en-US');
  const plural = (num, single, more = single + 's') => n(num) + ' ' + (num === 1 ? single : more);
  const date = (day, long = false) =>
    new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', {
      timeZone: 'UTC',
      month: long ? 'long' : 'short',
      day: 'numeric',
    });
  const dayRange = (from, to) => (from === to ? date(from) : date(from) + ' – ' + date(to));
  const v = data.views.standard;
  let film;
  const action = (key, text, extra = '') => `<button class="action ${extra}" data-action="${key}">${text}</button>`;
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

  function comparison() {
    const { weekdays, weekends, from, to } = v.story.weekend;
    return dayRange(from, to) + ' · ' + n(weekdays) + ' weekday memories and ' + n(weekends) + ' weekend memories.';
  }
  function cardDescription() {
    return [v.story.label + '.', v.story.line, v.story.proof, v.story.weekend ? comparison() : ''].join(' ').trim();
  }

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
      scope: data.sample ? 'SAMPLE' : 'LOCAL',
      days: days.map((d) => d.count),
      dayLabels: days.map((d) => date(d.date).toUpperCase()),
      months: Array.from({ length: 12 }, (_, i) => months['2026-' + String(i + 1).padStart(2, '0')] ?? 0),
      streak: { ...streak, total: streakTotal },
    };
  }

  function score() {
    const days = plural(v.active, 'active day');
    const sessions = plural(v.sessions, 'session');
    return plural(v.total, 'memory', 'memories') + ' · ' + days + (v.tools.length > 1 ? '' : '<span> · ' + sessions + '</span>');
  }

  function draw() {
    const deck = el('deck'),
      story = el('story');
    deck.replaceChildren();
    deck.hidden = !v.total;
    if (!v.total) {
      film = null;
      const message = data.closed
        ? 'Check that you’re using the profile you worked in during 2026.'
        : 'Check the profile where you worked. Make sure Claude-Mem is saving new memories there, then run your recap again.';
      story.innerHTML = `<div class="label mono">Claude-Mem /2026</div>
      <h1>No memories to recap.</h1><p>${message}</p>`;
      return;
    }
    const discovery = toolLine(v);
    film = makeFilm(project(v), el('mark'), el('word'), discovery?.film);
    deck.append(...film.cards);
    const summary = [plural(v.total, 'memory', 'memories'), plural(v.active, 'active day'), plural(v.sessions, 'session')].join(' · ');
    const trial = !dismissed && !data.sample && ['offer', 'options'].includes(data.cloud);
    const cloud = dismissed ? '' : cloudJourney(data.cloud, data.sample, v.tools, data.fromPanel);
    story.innerHTML = `<div class="label mono">${data.sample ? 'SAMPLE · ' : ''}Year in Review /2026</div>
    <h1>I remember.</h1>
    <p class="score">${score()}</p>
    <p class="identity">${discovery?.detail ?? '<strong>' + v.story.label + '.</strong> ' + v.story.proof}</p>
    ${trial ? cloud : ''}
    <div class="actions recap-actions">${action('export', 'Share My Card', trial ? 'secondary' : 'primary')}</div>
    ${trial ? '' : cloud}`;
    const row = story.querySelector('.recap-actions');
    row.querySelector('button').setAttribute('aria-haspopup', 'dialog');
    if (!data.sample && data.post && Date.now() < data.postExpiry) {
      const thanks = document.createElement('p');
      thanks.className = 'repost-note';
      thanks.textContent = 'Claude-Mem is open source. If it helped you this year, a repost helps another builder find it. 🧡';
      row.before(thanks);
      const support = document.createElement('a');
      support.className = 'action support-post ' + (trial ? 'secondary' : 'primary');
      support.textContent = 'Repost on X ↗';
      support.href = data.post;
      support.target = '_blank';
      support.rel = 'noopener noreferrer';
      support.title = 'Open the Claude-Mem launch post on X. Reposting is optional.';
      row.append(support);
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

  // A saved file, a hidden tab and a player that never painted aren't
  // evidence of an open. Observe only the live preview's current screen.
  let exposure, expiry;
  function stopWatching() {
    exposure?.disconnect();
    exposure = undefined;
    stage.removeEventListener('animationend', recheckReveal);
    stage.removeEventListener('animationcancel', recheckReveal);
    clearTimeout(expiry);
  }
  function recheckReveal(event) {
    // The deck and Cloud Sync button may intersect while their entrance
    // animations still have zero opacity. Opacity changes alone don't
    // trigger IntersectionObserver.
    if (event.animationName === 'reveal') watchRecap();
  }
  function canReport() {
    return live() && !document.hidden && document.visibilityState === 'visible' && !dialog.open;
  }
  function visibleNow(target) {
    if (!target.isConnected || target.closest('[hidden]') ||
        target.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return false;
    const reveal = target.closest('#deck, .carry');
    if (reveal && Number(getComputedStyle(reveal).opacity) === 0) return false;
    // A queued intersection can be stale after a scroll, resize or reflow.
    const box = target.getBoundingClientRect();
    const { offsetLeft = 0, offsetTop = 0, width: w = innerWidth, height: h = innerHeight } = window.visualViewport || {};
    const width = Math.min(offsetLeft + w, box.right) - Math.max(offsetLeft, box.left);
    const height = Math.min(offsetTop + h, box.bottom) - Math.max(offsetTop, box.top);
    return width > 0 && height > 0 && width * height >= box.width * box.height * 0.5;
  }
  function watchRecap() {
    stopWatching();
    if (!canReport() || typeof IntersectionObserver !== 'function') return;
    const targets = new Map();
    function watch(target, name) {
      if (target && !reported.has(name)) targets.set(target, name);
    }
    if (!player.hidden) watch(el('film'), 'recap_opened');
    else if (!stage.hidden) {
      watch(stage.querySelector('.score'), 'recap_opened');
      watch(stage.querySelector('#deck canvas'), 'cards_seen');
      watch(stage.querySelector('[data-cloud="handoff"]'), 'cloud_cta_seen');
    }
    if (!targets.size) return;
    const observer = exposure = new IntersectionObserver(entries => {
      // Let the browser paint, then reconfirm the same screen and geometry.
      requestAnimationFrame(() => {
        if (observer !== exposure || !canReport()) return;
        for (const { target, isIntersecting, intersectionRatio } of entries) {
          if (!isIntersecting || intersectionRatio < 0.5 || !visibleNow(target)) continue;
          const name = targets.get(target);
          if (name === 'cards_seen') countAction('recap_opened');
          countAction(name);
          if (name === 'cloud_cta_seen' && data.cloud === 'offer') countAction('trial_offer_seen');
          observer.unobserve(target);
        }
        if ([...targets.values()].every(name => reported.has(name))) stopWatching();
      });
    }, { threshold: 0.5 });
    for (const target of targets.keys()) observer.observe(target);
    if (!stage.hidden && !motion.matches) {
      stage.addEventListener('animationend', recheckReveal);
      stage.addEventListener('animationcancel', recheckReveal);
    }
    expiry = setTimeout(stopWatching, expires - Date.now());
  }

  function present() {
    cancelAnimationFrame(frame);
    const focus = player.contains(document.activeElement);
    player.hidden = true;
    stage.hidden = false;
    watchRecap();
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
      countAction('film_finished');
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
    watchRecap();
    resume();
  }
  el('pause').onclick = () => {
    paused = !paused;
    el('pause').textContent = paused ? 'Resume' : 'Pause';
    resume();
  };
  el('skip').onclick = present;
  document.addEventListener('visibilitychange', () => { resume(); watchRecap(); });
  addEventListener('resize', () => {
    if (!player.hidden) paint();
    watchRecap();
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
    if (event.target.closest('.support-post')) countAction('support_x');
    if (event.target.closest('[data-cloud="handoff"]')) {
      countAction('cloud_clicked');
      if (data.cloud === 'offer') countAction('trial_offer_clicked');
    }
    if (event.target.closest('[data-cloud="decline"]')) {
      dismissed = true;
      el('story').querySelector('.carry').remove();
      watchRecap();
      const row = el('story').querySelector('.recap-actions');
      for (const item of row.children) item.classList.replace('secondary', 'primary');
      row.querySelector('button').focus({ preventScroll: true });
      return;
    }
    if (event.target.closest('[data-action=export]')) {
      openExport();
      countAction('picker_opened');
    }
  });

  function show(key, title, html) {
    dialog.dataset.panel = key;
    el('detailTitle').textContent = title;
    notes.innerHTML = html;
    if (!dialog.open) dialog.showModal();
    stopWatching();
    dialog.scrollTop = 0;
    el('detailTitle').focus({ preventScroll: true });
  }
  el('close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    notes.replaceChildren();
    delete dialog.dataset.panel;
    watchRecap();
  });
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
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
      'Share My Card',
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
    <p class="fine">Share sends only the image. Draft on X opens the caption above. Attach the saved PNG before posting.</p>`,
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
    note.id = 'share-note';
    note.className = 'fine';
    box.append(preview, actions, note);
    imageActions(preview, card + '-' + format, actions, note);
    captionForCard(project(v), card);
  }

  // Use the same public fields as the artwork. The link is always the public
  // landing page, never the private report, a referral or an account link.
  function captionForCard(view, kind) {
    const line = {
      identity: view.hasStyle
        ? 'I’m ' + view.hero.label + '. ' + plural(view.total, 'memory', 'memories') + ' in 2026. What did you build?'
        : 'My 2026 in code, remembered. What does your card say?',
      run: view.streak.length > 1
        ? 'My longest Claude-Mem streak was ' + plural(view.streak.length, 'day') + '. What was yours?'
        : 'My busiest day had ' + plural(view.peak.count, 'memory', 'memories') + '. What was yours?',
      year: plural(view.active, 'active day') + '. ' + plural(view.total, 'memory', 'memories') + '. One year with Claude-Mem. Can you beat that?',
    };
    const caption = document.createElement('p');
    caption.id = 'card-caption';
    const lead = view.sample ? 'What would your Claude-Mem Wrapped card say?'
      : line[kind];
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
    const box = el('suggested-caption');
    box.replaceChildren(caption, copy, status);
    if (!view.sample) {
      const draft = document.createElement('button');
      draft.className = 'quiet';
      draft.textContent = 'Draft on X ↗';
      draft.setAttribute('aria-describedby', caption.id);
      draft.onclick = () => {
        // Only an explicit click sends the visible public caption to X.
        window.open('https://x.com/intent/tweet?text=' + encodeURIComponent(caption.textContent),
          '_blank', 'noopener,noreferrer');
        countAction('x_draft_clicked');
      };
      box.insertBefore(draft, status);
    }
  }

  // Prepare the exact visible PNG before the click. Web Share and clipboard
  // writes must start inside the gesture, even when reduced motion skips the film.
  function imageActions(canvas, id, actions, note) {
    const link = document.createElement('a');
    link.className = 'action primary';
    link.textContent = 'Save PNG';
    link.download = 'Claude-Mem-2026-' + id + '.png';
    try {
      link.href = canvas.toDataURL('image/png');
      if (!link.href.startsWith('data:image/png;base64,')) throw Error('Missing PNG');
    } catch {
      note.textContent = 'This browser blocked PNG export. Try opening the file in a current browser.';
      return;
    }
    link.addEventListener('click', () => countAction('download_clicked'));
    actions.append(link);
    const copy = navigator.clipboard?.write && typeof ClipboardItem !== 'undefined';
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
    button.textContent = native ? 'Share image' : 'Copy my card';
    button.dataset.action = 'share';
    button.onclick = async () => {
      button.disabled = true;
      note.textContent = '';
      try {
        if (native) { await navigator.share(payload); countAction('share_completed'); }
        else {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': file })]);
          countAction('image_copied');
          note.textContent = 'Card copied. Paste it into a post or chat.';
        }
      } catch (error) {
        if (native && error?.name === 'AbortError') return;
        button.remove();
        link.className = 'action primary';
        link.focus({ preventScroll: true });
        note.textContent = (native ? 'Sharing' : 'Copying') + ' is unavailable. Use Save PNG to keep a local copy.';
      } finally {
        button.disabled = false;
      }
    };
    link.className = 'action quiet';
    actions.prepend(button);
  }
  notes.addEventListener('click', (event) => {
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
