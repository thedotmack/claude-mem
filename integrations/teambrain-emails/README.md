# TeamBrain onboarding emails

Four responsive HTML messages with matching plain text and inline PNGs. This folder is a standalone server-side integration. The host owns the sender, delivery, invitation lifecycle and authorization checks. The CLI and worker do not send mail.

## Preview a message

Run from this directory with Node 20 or later. Open the resulting HTML in a browser. The demo uses fictional data and inert primary links.

```sh
node preview.mjs 01-invitation > invitation.html
```

| Message | Suggested trigger | Required link |
| --- | --- | --- |
| `01-invitation` | A pending invitation with a known expiration | `invite_url` |
| `02-connect` | The member accepted an included seat and still needs to connect a computer | `setup_url` |
| `03-folders` | A connected member needs to review sharing | `sharing_url` |
| `04-question` | The member has a verified workspace agent connection and readable notes | `feed_url` |

Check current membership, seat benefits and the specific workspace before sending. Skip obsolete steps and deduplicate retries. Only send the setup copy when the host supports the sharing choices described. The last message is optional.

## Render for a mail provider

Pass unescaped strings from the application. Use an explicit time zone for the expiration. Supply the original invitation URL, including the fragment, and disable click tracking or rewriting for that link. Only use trusted server-generated URLs. The default allowed origin is `https://cmem.ai`. For another host, pass an array of exact HTTPS origins from trusted configuration as the third argument.

```js
import { render } from './render.mjs';

const message = render('01-invitation', {
  workspace_name: workspace.name,
  inviter_name: inviter.displayName,
  invited_email: invitation.email,
  expires_at: formattedExpiry,
  invite_url: invitation.url,
});
```

Use the returned `subject`, `text`, `html` and `attachments` with your sender. Attach each PNG inline with its supplied Content-ID. Only the browser preview uses data URLs. Do not log the rendered invitation or send it to anyone except the invited address.

[The manifest](messages.json) lists template paths, subjects, preheaders, fields and attachments. Keep the copy in HTML and plain text in sync. Run `bun test ./tests/teambrain-emails.test.ts` from the repository root. Test the final MIME message in the target mail clients before enabling delivery.

The artwork comes from [TeamBrain](https://cmem.ai/teambrain). The PNGs are format conversions of the launch [mark](https://cmem.ai/assets/teambrain/launch/mark.webp), [invitation](https://cmem.ai/assets/teambrain/launch/11-mobile.webp), [connection](https://cmem.ai/assets/teambrain/launch/07-mobile.webp), [folders](https://cmem.ai/assets/teambrain/launch/08-mobile.webp) and [paper plane](https://cmem.ai/assets/teambrain/launch/09-mobile.webp).
