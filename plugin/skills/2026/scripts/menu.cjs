'use strict';
const { emitKeypressEvents } = require('node:readline');

// Only the explicitly opened menu writes ANSI. Hook messages stay plain text.
function prompt(output, env = process.env) {
  const title = '✳ Claude-Mem Wrapped 2026';
  const plain = title + '\n/2026 + Enter  View recap\nEnter  Open thread on X\nEsc  Hide permanently\nCtrl+C  Close for now\n';
  if (!(output.columns >= 55) || env.NO_COLOR !== undefined || env.TERM === 'dumb' ||
      !/^(truecolor|24bit)$/.test(env.COLORTERM || '') && !output.hasColors?.(1 << 24)) return plain;

  const foil = ['246;189;227','172;240;255','188;184;255','255;240;183','172;255;219','247;194;226'];
  const colored = (text, color) => '\x1b[38;2;' + color + 'm' + text + '\x1b[0m';
  const shine = [...title].map((c,i) => colored(c,foil[Math.floor(i * foil.length / title.length)])).join('');
  return shine + '\n' +
    colored('/2026 + Enter', foil[1]) + '  View recap     ' + colored('Enter', '255;163;92') + '  Open thread on X\n' +
    'Esc  Hide permanently         Ctrl+C  Close for now\n';
}

// Only an explicitly invoked foreground command owns stdin. Never read a
// host's terminal from an event hook or attach to another process's TTY.
function menu(input = process.stdin, output = process.stdout) {
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== 'function') {
    throw Error('Open the Wrapped menu in an interactive terminal.');
  }
  const wasRaw = !!input.isRaw;
  return new Promise(resolve => {
    let typed = '';
    let pasted = false;
    function finish(choice) {
      input.off('keypress', key);
      input.setRawMode(wasRaw);
      input.pause();
      output.write('\x1b[?2004l\n');
      resolve(choice);
    }
    // Leave room to correct /2026 without buffering arbitrarily long input.
    const maxInput = 32;
    function key(ch, k = {}) {
      if (k.ctrl && (k.name === 'c' || k.name === 'd')) return finish('cancel');
      if (k.name === 'paste-start') { pasted = true; return; }
      if (k.name === 'paste-end') { pasted = false; return; }
      if (pasted || k.ctrl) return;
      if (k.name === 'escape' && k.sequence === '\x1b') return finish('dismiss');
      if (k.meta) return;
      if (k.name === 'return' || k.name === 'enter') {
        if (typed === '') return finish('thread');
        if (typed === '/2026') return finish('open');
        output.write('\nType /2026 or press Esc to hide Wrapped.\n> ' + typed);
      } else if (k.name === 'backspace' && typed) {
        typed = typed.slice(0, -1);
        output.write('\b \b');
      } else if (ch && !/[\x00-\x1f\x7f]/.test(ch) && typed.length < maxInput) {
        typed += ch;
        output.write(ch);
      }
    }
    emitKeypressEvents(input);
    input.setRawMode(true);
    input.on('keypress', key);
    output.write(prompt(output) + '\x1b[?2004h> ');
    input.resume();
  });
}
module.exports = { menu, prompt };
