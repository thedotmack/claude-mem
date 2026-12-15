import { posix } from 'node:path';
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { MediaError } from '../../shared/media-contract.js';
import { safePackageName } from './library-archive.js';

const RESOURCE_LIMIT = 128;

/** Input and returned paths are relative to the authorized publication root. No filesystem or URL resolution. */
export function libraryResourceNames(bytes: Uint8Array, name: string): string[] {
  const ext = posix.extname(name).toLowerCase();
  if (!['.html', '.htm', '.svg', '.css', '.md', '.markdown'].includes(ext)) return [];
  if (bytes.length > 4 * 1024 * 1024) throw new MediaError('source_too_large');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const refs = new Set<string>();
  const add = (url: string) => {
    const path = url.trim().split(/[?#]/, 1)[0];
    if (!path || /^data:/i.test(path)) return;
    const decoded = decodeURIComponent(path);
    if (/^[a-z]+:|^\/|\\/i.test(decoded)) throw new MediaError('unsupported_source');
    const child = posix.join(posix.dirname(name), decoded);
    if (!safePackageName(child)) throw new MediaError('unsupported_source');
    refs.add(child);
    if (refs.size > RESOURCE_LIMIT) throw new MediaError('source_too_large');
  };
  const css = (style: string) => {
    // Escaped CSS identifiers and computed image URLs require a browser to resolve.
    // Keep these origin-only rather than producing an incomplete offline package.
    if (/\\|image-set\s*\(/i.test(style)) throw new MediaError('unsupported_source');
    const plain = style.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of plain.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")\s]+))\s*\)|@import\s+["']([^"']+)["']/gi)) {
      add(match[1] ?? match[2] ?? match[3] ?? match[4]);
    }
  };
  const html = (markup: string) => {
    const nodes: DefaultTreeAdapterTypes.Node[] = [parseFragment(markup)];
    while (nodes.length) {
      const node = nodes.pop()!;
      if ('childNodes' in node) for (const child of node.childNodes) nodes.push(child);
      if (!('tagName' in node)) continue;
      const attrs = new Map(node.attrs.map(attr => [attr.name, attr.value]));
      if (node.tagName === 'base' && attrs.has('href')) throw new MediaError('unsupported_source');
      if (node.tagName === 'template' && 'content' in node) nodes.push((node as DefaultTreeAdapterTypes.Template).content);
      if (node.tagName === 'style') for (const child of node.childNodes) if ('value' in child) css(child.value);
      if (attrs.has('style')) css(attrs.get('style')!);
      for (const key of ['src', 'poster', 'background']) if (attrs.has(key)) add(attrs.get(key)!);
      if (node.tagName === 'object' && attrs.has('data')) add(attrs.get('data')!);
      const linkedResource = node.tagName === 'link' && /(?:^|\s)(?:stylesheet|icon|preload|modulepreload|manifest)(?:$|\s)/i.test(attrs.get('rel') ?? '');
      if ((linkedResource || ['use', 'image'].includes(node.tagName)) && attrs.has('href')) add(attrs.get('href')!);
      if (attrs.has('srcdoc')) throw new MediaError('unsupported_source');
      for (const item of (attrs.get('srcset') ?? '').split(',')) if (item.trim()) add(item.trim().split(/\s+/)[0]);
    }
  };
  if (ext === '.css') css(text);
  else if (ext === '.md' || ext === '.markdown') {
    const document = unified().use(remarkParse).parse(text);
    type MarkdownNode = typeof document | typeof document.children[number];
    const nodes: MarkdownNode[] = [document];
    const definitions = new Map<string, string>();
    const needed = new Set<string>();
    while (nodes.length) {
      const node = nodes.pop()!;
      if ('children' in node) for (const child of node.children) nodes.push(child as MarkdownNode);
      if (node.type === 'html') html(node.value);
      if (node.type === 'image') add(node.url);
      if (node.type === 'imageReference') needed.add(node.identifier);
      if (node.type === 'definition') definitions.set(node.identifier, node.url);
    }
    for (const id of needed) {
      const url = definitions.get(id);
      if (!url) throw new MediaError('unsupported_source');
      add(url);
    }
  } else html(text);
  return [...refs];
}

/** Include exactly the referenced authorized snapshots. Surplus caller-supplied resources never leave the producer. */
export function publicationFiles(name: string, source: Buffer, resources?: ReadonlyMap<string, Uint8Array>) {
  const files = new Map<string, Uint8Array>([[name, source]]);
  let total = source.length;
  for (const [path, data] of files) {
    for (const ref of libraryResourceNames(data, path)) {
      if (files.has(ref)) continue;
      const bytes = resources?.get(ref);
      if (!bytes) throw new MediaError('unsupported_source');
      total += bytes.length;
      if (files.size > RESOURCE_LIMIT || total > 32 * 1024 * 1024) throw new MediaError('source_too_large');
      files.set(ref, bytes);
    }
  }
  return files;
}
