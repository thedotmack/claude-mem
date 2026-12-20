import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

async function post(url, payload, headers = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw Error('Request failed');
  return response.json();
}

function worker(env, path, body) {
  const port = Number(env.CLAUDE_MEM_WORKER_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid worker port');
  const token = env.CLAUDE_MEM_LOCAL_API_TOKEN;
  return post('http://127.0.0.1:' + port + path, body, token ? { 'X-Claude-Mem-Token': token } : {});
}

async function recall(env) {
  const project = env.CM_PROJECT;
  const id = Number(env.CM_NOTE_ID);
  if (!project || !/^[\w.-]+$/.test(project) || !Number.isSafeInteger(id) || id < 1) {
    throw Error('Select a project and note');
  }
  const rows = await worker(env, '/api/observations/batch', { ids: [id], project, projects: [project] });
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id !== id || rows[0].project !== project) {
    throw Error('Unexpected observation');
  }
  const text = rows[0].narrative;
  if (typeof text !== 'string' || !text.trim() || text.length > 500 || /<\/?private\b/i.test(text)) {
    throw Error('Select a short public note');
  }
  return text;
}

export async function run(env, action) {
  const text = await recall(env);
  if (action === 'preview') return { text };
  if (action === 'send') {
    if (text !== env.APPROVED_TEXT) throw Error('Review the exact note first');
    const hook = env.ZAPIER_HOOK_URL;
    if (!/^https:\/\/hooks\.zapier\.com\/hooks\/catch\/\d+\/[\w-]+\/?$/.test(hook)) {
      throw Error('Expected a Zapier Catch Hook');
    }
    const reply = await post(hook, { handoff: text });
    if (reply?.status !== 'success') throw Error('Unconfirmed delivery');
    return { accepted: true };
  }
  const update = env.REVIEW_RESULT?.trim();
  if (action !== 'save' || !update || /<\/?private\b/i.test(update)) throw Error('Expected a public review');
  const project = env.CM_PROJECT;
  const id = Number(env.CM_NOTE_ID);
  const sourceFingerprint = createHash('sha256')
    .update(JSON.stringify(['zapier', project, id, update])).digest('hex');
  const receipt = await worker(env, '/api/memory/save', {
    project, title: 'Zap review of #' + id, text: update,
    metadata: { platformSource: 'zapier', sourceFingerprint },
  });
  if (receipt?.success !== true || receipt.project !== project ||
      !Number.isSafeInteger(receipt.id) || receipt.id < 1) throw Error('Save unconfirmed');
  return { saved: receipt.id };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await run(process.env, process.argv[2])));
  } catch {
    console.error('Operation unconfirmed. Check the selection, approval and service settings before retrying.');
    process.exitCode = 1;
  }
}
