
import { open, readdir } from "node:fs/promises";
import { basename, extname, join, normalize, relative } from "node:path";
import { parseFilesBatch, formatFoldedView, qualifySymbolName, matchScore, docCommentSummary, type FoldedFile } from "./parser.js";
import { detectLanguage } from "./language-map.js";
import { logger } from "../../utils/logger.js";
import { foldCase } from "../../shared/fold-case.js";

const CODE_EXTENSIONS = new Set([
  ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts",
  ".py", ".pyw", ".pyi",
  ".go",
  ".rs",
  ".rb", ".rake", ".gemspec", ".podspec",
  ".java",
  ".cs",
  ".cpp", ".cc", ".cxx", ".c", ".h", ".hpp", ".hh", ".hxx",
  ".inl", ".ipp", ".tpp", ".ino",
  ".swift",
  ".kt", ".kts",
  ".php",
  ".vue", ".svelte",
  ".lua",
  ".scala", ".sc", ".sbt",
  ".sh", ".bash", ".zsh",
  ".hs",
  ".zig",
  ".css", ".scss",
  ".toml",
  ".yml", ".yaml",
  ".sql",
  ".pas", ".dpr", ".dpk", ".lpr", ".pp",
  ".md", ".markdown", ".mdx",
]);

const IGNORE_DIRS = new Set([
  "node_modules", ".git", "dist", "build", ".next", "__pycache__",
  ".venv", "venv", "env", ".env", "target", "vendor",
  ".cache", ".turbo", "coverage", ".nyc_output",
  ".claude", ".smart-file-read",
]);

const MAX_FILE_SIZE = 512 * 1024; 

// Languages whose source spells an owner with `::` (`Store::reset`).
const SCOPE_SEPARATOR_LANGUAGES = new Set(["cpp", "rust", "php"]);

export interface SearchResult {
  foldedFiles: FoldedFile[];
  matchingSymbols: SymbolMatch[];
  matchingFiles: FileMatch[];
  /** Matches before maxResults cut the two lists above. */
  totalSymbolMatches: number;
  totalFileMatches: number;
  totalFilesScanned: number;
  totalSymbolsFound: number;
  tokenEstimate: number;
}

/** A file whose path contains every query part but none of whose symbols are shown. */
export interface FileMatch {
  filePath: string;
  language: string;
  totalLines: number;
  foldedTokenEstimate: number;
}

export interface SymbolMatch {
  filePath: string;
  symbolName: string;
  kind: string;
  signature: string;
  jsdoc?: string;
  lineStart: number;
  lineEnd: number;
  matchReason: string; 
}

async function* walkDir(dir: string, rootDir: string, maxDepth: number = 20): AsyncGenerator<string> {
  if (maxDepth <= 0) return;

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    logger.debug('WORKER', `walkDir: failed to read directory ${dir}`, undefined, error instanceof Error ? error : undefined);
    return;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".") && entry.name !== ".") continue;
    if (IGNORE_DIRS.has(entry.name)) continue;

    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      yield* walkDir(fullPath, rootDir, maxDepth - 1);
    } else if (entry.isFile()) {
      const ext = entry.name.slice(entry.name.lastIndexOf("."));
      if (CODE_EXTENSIONS.has(ext.toLowerCase())) {
        yield fullPath;
      }
    }
  }
}

async function safeReadFile(filePath: string): Promise<string | null> {
  try {
    const file = await open(filePath, "r");
    try {
      const stats = await file.stat();
      if (!stats.isFile() || stats.size > MAX_FILE_SIZE || stats.size === 0) return null;

      // Metadata is only an early rejection: generated sources can grow while
      // being searched. Read at most one byte over the limit from this same
      // handle, then decode once so UTF-8 split across reads remains intact.
      const chunks: Buffer[] = [];
      let bytes = 0;
      while (bytes <= MAX_FILE_SIZE) {
        const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, MAX_FILE_SIZE + 1 - bytes));
        const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
        if (bytesRead === 0) break;
        bytes += bytesRead;
        if (bytes > MAX_FILE_SIZE) return null;
        chunks.push(chunk.subarray(0, bytesRead));
      }
      const content = Buffer.concat(chunks, bytes).toString("utf8");
      if (content.slice(0, 1000).includes("\0")) return null;
      return content;
    } finally {
      await file.close();
    }
  } catch (error) {
    logger.debug('WORKER', `safeReadFile: failed to read ${filePath}`, undefined, error instanceof Error ? error : undefined);
    return null;
  }
}

// macOS can store a name decomposed: é as e plus an accent, 회 as separate letters.
// A query has whole characters, so look for it in that spelling too. The stored one
// stays, because "cafe" is found in a decomposed "café" only there.
function pathIncludes(path: string, text: string): boolean {
  return path.toLowerCase().includes(text) || foldCase(path).includes(foldCase(text));
}

// `*.ts` and `src/**/*.{ts,tsx}` in place of part of a path. As with a plain
// filter, the pattern may start at any directory; it ends where the path ends.
// Brackets stay literal: `app/[id]/*.tsx` names a folder.
function globPattern(glob: string): RegExp {
  let braces = 0;
  const source = glob.replace(/^\.?\//, '').replace(/\*\*\/|\*\*|[*?{},]|[.+^$()|[\]\\]/g, token => {
    if (token === '**/') return '(?:.*/)?';
    if (token === '**') return '.*';
    if (token === '*') return '[^/]*';
    if (token === '?') return '[^/]';
    if (token === '{' && ++braces) return '(?:';
    if (token === '}' && braces) { braces--; return ')'; }
    if (token === ',') return braces ? '|' : ',';
    return `\\${token}`;
  });
  return new RegExp(`(?:^|/)${source}${')'.repeat(braces)}$`, 'u');
}

function globFilter(filePattern: string): (relPath: string) => boolean {
  const glob = filePattern.toLowerCase().replaceAll('\\', '/');
  const [stored, folded] = [globPattern(glob), globPattern(foldCase(glob))];
  return relPath => {
    const path = relPath.replaceAll('\\', '/');
    return stored.test(path.toLowerCase()) || folded.test(foldCase(path));
  };
}

export async function searchCodebase(
  rootDir: string,
  query: string,
  options: {
    maxResults?: number;
    includeImports?: boolean;
    filePattern?: string;
    /** Search this one file, inside rootDir, instead of the whole directory. */
    onlyFile?: string;
    /**
     * Skip tree-sitter symbol extraction entirely (#4758). With a
     * present-but-unloadable CLI, spawning it stalls on grammar build/query
     * timeouts while the file-path matches below need no parsing at all, so
     * checking loadability first and passing this flag keeps a broken install
     * from delaying results that were always available. Symbol results and
     * folded views stay empty; path matching is unchanged.
     */
    skipSymbolExtraction?: boolean;
  } = {}
): Promise<SearchResult> {
  const maxResults = options.maxResults || 20;
  const queryLower = query.toLowerCase();
  const queryParts = queryLower.split(/[\s_\-./]+/).filter(p => p.length > 0);

  // Scope resolution names the same owners that symbol names expose with dots.
  // Tokenize it for symbol scoring, leaving literal path and signature searches
  // unchanged.
  const scopedQueryParts = queryParts.flatMap(part => part.split("::")).filter(Boolean);
  const symbolPartsFor = (language: string | undefined): string[] =>
    language && SCOPE_SEPARATOR_LANGUAGES.has(language) ? scopedQueryParts : queryParts;

  // Retain paths for the whole walk, but keep only one bounded batch of source
  // text. Language groups preserve the native parser's existing tie order.
  const pathsByLanguage = new Map<string, string[]>();
  const matchesGlob = options.filePattern?.includes("*") ? globFilter(options.filePattern) : undefined;
  const pattern = options.filePattern?.toLowerCase();
  const portablePattern = pattern?.replaceAll("\\", "/") ?? "";
  for await (const filePath of options.onlyFile ? [options.onlyFile] : walkDir(rootDir, rootDir, 20)) {
    const relPath = relative(rootDir, filePath);
    if (matchesGlob ? !matchesGlob(relPath) : pattern && !pathIncludes(relPath, pattern)
      && !pathIncludes(relPath.replaceAll("\\", "/"), portablePattern)) continue;
    const group = options.skipSymbolExtraction ? "" : detectLanguage(relPath);
    if (!pathsByLanguage.has(group)) pathsByLanguage.set(group, []);
    pathsByLanguage.get(group)!.push(filePath);
  }

  const parsedFiles = new Map<string, FoldedFile>();
  const batch: Parameters<typeof parseFilesBatch>[0] = [];
  // Memory bound: at most this much source text is held while the native
  // parser runs, so memory no longer grows with repository size. Main kept
  // every file until one parse returned; a 48 MiB heap scanning 256 files
  // (~91 MB of text) aborted (measured in #5534). A larger batch only saves
  // tree-sitter CLI spawns (one per language per batch).
  const nativeParseBatchSourceBytes = 8 * 1024 * 1024;
  // The CLI compiles the query again for every file, about 80 ms for TypeScript,
  // and a run that reaches the parser's 30 second limit loses the whole batch.
  const nativeParseBatchFiles = 100;
  let batchBytes = 0;
  const flush = () => {
    if (batch.length === 0) return;
    for (const [path, file] of parseFilesBatch(batch)) parsedFiles.set(path, file);
    batch.length = 0;
    batchBytes = 0;
  };

  for (const paths of pathsByLanguage.values()) {
    for (const absolutePath of paths) {
      const content = await safeReadFile(absolutePath);
      if (!content) continue;
      const relativePath = relative(rootDir, absolutePath);
      if (options.skipSymbolExtraction) {
        parsedFiles.set(relativePath, {
          filePath: relativePath, language: detectLanguage(relativePath), symbols: [], imports: [],
          totalLines: content.split("\n").length, foldedTokenEstimate: 0,
        });
      } else {
        const bytes = Buffer.byteLength(content);
        if (batch.length === nativeParseBatchFiles || batchBytes + bytes > nativeParseBatchSourceBytes) flush();
        batch.push({ absolutePath, relativePath, content });
        batchBytes += bytes;
      }
    }
    flush();
  }

  const foldedFiles: FoldedFile[] = [];
  const matchingSymbols: SymbolMatch[] = [];
  const symbolScores = new Map<SymbolMatch, { exact: boolean; score: number }>();
  let totalSymbolsFound = 0;

  for (const [relPath, parsed] of parsedFiles) {
    totalSymbolsFound += countSymbols(parsed);

    const pathMatch = matchScore(relPath.toLowerCase(), queryParts);
    let fileHasMatch = pathMatch > 0;
    const fileSymbolMatches: SymbolMatch[] = [];
    const symbolQueryParts = symbolPartsFor(parsed.language);

    const checkSymbols = (symbols: typeof parsed.symbols, parent?: string) => {
      for (const sym of symbols) {
        const qualifiedName = qualifySymbolName(sym.name, parent, parsed.language, sym.kind);
        // A namespace is a scope, not a result. A project's root namespace
        // repeats in every file, so scoring it would fill a capped search with
        // folded files that merely declare it. Its members still qualify.
        if (sym.kind === "namespace") {
          checkSymbols(sym.children ?? [], qualifiedName);
          continue;
        }
        let score = 0;
        let reason = "";

        // Score the symbol's own name, so a class or module query does not match
        // every method under it. Qualified Ruby queries retain their owner and
        // method separator, including a partial method name.
        const separator = qualifiedName.includes('#')
          ? qualifiedName.lastIndexOf('#') : qualifiedName.lastIndexOf('.');
        const ownerPrefix = qualifiedName.slice(0, separator + 1).toLowerCase();
        // A partial Ruby method query must name its complete owner and method
        // separator; a class-only query still must not pull in every method.
        const qualifiedRubyScore = parsed.language === 'ruby' && sym.kind === 'method'
          && separator >= 0 && queryLower.startsWith(ownerPrefix)
          && queryLower.length > ownerPrefix.length
          ? matchScore(qualifiedName.toLowerCase(), [queryLower]) : 0;
        const rubyQualifiedQuery = parsed.language === 'ruby' && /[#.]/.test(queryLower);
        const nameLower = sym.name.toLowerCase();
        const ownNameScore = rubyQualifiedQuery
          ? (sym.kind === 'method' ? qualifiedRubyScore
            : matchScore(qualifiedName.toLowerCase(), [queryLower]))
          : matchScore(nameLower, symbolQueryParts);
        const nameScore = parsed.language === "go" && sym.kind === "method"
          ? scoreGoMethodName(qualifiedName.toLowerCase(), queryLower, queryParts, sym.shortName?.toLowerCase())
          : ownNameScore || (qualifiedName.toLowerCase() === queryLower ? 10 : 0);
        if (nameScore > 0) {
          score += nameScore * 3;
          reason = "name match";
        }

        // Explicit Ruby ownership is a constraint, including when a comment
        // or signature mentions a different owner. Unqualified text searches
        // continue to search both fields.
        const eligibleForTextMatch = !rubyQualifiedQuery || ownNameScore > 0;
        if (eligibleForTextMatch && sym.signature.toLowerCase().includes(queryLower)) {
          score += 2;
          reason = reason ? `${reason} + signature` : "signature match";
        }

        if (eligibleForTextMatch && sym.jsdoc && sym.jsdoc.toLowerCase().includes(queryLower)) {
          score += 1;
          reason = reason ? `${reason} + jsdoc` : "jsdoc match";
        }

        if (score > 0) {
          fileHasMatch = true;
          const match: SymbolMatch = {
            filePath: relPath,
            symbolName: qualifiedName,
            kind: sym.kind,
            signature: sym.signature,
            jsdoc: sym.jsdoc,
            lineStart: sym.lineStart,
            lineEnd: sym.lineEnd,
            matchReason: reason,
          };
          fileSymbolMatches.push(match);
          symbolScores.set(match, { exact: nameLower === queryLower, score });
        }

        if (sym.children) {
          checkSymbols(sym.children, qualifiedName);
        }
      }
    };

    checkSymbols(parsed.symbols);

    if (fileHasMatch) {
      foldedFiles.push(parsed);
      matchingSymbols.push(...fileSymbolMatches);
    }
  }

  // Splitting `fetch_user` gives `fetch_users` the same name score. Prefer the
  // whole name first, then relevance and finally the qualified identity
  // so `Beta.run` keeps Beta's method ahead of `Alpha.run`.
  const qualifiedRank = (symbol: SymbolMatch): number => matchScore(symbol.symbolName.toLowerCase(),
    symbolPartsFor(parsedFiles.get(symbol.filePath)?.language));
  matchingSymbols.sort((a, b) => {
    const left = symbolScores.get(a)!;
    const right = symbolScores.get(b)!;
    return Number(right.exact) - Number(left.exact) || right.score - left.score || qualifiedRank(b) - qualifiedRank(a);
  });

  const trimmedSymbols = matchingSymbols.slice(0, maxResults);
  const relevantFiles = new Set(trimmedSymbols.map(s => s.filePath));
  const trimmedFiles = foldedFiles.filter(f => relevantFiles.has(f.filePath)).slice(0, maxResults);

  const tokenEstimate = trimmedFiles.reduce((sum, f) => sum + f.foldedTokenEstimate, 0);

  // Path hits without a shown symbol are listed one line each, never folded,
  // because results go straight into an agent's context: a common word like
  // "store" or "worker" is a substring of hundreds of paths. Only literal
  // substrings qualify. Rank exact paths and names before scoring their parts.
  // Otherwise the "ts" in "server.test.ts" can give another file's stem a
  // higher score than the named file.
  const queryName = foldCase(query);
  const queryPath = normalize(queryName);
  // Treat backslashes as separators for path hits only. On POSIX a literal
  // backslash can also be part of a file name, so prefer the native spelling.
  const portableQueryPath = normalize(queryName.replaceAll("\\", "/"));
  const pathParts = queryParts.flatMap(part => part.split("\\")).filter(Boolean);
  const nameParts = pathParts.map(foldCase);
  const pathMatches = pathParts.length === 0 ? [] : [...parsedFiles.values()]
    .filter(file => !relevantFiles.has(file.filePath) && pathParts.every(part => pathIncludes(file.filePath, part)))
    .map(file => {
      const path = foldCase(file.filePath);
      const name = basename(path);
      const stem = basename(path, extname(path));
      const exact = path === queryPath ? 4 : path === portableQueryPath ? 3 : name === queryName ? 2 : stem === queryName ? 1 : 0;
      const storedStem = basename(file.filePath, extname(file.filePath)).toLowerCase();
      return { file, exact, nameScore: Math.max(matchScore(stem, nameParts), matchScore(storedStem, pathParts)) };
    })
    .sort((a, b) => b.exact - a.exact || b.nameScore - a.nameScore);
  const matchingFiles: FileMatch[] = pathMatches
    .slice(0, maxResults)
    .map(({ file }) => ({
      filePath: file.filePath,
      language: file.language,
      totalLines: file.totalLines,
      foldedTokenEstimate: file.foldedTokenEstimate,
    }));

  return {
    foldedFiles: trimmedFiles,
    matchingSymbols: trimmedSymbols,
    matchingFiles,
    totalSymbolMatches: matchingSymbols.length,
    totalFileMatches: pathMatches.length,
    totalFilesScanned: parsedFiles.size,
    totalSymbolsFound,
    tokenEstimate,
  };
}

/**
 * Plain type queries score the leaf method name. A qualified query must match
 * the method part, so `Store.Reset` does not match `Store.Fetch`.
 * A trailing dot requests that receiver's methods only. Receiver
 * identity otherwise adds a bonus, which keeps `srv.Reset` (a call copied from
 * code) matching every `Reset`.
 */
function scoreGoMethodName(name: string, query: string, parts: string[], shortName?: string): number {
  const leaf = name.slice(name.lastIndexOf(".") + 1);
  if (!query.includes(".")) return matchScore(leaf, parts);
  // A generic receiver has the same plain lookup name as in smart_unfold.
  const prefixMatch = name.startsWith(query) || shortName?.startsWith(query);
  const methodQuery = query.slice(query.lastIndexOf(".") + 1);
  if (!methodQuery) return prefixMatch ? 20 : 0;
  const leafScore = matchScore(leaf, [methodQuery]);
  if (leafScore === 0) return 0;
  if (name === query || shortName === query) return leafScore + 20;
  return leafScore + (prefixMatch ? 10 : 0);
}

function countSymbols(file: FoldedFile): number {
  const count = (symbols: FoldedFile["symbols"]): number => symbols.reduce(
    (total, symbol) => total + 1 + (symbol.children ? count(symbol.children) : 0), 0);
  return count(file.symbols);
}

export function formatSearchResults(result: SearchResult, query: string): string {
  const parts: string[] = [];
  const count = (n: number, noun: string, pluralSuffix = "s") => `${n} ${noun}${n === 1 ? "" : pluralSuffix}`;
  const shownOf = (shown: number, total: number) => (shown < total ? `${shown} of ` : "");

  parts.push(`🔍 Smart Search: "${query}"`);
  parts.push(`   Scanned ${result.totalFilesScanned} files, found ${result.totalSymbolsFound} symbols`);
  parts.push(`   ${shownOf(result.matchingSymbols.length, result.totalSymbolMatches)}${count(result.totalSymbolMatches, "symbol match", "es")}; ${count(result.foldedFiles.length, "matched file")} (~${result.tokenEstimate} tokens for folded view); ${shownOf(result.matchingFiles.length, result.totalFileMatches)}${count(result.totalFileMatches, "file")} matched by path only`);
  parts.push("");

  if (result.matchingSymbols.length === 0 && result.matchingFiles.length === 0) {
    parts.push("   No matching symbols or files found.");
    return parts.join("\n");
  }

  if (result.matchingSymbols.length > 0) {
    parts.push("── Matching Symbols ──");
    parts.push("");
  }
  for (const match of result.matchingSymbols) {
    parts.push(`  ${match.kind} ${match.symbolName} (${match.filePath}:${match.lineStart + 1})`);
    parts.push(`    ${match.signature}`);
    const summary = match.jsdoc && docCommentSummary(match.jsdoc);
    if (summary) {
      parts.push(`    💬 ${summary}`);
    }
    parts.push("");
  }

  if (result.foldedFiles.length > 0) {
    parts.push("── Folded File Views ──");
    parts.push("");
  }
  for (const file of result.foldedFiles) {
    parts.push(formatFoldedView(file));
    parts.push("");
  }

  if (result.matchingFiles.length > 0) {
    parts.push("── Matching Files ──");
    parts.push("");
    for (const file of result.matchingFiles) {
      parts.push(`  ${file.filePath} (${file.language}, ${file.totalLines} lines, ~${file.foldedTokenEstimate} tokens folded) — smart_outline to expand`);
    }
    parts.push("");
  }

  parts.push("── Actions ──");
  parts.push('  To see full implementation: use smart_unfold with file path and symbol name');

  return parts.join("\n");
}
