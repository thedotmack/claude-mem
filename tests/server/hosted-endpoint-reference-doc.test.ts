import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { DisabledServerQueueManager } from '../../src/server/runtime/types.js';
import { ServerV1PostgresRoutes } from '../../src/server/routes/v1/ServerV1PostgresRoutes.js';

it('lists the /v1 routes the hosted server answers, and no others', () => {
  const registered = new Set(['GET /v1/info']); // ServerService registers this one itself.
  const record = (method: string) => (path: string) => registered.add(`${method} ${path}`);
  new ServerV1PostgresRoutes({
    pool: {} as never, queueManager: new DisabledServerQueueManager('disabled'), authMode: 'api-key',
  }).setupRoutes({
    use() {}, get: record('GET'), post: record('POST'), patch: record('PATCH'), put: record('PUT'), delete: record('DELETE'),
  } as never);

  const docs = readFileSync(new URL('../../docs/public/hosted-server.mdx', import.meta.url), 'utf8');
  const reference = docs.split('## Endpoint reference')[1].split('```')[1];
  const documented = [...reference.matchAll(/^(\w+) +(\/v1\/[^\s?]+)/gm)]
    .flatMap(([, method, path]) => method === 'ALL' ? [`GET ${path}`, `POST ${path}`] : [`${method} ${path}`]);

  expect(documented.sort()).toEqual([...registered].sort());
});
