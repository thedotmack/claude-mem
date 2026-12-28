import { isAntigravityHookPlatform } from '../../shared/platform-source.js';
import type { PlatformAdapter } from '../types.js';
import { antigravityCliAdapter } from './antigravity-cli.js';
import { atomcodeAdapter } from './atomcode.js';
import { claudeCodeAdapter } from './claude-code.js';
import { codexAdapter } from './codex.js';
import { cursorAdapter } from './cursor.js';
import { devinAdapter } from './devin.js';
import { geminiAdapter } from './gemini.js';
import { kimiAdapter } from './kimi.js';
import { kiroAdapter } from './kiro.js';
import { mcodeAdapter } from './mcode.js';
import { museCodeAdapter } from './muse-code.js';
import { rawAdapter } from './raw.js';
import { windsurfAdapter } from './windsurf.js';
import { zcodeAdapter } from './zcode.js';

export function getPlatformAdapter(platform: string): PlatformAdapter {
  if (isAntigravityHookPlatform(platform)) return antigravityCliAdapter;
  switch (platform) {
    case 'claude':
    case 'claude-code': return claudeCodeAdapter;
    case 'codex': return codexAdapter;
    case 'cursor': return cursorAdapter;
    case 'devin': return devinAdapter;
    case 'gemini': return geminiAdapter;
    case 'kimi': return kimiAdapter;
    case 'kiro': return kiroAdapter;
    case 'mcode': return mcodeAdapter;
    case 'muse-code': return museCodeAdapter;
    case 'windsurf': return windsurfAdapter;
    case 'zcode': return zcodeAdapter;
    case 'atomcode': return atomcodeAdapter;
    case 'raw': return rawAdapter;
    default: return rawAdapter;
  }
}

export { antigravityCliAdapter, atomcodeAdapter, claudeCodeAdapter, codexAdapter, cursorAdapter, devinAdapter, kimiAdapter, kiroAdapter, mcodeAdapter, museCodeAdapter, rawAdapter, windsurfAdapter, zcodeAdapter };
