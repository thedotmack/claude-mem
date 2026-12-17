/**
 * True when `url` is an http(s) URL we are willing to hand to an OS opener.
 *
 * The installer only ever opens pages it printed for the user, but the value
 * can come from a server response or a redirect. Restricting the scheme keeps
 * `javascript:`, `file:`, and `data:` URLs out of the platform opener, and the
 * callers pass the result as a single argv entry so the URL is never re-parsed
 * as a shell command.
 */
export function isSafeBrowserUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * The OS command that opens `url` in the default browser, or null for a URL
 * `isSafeBrowserUrl` refuses. Every opener gets the URL as one argv entry, so
 * no shell re-parses it and an `&` in a query cannot start a second command.
 *
 * Windows uses url.dll's FileProtocolHandler, which hands the URL to the
 * registered http(s) handler. Do not use `explorer.exe <url>`: from v17.1.1
 * it failed to bring Windows users to the sign-in link
 * (`/login?next=<encoded path>`). Windows arrivals on that page fell about
 * 80% within hours of the release while macOS held, and Windows installer
 * sign-ins went from 48% to 14% completed. Do not go back to
 * `cmd /c start "" <url>` either: cmd re-parses the URL, and `&` in the
 * query splits the command.
 */
export function browserOpenCommand(
  url: string,
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } | null {
  if (!isSafeBrowserUrl(url)) return null;
  if (platform === 'darwin') return { command: 'open', args: [url] };
  if (platform === 'win32') return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
  return { command: 'xdg-open', args: [url] };
}
