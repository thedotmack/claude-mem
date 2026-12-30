// Server-side only. Sender, recipients and membership checks belong to the host.
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url));
const messages = JSON.parse(read('messages.json').toString());
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function validateLink(value, allowedOrigins) {
  // Check the origin but preserve the original invite query and fragment.
  // Do not include a sensitive invite URL in a validation error.
  if (!/^https:\/\//i.test(value) || /[\s\\]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && allowedOrigins.includes(url.origin);
}

export function render(name, values, allowedOrigins = ['https://cmem.ai']) {
  const message = messages.find(item => item.name === name);
  if (!message) throw new Error('Unknown TeamBrain email');

  const fields = new Map();
  for (const key of message.variables) {
    const value = values[key];
    if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error('Missing or invalid field ' + key);
    }
    if (key.endsWith('_url') && !validateLink(value, allowedOrigins)) {
      throw new Error('Expected an approved HTTPS destination for ' + key);
    }
    fields.set(key, value);
  }

  function fill(template, html = false) {
    return template.replace(/{{([a-z_]+)}}/g, (_, key) => {
      if (!fields.has(key)) throw new Error('Unknown field ' + key);
      const value = fields.get(key);
      return html ? value.replace(/[&<>"']/g, c => entities[c]) : value;
    });
  }

  return {
    subject: fill(message.subject),
    html: fill(read(message.html).toString(), true),
    text: fill(read(message.text).toString()),
    attachments: message.attachments.map(({ path, ...attachment }) => ({
      ...attachment,
      contentDisposition: 'inline',
      content: read(path),
    })),
  };
}
