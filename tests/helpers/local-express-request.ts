import type { Request } from 'express';

/** A direct loopback request for tests that call the Express handler without a server. */
export function localExpressRequest(fields: Pick<Partial<Request>, 'body' | 'path' | 'params' | 'query' | 'headers'>): Request {
  const headers: Request['headers'] = { host: '127.0.0.1:37777', ...fields.headers };
  return {
    ...fields,
    headers,
    header: (name: string) => headers[name.toLowerCase()],
    socket: { remoteAddress: '127.0.0.1' },
  } as Request;
}
