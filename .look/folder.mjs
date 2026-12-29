// A folder of its own from the public example, with one made-up story that has a film.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import menu from '../plugin/ui/personal-ai/menu.json';
import { parts, writeChoices } from '../plugin/ui/personal-ai/core.mjs';
const dir = process.env.CLAUDE_MEM_PERSONAL_AI_DIR, from = 'plugin/ui/personal-ai/example';
mkdirSync(dir, { recursive: true });
for (const name of ['me.md', 'looks.json', 'pictures']) cpSync(`${from}/${name}`, `${dir}/${name}`, { recursive: true });
const sock = { id: 'missing-sock', title: 'The missing sock', cover: 'wool sock', deep: '#3a0d2c', pop: '#ffb03a', people: [], cards: [
  { when: 'Winter 2011', look: 'laundry basket', text: 'Every week, one sock went missing.' }, { when: 'Three years later', look: 'wool sock', text: 'Then a letter came.' }] };
writeFileSync(`${dir}/stories.json`, JSON.stringify([sock, ...JSON.parse(readFileSync(`${from}/stories.json`, 'utf8'))], null, 1));
writeFileSync(`${dir}/.gitignore`, 'me.md\npage.json\n');
writeFileSync(`${dir}/choices.md`, writeChoices('', menu, { parts: Object.fromEntries(parts(menu).map(p => [p.name, 'yes'])) }));
// The film is the guide's own example, its two scenes ten times over.
const one = readFileSync('plugin/skills/me/film.md', 'utf8').match(/```js\n([\s\S]*?)```/)[1].replace(/^export default/m, 'const guide =').replace(/^\/\/ No imports.*$/m, '').replace(/export default/g, '');
mkdirSync(`${dir}/films/missing-sock`, { recursive: true });
writeFileSync(`${dir}/films/missing-sock/film.mjs`, `${one}
export default async k => { const f = await guide(k), scenes = []; for (let i = 0; i < 14; i++) for (const s of f.scenes) scenes.push({ ...s, id: i ? s.id + i : s.id }); return { ...f, scenes }; };\n`);
