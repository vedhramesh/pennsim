import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const RAW_DIR = join(ROOT, 'data', 'raw');

export const rel = (p: string) => relative(process.cwd(), p) || '.';

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

/** Writes `path` as JSON plus a `path.gz` copy (the .gz is what gets attached to chat). */
export async function writeJsonWithGz(path: string, data: unknown) {
  const json = JSON.stringify(data);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, json);
  const gz = gzipSync(json, { level: 9 });
  await writeFile(`${path}.gz`, gz);
  return { bytes: Buffer.byteLength(json), gzBytes: gz.length };
}
