// Safari's engine, as Playwright builds it.
import { webkit } from 'playwright';
const out = process.argv[2], b = await webkit.launch(), p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); p.on('pageerror', e => console.log('webkit error', e.message));
await p.goto(`http://localhost:${process.env.CLAUDE_MEM_WORKER_PORT}/me`); await p.waitForTimeout(3000); console.log('webkit', b.version());
await p.click('[data-f="s-missing-sock"]'); await p.waitForTimeout(1200); await p.screenshot({ path: `${out}/webkit-1-card.png` });
await p.click('[data-v="own-film"]'); for (let i = 0; i < 3; i++) { await p.waitForTimeout(3000); console.log('webkit', await p.evaluate(() => { const v = document.querySelector('.screen video'); return v ? JSON.stringify({ at: v.currentTime, paused: v.paused, length: v.duration, w: v.videoWidth, state: v.readyState, error: v.error?.message }) : document.querySelector('.stage').innerText; })); await p.screenshot({ path: `${out}/webkit-2-film-${i}.png` }); }
await b.close();
