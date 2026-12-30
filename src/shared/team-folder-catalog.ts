import { z } from 'zod';

export const starterFolders = [
  ['decisions', 'Decisions', 'decided,approved,agreed,decision'],
  ['product', 'Product', 'roadmap,feature,prototype,ux,design'],
  ['engineering', 'Engineering', 'bug,fix,tests,build,code,api,refactor'],
  ['customers', 'Customers', 'customer,customers,feedback,support,renewal'],
  ['growth', 'Growth', 'campaign,conversion,leads,marketing,sales,seo'],
  ['operations', 'Operations', 'operations,hiring,budget,procurement,runbook'],
].map(([id, name, terms]) => ({ id, name, terms: terms.split(',') }));

const label = z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}][\p{L}\p{N} +&.-]*$/u);
export const folderCatalogSchema = z.object({
  revision: z.number().int().nonnegative().safe(),
  folders: z.array(z.object({
    id: z.string().regex(/^[a-z0-9]{1,32}$/),
    name: label,
    terms: z.array(label).max(20),
  }).strict()).min(1).max(24),
}).strict().refine(({ folders }) =>
  new Set(folders.map(f => f.id)).size === folders.length &&
  new Set(folders.map(f => f.name.toLowerCase())).size === folders.length,
  'Folder names and IDs must be unique');

export type FolderCatalog = z.infer<typeof folderCatalogSchema>;
