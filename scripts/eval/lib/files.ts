import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function writeAtomically(file: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, data);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function downloadIfMissing(file: string, url: string, sha256?: string): Promise<void> {
  const verify = (data: Uint8Array) => {
    if (sha256 && createHash('sha256').update(data).digest('hex') !== sha256) {
      throw new Error(`SHA-256 verification failed for ${file}`);
    }
  };
  const cached = Bun.file(file);
  if (await cached.exists()) {
    if (sha256) verify(new Uint8Array(await cached.arrayBuffer()));
    return;
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed: ${url} (HTTP ${response.status})`);
  const data = new Uint8Array(await response.arrayBuffer());
  verify(data);
  await writeAtomically(file, data);
}
