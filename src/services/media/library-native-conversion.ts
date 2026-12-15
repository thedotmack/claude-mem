import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, readFile, rm, lstat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { MediaError } from '../../shared/media-contract.js';
import { libraryRepresentationType, type LibraryRecipe } from '../../shared/library-representation.js';
import { libraryNativeTool, libraryRuntimeDirectory } from './library-native-tools.js';

type Tool = Parameters<typeof libraryNativeTool>[0];

export function officePdfArguments(profile: string, source: string) {
  const profileUrl = pathToFileURL(profile).href;
  const runtime = process.platform === 'linux' && libraryRuntimeDirectory();
  if (runtime && !existsSync(join(runtime, 'tools/library-office-cli'))) {
    const output = join(dirname(source), parse(source).name + '.pdf');
    return ['--cmem-render', profileUrl, pathToFileURL(source).href, pathToFileURL(output).href];
  }
  return ['-env:UserInstallation=' + profileUrl, '--headless', '--nologo', '--nodefault', '--norestore',
    '--convert-to', 'pdf', '--outdir', dirname(source), source];
}

async function scratchSize(path: string): Promise<number> {
  const stat = await lstat(path);
  if (!stat.isDirectory()) return stat.size;
  let size = 0;
  for (const entry of await readdir(path)) size += await scratchSize(join(path, entry));
  return size;
}

async function runTool(tool: Tool, args: string[], cwd: string, deadline: number, outputLimit: number, scratchLimit: number): Promise<Buffer> {
  if (Date.now() >= deadline) throw new MediaError('conversion_timeout');
  const command = libraryNativeTool(tool);
  // Only the selected executable and OS runtime paths are inherited. Provider credentials, user settings and
  // proxy credentials never enter a converter. A process group owns soffice's helper children on POSIX.
  const env = sanitizeEnv({
    PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd, TEMP: cwd, TMP: cwd,
    XDG_CACHE_HOME: cwd, XDG_CONFIG_HOME: cwd, LANG: 'C.UTF-8', SAL_USE_VCLPLUGIN: 'svp',
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, USERPROFILE: cwd } : {}),
  });
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'], cwd, env, detached: process.platform !== 'win32', windowsHide: true });
    const chunks: Buffer[] = [];
    let size = 0;
    let failure: MediaError | undefined;
    const stop = (error: MediaError) => {
      failure ??= error;
      if (child.pid && process.platform !== 'win32') {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      } else child.kill('SIGKILL');
    };
    const timer = setTimeout(() => stop(new MediaError('conversion_timeout')), Math.max(1, deadline - Date.now()));
    // qpdf and ffmpeg write their representations to a bounded stdout pipe. Office's PDF and profile
    // are files. Monitor both while it runs and verify the final size before opening the result.
    let checking = false;
    const disk = tool === 'soffice' ? setInterval(async () => {
      if (checking) return;
      checking = true;
      try { if (await scratchSize(cwd) > scratchLimit) stop(new MediaError('derivative_too_large')); }
      catch { /* scratch files can disappear between readdir and lstat */ }
      finally { checking = false; }
    }, 100) : undefined;
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > outputLimit) stop(new MediaError('derivative_too_large'));
      else chunks.push(chunk);
    });
    child.once('error', (err: NodeJS.ErrnoException) => {
      failure ??= new MediaError(err.code === 'ENOENT' || err.code === 'EACCES' ? 'decoder_unavailable' : 'unsupported_format');
    });
    child.once('close', code => {
      clearTimeout(timer);
      clearInterval(disk);
      if (failure || code !== 0) reject(failure ?? new MediaError(tool === 'soffice' ? 'media_not_ready' : 'unsupported_format'));
      else resolve(Buffer.concat(chunks, size));
    });
  });
}

interface Probe {
  format: { duration?: string };
  streams: { codec_type: string; codec_name: string; channels?: number; width?: number; height?: number }[];
}

/** Force the inspected demuxer and permit only direct file/pipe access. Inputs like playlists and concat scripts are never auto-probed. */
export function avDemuxer(b: Buffer): string | undefined {
  const magic = b.toString('latin1', 0, 12);
  if (magic.slice(4, 8) === 'ftyp') return 'mov';
  if (magic.startsWith('OggS')) return 'ogg';
  if (magic.startsWith('fLaC')) return 'flac';
  if (magic.startsWith('RIFF') && magic.endsWith('WAVE')) return 'wav';
  if (magic.startsWith('RIFF') && magic.endsWith('AVI ')) return 'avi';
  if (magic.startsWith('ID3') || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2)) return 'mp3';
  if (b.length >= 4 && b.readUInt32BE() === 0x1a45dfa3) return 'matroska';
}

export async function convertNative(bytes: Buffer, sourceExt: string, kind: 'office' | 'pdf' | 'av', deadlineAt: number) {
  const work = await mkdtemp(join(tmpdir(), 'cmem-library-'));
  const deadline = Math.min(deadlineAt, Date.now() + (kind === 'av' ? 120_000 : 45_000));
  const run = (tool: Tool, args: string[], limit = 256 * 1024) =>
    runTool(tool, args, work, deadline, limit, bytes.length + 64 * 1024 * 1024);
  try {
    const source = join(work, 'source.' + sourceExt);
    await writeFile(source, bytes, { mode: 0o600 });
    if (kind === 'av') {
      const demuxer = avDemuxer(bytes);
      if (!demuxer) throw new MediaError('unsupported_format');
      const probe = async (file: string, format: string): Promise<Probe> => JSON.parse((await run('ffprobe',
        ['-v', 'error', '-protocol_whitelist', 'file', '-f', format, '-show_entries',
          'format=duration:stream=codec_type,codec_name,channels,width,height', '-of', 'json', file])).toString());
      const before = await probe(source, demuxer);
      const duration = Number(before.format.duration);
      if (!before.streams.length || before.streams.length > 16 || !Number.isFinite(duration) || duration <= 0 || duration > 3600)
        throw new MediaError('unsupported_source');
      if (before.streams.some(s => !['audio', 'video', 'subtitle'].includes(s.codec_type))) throw new MediaError('unsupported_source');
      if (before.streams.some(s => (s.width ?? 0) * (s.height ?? 0) > 40_000_000)) throw new MediaError('pixel_limit');
      const video = before.streams.some(s => s.codec_type === 'video');
      const recipe = video ? 'library-video-v1' : 'library-audio-v1';
      if (!video && !before.streams.some(s => s.codec_type === 'audio')) throw new MediaError('unsupported_source');
      const output = await run('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-threads', '2',
        '-protocol_whitelist', 'file', '-f', demuxer, '-i', source, '-map', '0', '-map_chapters', '0', '-map_metadata', '-1',
        ...(video ? ['-c:v', 'libx264', '-threads:v', '2', '-crf', '23', '-pix_fmt', 'yuv420p', '-vf',
          "scale=w='min(iw,1920)':h='min(ih,1080)':force_original_aspect_ratio=decrease:force_divisible_by=2"] : []),
        '-c:a', 'aac', '-b:a', '128k', '-c:s', 'mov_text', '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
        '-f', 'mp4', 'pipe:1'], libraryRepresentationType(recipe).maxBytes);
      const converted = join(work, 'view.mp4');
      await writeFile(converted, output);
      const after = await probe(converted, 'mov');
      const outputTime = Number(after.format.duration);
      // FFmpeg can add up to two frame periods of presentation delay to fragmented MP4.
      if (!Number.isFinite(outputTime) || Math.abs(outputTime - duration) > Math.max(0.5, duration * 0.005) ||
        before.streams.length !== after.streams.length || before.streams.some((s, i) => s.codec_type !== after.streams[i].codec_type ||
          (s.codec_type === 'audio' && (s.channels !== after.streams[i].channels || after.streams[i].codec_name !== 'aac')) ||
          (s.codec_type === 'video' && after.streams[i].codec_name !== 'h264'))) throw new MediaError('unsupported_source');
      return { bytes: output, recipe } as const;
    }
    let input = source;
    const recipe: LibraryRecipe = kind === 'pdf' ? 'library-qpdf-v1' : 'library-office-pdf-v1';
    if (kind === 'office') {
      const profile = join(work, 'office');
      await mkdir(join(profile, 'user'), { recursive: true });
      const settings = [
        ['/org.openoffice.Office.Common/Security/Scripting', 'DisableMacrosExecution', 'true'],
        ['/org.openoffice.Office.Common/Security/Scripting', 'BlockUntrustedRefererLinks', 'true'],
        ['/org.openoffice.Office.Writer/Content/Update', 'Link', '0'],
        ['/org.openoffice.Office.Calc/Content/Update', 'Link', '0'],
      ].map(([path, key, value]) => '<item oor:path="' + path + '"><prop oor:name="' + key + '" oor:op="fuse"><value>' + value + '</value></prop></item>').join('');
      await writeFile(join(profile, 'user', 'registrymodifications.xcu'), '<oor:items xmlns:oor="http://openoffice.org/2001/registry">' + settings + '</oor:items>');
      await run('soffice', officePdfArguments(profile, source));
      input = join(work, 'source.pdf');
      const info = await lstat(input).catch(() => null);
      if (!info?.isFile() || info.size === 0) throw new MediaError('media_not_ready');
      if (info.size > libraryRepresentationType(recipe).maxBytes) throw new MediaError('derivative_too_large');
    }
    await run('qpdf', ['--check', input]);
    const output = await run('qpdf', ['--deterministic-id', '--object-streams=generate', '--stream-data=compress',
      '--recompress-flate', '--compression-level=9', input, '-'], libraryRepresentationType(recipe).maxBytes);
    const converted = join(work, 'verified.pdf');
    await writeFile(converted, output);
    await run('qpdf', ['--check', converted]);
    const pageCount = async (file: string) => Number((await run('qpdf', ['--show-npages', file])).toString());
    const n = await pageCount(input);
    if (!Number.isSafeInteger(n) || n <= 0 || n !== await pageCount(converted)) throw new MediaError('unsupported_source');
    return { bytes: output, recipe };
  } finally { await rm(work, { recursive: true, force: true }); }
}

/** libvips may expose APNG as a still. Ask the APNG demuxer for fully composited, lossless frames
 * before applying the same screenshot WebP ceiling to each one. Never scan the producer's directory. */
export async function decodeAnimatedPng(bytes: Buffer, frameCount: number, deadline: number) {
  const work = await mkdtemp(join(tmpdir(), 'cmem-library-'));
  try {
    const file = join(work, 'source.png');
    await writeFile(file, bytes, { mode: 0o600 });
    const pngs = await runTool('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-threads', '1', '-protocol_whitelist', 'file',
      '-f', 'apng', '-ignore_loop', '1', '-i', file, '-fps_mode', 'passthrough', '-threads:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'],
      work, deadline, 96 * 1024 * 1024, 0);
    const frames: Buffer[] = [];
    for (let pos = 0; pos < pngs.length;) {
      const start = pos;
      if (!pngs.subarray(pos, pos + 8).equals(bytes.subarray(0, 8))) throw new MediaError('invalid_image');
      pos += 8;
      for (;;) {
        if (pos + 12 > pngs.length) throw new MediaError('invalid_image');
        const end = pos + pngs.readUInt32BE(pos) + 12;
        if (end > pngs.length) throw new MediaError('invalid_image');
        const tag = pngs.toString('latin1', pos + 4, pos + 8);
        pos = end;
        if (tag === 'IEND') break;
      }
      frames.push(pngs.subarray(start, pos));
      if (frames.length > frameCount) throw new MediaError('invalid_image');
    }
    if (frames.length !== frameCount) throw new MediaError('invalid_image');
    return frames;
  } finally { await rm(work, { recursive: true, force: true }); }
}
