# Proposal for connection status on cmem.ai/connect

When the same app appears twice, the connection date and last use can help
identify each entry. Neither tells you whether the app still has access.
Show **Disconnected** beside the app name when CMEM knows that connection
has ended. Keep the history visible so people can tell the entries apart.

## Example after reconnecting

| App | Access | Connected on | Last used | Action |
| --- | --- | --- | --- | --- |
| ChatGPT | Authorized | Dec 19 | 1 min ago | Revoke |
| ChatGPT | Disconnected | Dec 11 | 3 min ago | — |
| Cursor | Authorized | Dec 11 | Not used recently | Revoke |

Use text that a screen reader can announce with the app name. Keep the
status visible on narrow screens without requiring a hover or relying on color.

## How to decide what to show

Use the hosted service's state for each individual authorization. An app can
have multiple valid connections. A new sign-in alone doesn't end an older one.

- **Disconnected** means CMEM has confirmed access ended, for example after
  revocation or final expiry with no usable refresh path.
- **Authorized** means the grant is valid. The app may be closed or idle.
- **Status unknown** means CMEM can't verify access. Keep the existing
  revoke option available if the grant can still be revoked.

A client may forget its credentials without telling CMEM. In that case the
service can only report the authorization it knows about. Never infer a
disconnect from silence, an expired short-lived access token alone, or a
failed status request.

## Checks for the hosted page

1. Authorize two instances of the same app in a test account. Revoke one.
   After confirmation and reload, only that row should say Disconnected.
   The other instance should still be able to recall a test memory.
2. Leave a valid grant unused and refresh a short-lived token. Neither
   event should mark the connection Disconnected.
3. Simulate a failed status lookup. Verify Status unknown, then restore
   the lookup and verify the correct label returns.
4. Reconnect with a new grant. Verify the old disconnected row keeps its
   original dates and the new row has its own Revoke action.
