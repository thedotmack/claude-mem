// Render one standalone browser example to stdout. Never read live workspace data.
import { render } from './render.mjs';

const { html, attachments } = render(process.argv[2] ?? '01-invitation', {
  workspace_name: 'Northstar',
  inviter_name: 'Alex Morgan',
  invited_email: 'jordan@example.com',
  expires_at: 'January 12, 2027 at 5 PM PST',
  invite_url: 'https://example.invalid/review',
  setup_url: 'https://example.invalid/setup',
  sharing_url: 'https://example.invalid/sharing',
  feed_url: 'https://example.invalid/feed',
}, ['https://example.invalid']);

let preview = html;
for (const { cid, contentType, content } of attachments) {
  preview = preview.replaceAll('cid:' + cid, 'data:' + contentType + ';base64,' + content.toString('base64'));
}
process.stdout.write(preview);
