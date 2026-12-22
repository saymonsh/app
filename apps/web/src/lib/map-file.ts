import type { RangeResponse, Source } from "pmtiles"

// The background map is one PMTiles file (Israel, up to zoom 14), served as many small parts from our own site.
// Cloudflare caps a static file at 25 MiB and a site at 20,000 files, so neither the whole file nor a file per tile fits.
// Built by scripts/build-map.ts. A new map gets a new date, so the parts can be cached for good.
export const MAP_DATE = "20261221"
export const PART = 128 * 1024

export async function readParts(part: (n: number) => Promise<ArrayBuffer>, offset: number, length: number) {
  const first = Math.floor(offset / PART)
  const last = Math.floor((offset + length - 1) / PART)
  const parts = await Promise.all(Array.from({ length: last - first + 1 }, (_, i) => part(first + i)))
  const all = new Uint8Array(parts.reduce((sum, p) => sum + p.byteLength, 0))
  let at = 0
  for (const p of parts) {
    all.set(new Uint8Array(p), at)
    at += p.byteLength
  }
  return all.slice(offset - first * PART, offset - first * PART + length).buffer
}

// On a train the network comes and goes. pmtiles keeps a failed answer for good, so a part waits here until it arrives;
// only a refusal (4xx, such as "no such file") is a real failure. 408 and 429 mean "try later", so they wait too.
export async function fetchPart(url: string, wait = 5000): Promise<ArrayBuffer> {
  for (;;) {
    const res = await fetch(url).catch(() => null)
    if (res && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429)
      throw new Error(`map part ${url}: ${res.status}`)
    const body = res?.ok ? await res.arrayBuffer().catch(() => null) : null
    if (body) return body
    await new Promise((r) => setTimeout(r, wait))
  }
}

// ponytail: parts stay in memory until the page closes (a ride needs a few dozen); drop old ones if the map gets wide use.
const loaded = new Map<number, Promise<ArrayBuffer>>()
function part(n: number) {
  let p = loaded.get(n)
  if (!p) loaded.set(n, (p = fetchPart(`/map/${MAP_DATE}/${n}.bin`)))
  return p
}

export const mapFile: Source = {
  getKey: () => MAP_DATE,
  getBytes: async (offset, length): Promise<RangeResponse> => ({ data: await readParts(part, offset, length) }),
}
