import { queryOptions } from "@tanstack/react-query"
import { findRoutes, apiHourFor } from "./find-routes"
import { findTrainFixes } from "./find-train-fixes"
import { dateKey, naiveNow } from "@/lib/time"
import { keepDelays } from "./route-format"
import type { RoutesResult, RoutesSearch } from "./types"

const REFETCH_INTERVAL_MS = 60_000
/** After a refresh that failed, during a ride: its position is only as good as the last delay. */
const FAILED_REFETCH_INTERVAL_MS = 15_000

/**
 * How results on screen are kept fresh. During a ride also while the tab is in the background: else the rider comes back
 * to a position from when they left, which is then put right in front of them.
 */
export const routesRefresh = (riding: boolean) => ({
  refetchInterval: (query: { state: { status: string } }) =>
    riding && query.state.status === "error" ? FAILED_REFETCH_INTERVAL_MS : REFETCH_INTERVAL_MS,
  refetchIntervalInBackground: riding,
})
/** Today's timetable carries live delays and platforms, so it goes stale quickly; a later day's changes by the hour. */
const TODAY_STALE_MS = 30_000
const FUTURE_STALE_MS = 10 * 60_000

export function routesQueryOptions(search: RoutesSearch) {
  const normalized: RoutesSearch = { ...search, hour: apiHourFor(search.hour), hideSlowTrains: Boolean(search.hideSlowTrains) }
  return queryOptions({
    queryKey: [
      "routes",
      normalized.originId,
      normalized.destinationId,
      normalized.date,
      normalized.hour,
      normalized.hideSlowTrains,
    ],
    queryFn: async ({ client, queryKey }) => {
      const before = client.getQueryData<RoutesResult>(queryKey)
      const result = await findRoutes({ data: { ...normalized, refresh: before !== undefined } })
      return before ? { ...result, routes: keepDelays(result.routes, before.routes) } : result
    },
    staleTime: normalized.date === dateKey(naiveNow()) ? TODAY_STALE_MS : FUTURE_STALE_MS,
    gcTime: 30 * 60_000,
    // One more go in the browser; on the server the page is waiting, and it renders its own retry button.
    retry: import.meta.env.SSR ? 0 : 1,
  })
}

/** A new place comes every minute; asked twice as often, it is on screen sooner. */
const FIXES_INTERVAL_MS = 30_000

/** Where these trains are by their GPS, for a ride. Also in the background, like the ride's timetable. */
export const trainFixesQueryOptions = (trains: number[]) =>
  queryOptions({
    queryKey: ["train-fixes", ...trains],
    queryFn: () => findTrainFixes({ data: trains }),
    refetchInterval: FIXES_INTERVAL_MS,
    refetchIntervalInBackground: true,
    staleTime: 0,
    // The next go is half a minute away, and the timetable carries the ride until then.
    retry: false,
  })
