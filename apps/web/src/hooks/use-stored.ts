import { useSyncExternalStore } from "react"
import {
  recentRoutes,
  hideSlowTrainsPreference,
  recentTrayPreference,
  appBannerDismissed,
  routePlan,
  storedVouchers,
  storedRide,
  type StoredRide,
  subscribeToStorage,
  type StoredRoute,
  type StoredRoutePlan,
} from "@/lib/storage"
import type { StoredVoucher } from "@/lib/voucher"
import { naiveNow } from "@/lib/time"

const EMPTY: StoredRoute[] = []
let recentCache: { raw: string; value: StoredRoute[] } | null = null

/** Memoises by serialised value so `useSyncExternalStore` receives a stable reference. */
function stable(cache: typeof recentCache, next: StoredRoute[]) {
  const raw = JSON.stringify(next)
  if (cache && cache.raw === raw) return cache
  return { raw, value: next }
}

export function useRecentRoutes(): StoredRoute[] {
  return useSyncExternalStore(
    subscribeToStorage,
    () => (recentCache = stable(recentCache, recentRoutes.get())).value,
    () => EMPTY,
  )
}

export function useHideSlowTrains(): [boolean, (value: boolean) => void] {
  const value = useSyncExternalStore(subscribeToStorage, hideSlowTrainsPreference.get, () => false)
  return [value, hideSlowTrainsPreference.set]
}

export function useRecentTrayOpen(): [boolean, (value: boolean) => void] {
  const value = useSyncExternalStore(subscribeToStorage, recentTrayPreference.get, () => true)
  return [value, recentTrayPreference.set]
}

/** Dismissed reads as true during SSR and before hydration, so the banner only ever appears on the client. */
export function useAppBannerDismissed(): [boolean, (value: boolean) => void] {
  const value = useSyncExternalStore(subscribeToStorage, appBannerDismissed.get, () => true)
  return [value, appBannerDismissed.set]
}

const EMPTY_PLAN: StoredRoutePlan = {}
let planCache: { raw: string; value: StoredRoutePlan } | null = null

/** The persisted planner selection; empty during SSR and until hydration. */
export function useStoredRoutePlan(): StoredRoutePlan {
  return useSyncExternalStore(
    subscribeToStorage,
    () => {
      const next = routePlan.get()
      const raw = JSON.stringify(next)
      if (!planCache || planCache.raw !== raw) planCache = { raw, value: next }
      return planCache.value
    },
    () => EMPTY_PLAN,
  )
}

let rideCache: { raw: string; value: StoredRide | null } | null = null

/** The ride the rider started in this browser; none during SSR and until hydration. */
export function useStoredRide(): StoredRide | null {
  return useSyncExternalStore(
    subscribeToStorage,
    () => {
      const next = storedRide.get()
      const raw = JSON.stringify(next)
      if (!rideCache || rideCache.raw !== raw) rideCache = { raw, value: next }
      return rideCache.value
    },
    () => null,
  )
}

const NO_VOUCHERS: StoredVoucher[] = []
let vouchersCache: { raw: string; value: StoredVoucher[] } | null = null

/** Vouchers booked in this browser that are still worth showing; none during SSR and until hydration. */
export function useStoredVouchers(): StoredVoucher[] {
  return useSyncExternalStore(
    subscribeToStorage,
    () => {
      const next = storedVouchers.get(naiveNow())
      const raw = JSON.stringify(next)
      if (!vouchersCache || vouchersCache.raw !== raw) vouchersCache = { raw, value: next }
      return vouchersCache.value
    },
    () => NO_VOUCHERS,
  )
}
