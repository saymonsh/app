import { logNames, logger } from "../logs"
import { israelEpoch } from "../utils/israel-time"
import { RailTimetableSearch, askedTimestamp } from "./rail-api"

/**
 * Our own cache of the rail API's timetable answers, in front of the rail API's. Its cache forgets a search in under
 * an hour, and one it hasn't cached takes 7–13 seconds out of the Tel Aviv stations (requests/rail-api.ts
 * `INTERACTIVE_SEARCH_TIMING`), so a pair nobody searched lately was slow every time.
 *
 * An answer carries each train's live delay (`trainPosition.calcDiffMinutes`), so how old an answer may be depends on
 * the search: for a train leaving soon the delay is what the rider looks for, so the answer must be about as fresh as
 * the rail API's own; for one leaving later the delay rarely exists yet. Each answer is stored once, with when it was
 * fetched, and each search decides whether it is fresh enough.
 *
 * Only searches someone waits on read it (the `/rail-api` proxy). Ride lookups always ask the rail API, for the delay.
 *
 * The Cache API is per data centre, which is enough: the riders are in Israel and reach one or two. It is missing in
 * Bun (the unit tests), where every search goes to the rail API.
 */

/** A search for a train leaving within this many minutes is about a train the rider is about to catch. */
export const SOON_MINUTES = 45
/** How old an answer may be for a train leaving soon: about what the rail API's own delay lags anyway. */
export const SOON_MAX_AGE_MS = 60_000
/**
 * How old an answer may be for a train leaving later. A train can already be running from its first station well
 * before it reaches the rider's, so its delay can be old by this much at most.
 */
export const LATER_MAX_AGE_MS = 2 * 60 * 60_000

// The Worker's own domain; the Cache API stores by URL but never fetches it.
const CACHE_URL = "https://api.better-rail.co.il/__cache/rail-timetable"
const FETCHED_AT = "x-better-rail-fetched-at"

type Reply = { status: number; body: unknown }

type Deps = { cache?: Cache; now?: number }

const defaultCache = (): Cache | undefined => (globalThis as { caches?: { default?: Cache } }).caches?.default

/** How old a cached answer may be for `search`: by how soon its train leaves. */
export const maxAgeMs = (search: Pick<RailTimetableSearch, "date" | "hour">, now = Date.now()): number => {
  const timestamp = askedTimestamp(search)
  const askedAt = timestamp ? israelEpoch(timestamp) : NaN
  if (Number.isNaN(askedAt)) return SOON_MAX_AGE_MS
  return askedAt - now >= SOON_MINUTES * 60_000 ? LATER_MAX_AGE_MS : SOON_MAX_AGE_MS
}

/** The cache key of the rail API's answer to `search` asked at `hour`. */
export const cacheKey = (search: RailTimetableSearch, hour: string, systemType = "1") => {
  const params = new URLSearchParams({
    from: String(search.fromStation),
    to: String(search.toStation),
    date: search.date,
    hour,
    scheduleType: search.scheduleType,
    language: search.languageId,
    systemType,
  })
  return `${CACHE_URL}?${params}`
}

const hasTravels = (body: unknown) => {
  const travels = (body as { result?: { travels?: unknown } } | undefined)?.result?.travels
  return Array.isArray(travels) && travels.length > 0
}

/**
 * The rail API's answer to `search` asked at `hour`: from the cache when it is fresh enough for `search`, otherwise
 * from `ask`, then stored. Only an answer with travels is stored; an error or an empty answer is asked again next time.
 * A cache that fails is skipped, never failing the search.
 */
export const cachedTimetable = async (
  search: RailTimetableSearch,
  hour: string,
  ask: () => Promise<Reply>,
  { systemType, cache = defaultCache(), now = Date.now() }: Deps & { systemType?: string } = {},
): Promise<Reply> => {
  if (!cache) return ask()
  const key = cacheKey(search, hour, systemType)

  try {
    const hit = await cache.match(key)
    const fetchedAt = Number(hit?.headers.get(FETCHED_AT))
    if (hit && now - fetchedAt <= maxAgeMs(search, now)) return { status: 200, body: await hit.json() }
  } catch (error) {
    logger.warn(logNames.railApi.cache.readFailed, { error, key })
  }

  const reply = await ask()
  if (reply.status === 200 && hasTravels(reply.body)) {
    try {
      const headers = {
        "Content-Type": "application/json",
        "Cache-Control": `max-age=${LATER_MAX_AGE_MS / 1000}`,
        [FETCHED_AT]: String(now),
      }
      await cache.put(key, new Response(JSON.stringify(reply.body), { headers }))
    } catch (error) {
      logger.warn(logNames.railApi.cache.writeFailed, { error, key })
    }
  }
  return reply
}
