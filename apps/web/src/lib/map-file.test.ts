import { expect, test } from "bun:test"
import { fetchPart, PART, readParts } from "./map-file"

const file = Uint8Array.from({ length: PART * 2 + 100 }, (_, i) => (i * 7 + (i >> 9)) % 256)
const asked: number[] = []
const part = async (n: number) => {
  asked.push(n)
  return file.slice(n * PART, (n + 1) * PART).buffer
}

test("reads the same bytes as the whole file, from only the parts it needs", async () => {
  for (const [offset, length, parts] of [
    [0, 127, [0]],
    [PART - 1, 1, [0]],
    [PART, 1, [1]],
    [PART - 5, 10, [0, 1]],
    [10, PART * 2, [0, 1, 2]],
    [PART * 2 + 50, 50, [2]],
    [PART * 2, 16384, [2]], // past the end: what there is, as a server would send
  ] as const) {
    asked.length = 0
    expect(new Uint8Array(await readParts(part, offset, length))).toEqual(file.slice(offset, offset + length))
    expect(asked).toEqual([...parts])
  }
})

test("waits out a lost network, but gives up on a part that is refused", async () => {
  const real = globalThis.fetch
  const answers = [
    () => Promise.reject(new TypeError("offline")),
    () => new Response("", { status: 503 }),
    () => new Response("", { status: 408 }),
    () => new Response("", { status: 429 }),
    () => new Response("ok"),
  ]
  globalThis.fetch = (async () => answers.shift()!()) as unknown as typeof fetch
  try {
    expect(new TextDecoder().decode(await fetchPart("/x", 1))).toBe("ok")
    for (const status of [404, 403]) {
      answers.push(() => new Response("", { status }))
      await expect(fetchPart("/x", 1)).rejects.toThrow(`map part /x: ${status}`)
    }
  } finally {
    globalThis.fetch = real
  }
})
