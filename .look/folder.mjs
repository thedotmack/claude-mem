// A folder of its own from the public example, with every part open.
import { cpSync, writeFileSync } from 'node:fs';
import menu from '../plugin/ui/personal-ai/menu.json';
import { parts, writeChoices } from '../plugin/ui/personal-ai/core.mjs';
const dir = process.env.CLAUDE_MEM_PERSONAL_AI_DIR, from = 'plugin/ui/personal-ai/example';
for (const name of ['me.md', 'stories.json', 'looks.json', 'pictures']) cpSync(`${from}/${name}`, `${dir}/${name}`, { recursive: true });
writeFileSync(`${dir}/.gitignore`, 'me.md\npage.json\n');
writeFileSync(`${dir}/choices.md`, writeChoices('', menu, { parts: Object.fromEntries(parts(menu).map(p => [p.name, 'yes'])) }));
