import { gunzipSync } from 'fflate';
import { decodeBundle, isGzip, type Bundle } from '../../shared/format';

/** The data build's fingerprint (manifest.build): every file is asked for as file?v=<it>, so a new
 *  build means new URLs and nothing stale comes out of a browser's or Cloudflare's cache (the
 *  files keep their names from build to build). The manifest itself is always fetched fresh. */
let dataVersion = '';
export const setDataVersion = (v: string | undefined) => (dataVersion = v ?? '');
export const assetUrl = (p: string) => `${import.meta.env.BASE_URL}${p.replace(/^\//, '')}${dataVersion ? `${p.includes('?') ? '&' : '?'}v=${dataVersion}` : ''}`;

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'undefined') {
    try {
      const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      /* fall through to fflate */
    }
  }
  return gunzipSync(bytes);
}

export async function fetchBundle<M>(path: string): Promise<Bundle<M>> {
  const res = await fetch(assetUrl(path));
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  let bytes: Uint8Array = new Uint8Array(await res.arrayBuffer());
  if (isGzip(bytes)) bytes = await gunzip(bytes);
  return decodeBundle<M>(bytes);
}

export async function fetchJson<T>(path: string, fresh = false): Promise<T> {
  const res = await fetch(fresh ? `${import.meta.env.BASE_URL}${path.replace(/^\//, '')}` : assetUrl(path), fresh ? { cache: 'no-store' } : undefined);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** A gzipped JSON file (fetched as bytes so it works whatever the server's content-encoding). */
export async function fetchGzJson<T>(path: string): Promise<T> {
  const res = await fetch(assetUrl(path));
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  let bytes: Uint8Array = new Uint8Array(await res.arrayBuffer());
  if (isGzip(bytes)) bytes = await gunzip(bytes);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}
