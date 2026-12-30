import { expect, it } from 'bun:test';
import { render } from '../integrations/teambrain-emails/render.mjs';
import messages from '../integrations/teambrain-emails/messages.json';

const fields = {
  workspace_name: 'Design & <Research>',
  inviter_name: 'Alex "Kim"',
  invited_email: 'jordan+qa@example.com',
  expires_at: 'January 12 at 5 PM PST',
  invite_url: 'https://cmem.ai/teambrain/join?team=demo&view=join#invite=example',
  setup_url: 'https://cmem.ai/teambrain/app?step=setup',
  sharing_url: 'https://cmem.ai/teambrain/app?view=sharing',
  feed_url: 'https://cmem.ai/teambrain/app?view=feed',
};

for (const message of messages) {
  it(`renders ${message.name} with matching links, inline artwork and a plain-text fallback`, () => {
    const { subject, html, text, attachments } = render(message.name, fields);
    const key = message.variables.find(key => key.endsWith('_url')) as keyof typeof fields;
    expect(html).toContain(`href="${fields[key].replaceAll('&', '&amp;')}"`);
    expect(text).toContain(fields[key]);
    expect(subject).toContain(fields.workspace_name);
    expect(html).toContain('Design &amp; &lt;Research&gt;');
    expect(html).toContain(message.preheader);
    expect(subject + html + text).not.toMatch(/{{|}}|free trial|30 days|<script|data:image/i);
    expect(attachments).toHaveLength(2);
    expect([...html.matchAll(/src="cid:([^"]+)"/g)].map(match => match[1]))
      .toEqual(attachments.map(attachment => attachment.cid));
    for (const attachment of attachments) {
      expect(attachment.contentDisposition).toBe('inline');
      expect(attachment.contentType).toBe('image/png');
      expect(attachment.content.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    }
    if (message.name !== '01-invitation') {
      expect(html + text).not.toContain(fields.invited_email);
      expect(html + text).not.toContain('#invite=');
    }
  });
}

it('keeps the invite fragment out of the subject and escapes HTML exactly once', () => {
  const { subject, html, text } = render('01-invitation', fields);
  expect(subject).not.toContain('#invite=');
  expect(html).toContain('Alex &quot;Kim&quot;');
  expect(text).toContain(fields.inviter_name);
  expect(text).toContain(fields.invited_email);
  expect(text).toContain(fields.expires_at);
  expect(html).not.toContain('&amp;amp;');
});

it('rejects missing or unsafe inputs before rendering', () => {
  expect(() => render('unknown', fields)).toThrow();
  expect(() => render('01-invitation', { ...fields, expires_at: '' })).toThrow();
  expect(() => render('02-connect', { ...fields, workspace_name: 'Team\r\nBcc: other' })).toThrow();
  for (const invite_url of ['https://cmem.ai.example.org/', 'http://cmem.ai/', 'https://user@cmem.ai/',
    'javascript:void(0)', 'https:cmem.ai', 'https://invalid host']) {
    expect(() => render('01-invitation', { ...fields, invite_url })).toThrow();
  }
});

it('uses the configured HTTPS origins only', () => {
  const values = { ...fields, feed_url: 'https://team.example.org/feed' };
  expect(() => render('04-question', values)).toThrow();
  expect(render('04-question', values, ['https://team.example.org']).text).toContain(values.feed_url);
});
