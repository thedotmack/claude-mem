// `npx claude-mem me hide`. The ledger needs Bun, and that command runs in Node.
import announcements from './announcement.cjs';
import profile from './profile.cjs';

try {
  if (announcements.personalAi.stop(profile.dataDir()) === undefined) process.exitCode = 1;
} catch { process.exitCode = 1; }
