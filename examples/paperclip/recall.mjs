import { pathToFileURL } from 'node:url';

function port(value) {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error('Invalid local port');
  }
  return Number(value);
}

async function read(service, url, body) {
  let response;
  try {
    response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      ...(body && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    });
    if (response.ok) return await response.json();
  } catch {
    // Do not expose response bodies or transport details in diagnostics.
    throw new Error(service + ' request failed');
  }
  throw new Error(service + ' request failed HTTP ' + response.status);
}

export async function recall([company, issueId, project, observationId], env = process.env) {
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  const id = Number(observationId);
  if (!uuid.test(company) || !uuid.test(issueId) || !project?.trim() ||
      !/^[1-9]\d*$/.test(observationId) || !Number.isSafeInteger(id)) {
    throw new Error('Expected company UUID, issue UUID, Claude-Mem project and positive observation ID');
  }

  const board = port(env.PAPERCLIP_PORT ?? '3100');
  // The worker's default port is per user: 37700 + uid % 100. Windows has no uid,
  // and the worker derives its port from the data folder, so it must be given.
  if (!env.CLAUDE_MEM_WORKER_PORT && !process.getuid) throw new Error('Set CLAUDE_MEM_WORKER_PORT to the worker port');
  const worker = port(env.CLAUDE_MEM_WORKER_PORT || String(37700 + process.getuid() % 100));
  const issue = await read('Paperclip', 'http://127.0.0.1:' + board + '/api/issues/' + issueId);
  if (issue?.id !== issueId || issue.companyId !== company || typeof issue.identifier !== 'string' || !issue.identifier) {
    throw new Error('Paperclip issue or company mismatch');
  }

  const rows = await read('Claude-Mem', 'http://127.0.0.1:' + worker + '/api/observations/batch',
    { ids: [id], project });
  const note = Array.isArray(rows) && rows.length === 1 && rows[0];
  if (note?.id !== id || note.project !== project || note.title !== 'Paperclip ' + issueId ||
      typeof note.narrative !== 'string' || !note.narrative.trim()) {
    throw new Error('No matching handoff for this issue and project');
  }
  return { issue: issue.identifier, observationId: id, handoff: note.narrative };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await recall(process.argv.slice(2))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
