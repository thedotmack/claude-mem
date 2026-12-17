// SPDX-License-Identifier: Apache-2.0

import type { Request } from 'express';

export function createLoopbackRequestMock(opts: {
  method?: string;
  body?: unknown;
  query?: Record<string, string>;
  params?: Record<string, string>;
  headers?: Record<string, string>;
  remoteAddress?: string;
} = {}): Request {
  const method = (opts.method ?? 'GET').toUpperCase();
  const reqHeaders: Record<string, string> = {
    host: '127.0.0.1:37777',
    ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
  };
  for (const [k, v] of Object.entries(opts.headers ?? {})) reqHeaders[k.toLowerCase()] = v;
  const getHeader = (name: string) => reqHeaders[name.toLowerCase()];
  const remoteAddress = opts.remoteAddress ?? '127.0.0.1';
  return {
    method,
    body: opts.body ?? {},
    query: opts.query ?? {},
    params: opts.params ?? {},
    headers: reqHeaders,
    get: getHeader,
    header: getHeader,
    is: (type: string) => (reqHeaders['content-type'] ?? '').toLowerCase().includes(type.toLowerCase()),
    ip: remoteAddress,
    socket: { remoteAddress },
  } as unknown as Request;
}
