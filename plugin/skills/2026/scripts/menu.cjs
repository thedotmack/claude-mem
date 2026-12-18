'use strict';
const { emitKeypressEvents } = require('node:readline');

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
    output.write('✳ Claude-Mem Wrapped 2026\nEnter  Open thread on X   /2026 + Enter  Your recap   Esc  Hide permanently\nCtrl+C  Close for now\n\x1b[?2004h> ');
    input.resume();
  });
}
module.exports = { menu };
