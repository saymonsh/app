import { createServerFn } from "@tanstack/react-start"
import { deleteCookie, getCookie, setCookie } from "@tanstack/react-start/server"
import { getStationById } from "@/data/stations"
import { isValidDateKey } from "@/lib/time"
import { normalizeIsraeliMobile, VOUCHER_STATION_ID } from "@/lib/voucher"

/**
 * Israel Rail's Jerusalem entry vouchers, the same calls the mobile app makes (apps/mobile/src/services/api/voucher-api.ts).
 * A browser can't call rail-api.rail.co.il from another site, so these run in the Worker like the timetable search.
 * Nothing is stored: the phone number and the SMS code are passed straight on. Verifying a code makes Israel Rail set a
 * 5-minute sign-in cookie; it is kept in an HttpOnly cookie on our own site, for the capacity and order calls after it.
 *
 * `RAIL_WEBSITE_API_KEY` is the subscription key rail.co.il ships publicly (the mobile app's `RAIL_WEBSITE_API`). Without it
 * the feature is off: availability comes back null and the button never shows.
 */
// Overridable like RAIL_API_BASE, e.g. to point local development at a stand-in.
const BASE = process.env.RAIL_WEBSITE_API_BASE ?? "https://rail-api.rail.co.il/common/api/v1"
const SYSTEM_TYPE = 2
const TIMEOUT_MS = 20_000
const AUTH_COOKIE = "rail-voucher-auth"
const AUTH_TTL_SECONDS = 5 * 60
/** A sanity bound only: Israel Rail enforces the real per-number cap (GetCapacityLimit). */
const MAX_PASSENGERS = 10

type Envelope<T> = {
  errorMessages?: string[] | null
  result?: { success: boolean; errorMessage: string | null; data: T } | null
}

/** Why a call failed: no answer, the sign-in ran out, or Israel Rail's own message (a status code or localized text). */
export type VoucherFailure = { reason: "connection" | "expired" | "server"; message?: string }
export type VoucherResult<T> = { ok: true; data: T } | ({ ok: false } & VoucherFailure)

export type VoucherConfig = {
  bookingWindowHours: number
  lateBookingMinutes: number
  lowCapacityPercent: number
  defaultTrainCapacity: number
}
export type CapacityLimit = { currentPassengers: number; maxPassengersPerCustomerPerTrip: number }

const languageId = (locale: unknown) => (locale === "en" ? "English" : "Hebrew")

async function rail<T>(path: string, init: { method?: "GET" | "POST"; body?: unknown; cookie?: string } = {}) {
  const key = process.env.RAIL_WEBSITE_API_KEY
  if (!key) return { ok: false, reason: "server" } as const
  let response: Response
  try {
    response = await fetch(`${BASE}${path}`, {
      method: init.method ?? "GET",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Accept: "application/json",
        "Ocp-Apim-Subscription-Key": key,
        // Israel Rail's firewall turns away requests without one
        "User-Agent": "better-rail-web/1.0 (+https://better-rail.co.il)",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.cookie ? { Cookie: init.cookie } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    })
  } catch {
    return { ok: false, reason: "connection" } as const
  }
  // The sign-in cookie lasts 5 minutes; past that, capacity and order calls are rejected
  if (response.status === 401) return { ok: false, reason: "expired" } as const
  const body = (await response.json().catch(() => null)) as T | null
  return { ok: true, response, body } as const
}

/** The `data` of a `{ success, data }` envelope, or Israel Rail's message when it says no. */
function unwrap<T>(body: Envelope<T> | null): VoucherResult<T> {
  if (body?.result?.success) return { ok: true, data: body.result.data }
  return { ok: false, reason: "server", message: body?.result?.errorMessage ?? body?.errorMessages?.[0] ?? undefined }
}

/** A failed call as a result; an expired sign-in also drops our copy of it, since only a new code helps then. */
function fail(call: { ok: false; reason: VoucherFailure["reason"] }): VoucherResult<never> {
  if (call.reason === "expired") deleteCookie(AUTH_COOKIE, { path: "/" })
  return { ok: false, reason: call.reason }
}

function phoneOf(input: unknown) {
  const phone = normalizeIsraeliMobile(String(input ?? ""))
  if (!phone) throw new Error("Invalid phone number")
  return phone
}

function trainOf(data: { trainNumber?: unknown; departureDate?: unknown }) {
  const trainNumber = Number(data.trainNumber)
  const departureDate = String(data.departureDate ?? "")
  if (!Number.isInteger(trainNumber) || trainNumber <= 0) throw new Error("Invalid train number")
  if (!isValidDateKey(departureDate)) throw new Error("Invalid date")
  return { trainNumber, departureDate }
}

/** Booking rules and seats left on every voucher train that day; null when vouchers are off. Needs no sign-in. */
export const getVoucherAvailability = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const date = String((input as { date?: unknown })?.date ?? "")
    if (!isValidDateKey(date)) throw new Error("Invalid date")
    return { date }
  })
  .handler(async ({ data }) => {
    if (!process.env.RAIL_WEBSITE_API_KEY) return null
    // Unlike the other endpoints, `result` here is the list itself
    const config = await rail<{ result?: { key: string; value: string | null }[] | null }>(
      `/configuration/bysystemtype?systemTypeId=${SYSTEM_TYPE}`,
    )
    if (!config.ok) return null
    const values = Object.fromEntries((config.body?.result ?? []).map((entry) => [entry.key, entry.value]))
    if (values.isCapacityLimitionActive !== "true") return null
    const numberOr = (name: string, fallback: number) => Number(values[name]) || fallback

    const capacity = await rail<Envelope<{ trainNumber: number; remaining: number }[]>>(
      `/TripReservation/GetTrainsWithRemainingCapacity?date=${data.date}`,
    )
    const trains = capacity.ok ? unwrap(capacity.body) : null
    return {
      config: {
        bookingWindowHours: numberOr("reservationAvailableTime", 72),
        lateBookingMinutes: numberOr("ReservationMinutesLimit", 60),
        lowCapacityPercent: numberOr("VouchersLimitPercent", 5),
        defaultTrainCapacity: numberOr("DefaultTrainVouchers", 500),
      } satisfies VoucherConfig,
      remaining: trains?.ok ? (trains.data ?? []).map(({ trainNumber, remaining }) => ({ trainNumber, remaining })) : null,
    }
  })

/** Israel Rail texts a 5-digit code to the number. */
export const sendVoucherCode = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const data = (input ?? {}) as { phone?: unknown; locale?: unknown }
    return { phone: phoneOf(data.phone), locale: data.locale }
  })
  .handler(async ({ data }): Promise<VoucherResult<null>> => {
    const call = await rail<Envelope<null>>("/Otp/Send", {
      method: "POST",
      body: { userContact: data.phone, type: "phone", languageId: languageId(data.locale) },
    })
    return call.ok ? unwrap(call.body) : fail(call)
  })

/** Checks the code; on success keeps Israel Rail's sign-in cookie for the next five minutes. */
export const verifyVoucherCode = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const data = (input ?? {}) as { phone?: unknown; code?: unknown; locale?: unknown }
    const code = String(data.code ?? "")
    if (!/^\d{5}$/.test(code)) throw new Error("Invalid code")
    return { phone: phoneOf(data.phone), code, locale: data.locale }
  })
  .handler(async ({ data }): Promise<VoucherResult<null>> => {
    const call = await rail<Envelope<null>>("/Otp/Verify", {
      method: "POST",
      body: { userContact: data.phone, type: "phone", otp: data.code, languageId: languageId(data.locale) },
    })
    if (!call.ok) return fail(call)
    const result = unwrap(call.body)
    if (!result.ok) return result
    // Only the name=value part of each cookie goes back to Israel Rail
    const cookie = call.response.headers
      .getSetCookie()
      .map((line) => line.split(";")[0].trim())
      .filter(Boolean)
      .join("; ")
    if (!cookie) return { ok: false, reason: "server" }
    setCookie(AUTH_COOKIE, cookie, {
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      path: "/",
      maxAge: AUTH_TTL_SECONDS,
    })
    return result
  })

const signedIn = () => getCookie(AUTH_COOKIE) || null

/** How many vouchers the signed-in number already holds on the train, and the per-number cap. */
export const getVoucherLimit = createServerFn({ method: "POST" })
  .validator((input: unknown) => trainOf((input ?? {}) as Record<string, unknown>))
  .handler(async ({ data }): Promise<VoucherResult<CapacityLimit>> => {
    const cookie = signedIn()
    if (!cookie) return { ok: false, reason: "expired" }
    const query = new URLSearchParams({
      trainNumber: String(data.trainNumber),
      departureDate: data.departureDate,
      SystemTypeId: String(SYSTEM_TYPE),
    })
    const call = await rail<Envelope<CapacityLimit>>(`/TripReservation/GetCapacityLimit?${query}`, { cookie })
    if (!call.ok) return fail(call)
    const result = unwrap(call.body)
    return result.ok
      ? {
          ok: true,
          data: {
            currentPassengers: result.data.currentPassengers,
            maxPassengersPerCustomerPerTrip: result.data.maxPassengersPerCustomerPerTrip,
          },
        }
      : result
  })

/** Books the vouchers and returns their confirmation code. Israel Rail also texts it, with a link to cancel. */
export const orderVoucher = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const data = (input ?? {}) as Record<string, unknown>
    const fromStationId = String(data.fromStationId ?? "")
    const toStationId = String(data.toStationId ?? "")
    const passengers = Number(data.passengers)
    if (!getStationById(fromStationId) || !getStationById(toStationId)) throw new Error("Unknown station")
    if (fromStationId !== VOUCHER_STATION_ID && toStationId !== VOUCHER_STATION_ID) throw new Error("Not a voucher trip")
    if (!Number.isInteger(passengers) || passengers < 1 || passengers > MAX_PASSENGERS) throw new Error("Invalid passengers")
    return { ...trainOf(data), fromStationId, toStationId, passengers, locale: data.locale }
  })
  .handler(async ({ data }): Promise<VoucherResult<string>> => {
    const cookie = signedIn()
    if (!cookie) return { ok: false, reason: "expired" }
    const call = await rail<Envelope<{ confirmationCode: string }>>("/TripReservation/OrderSeatForTrip", {
      method: "POST",
      cookie,
      body: {
        fromStation: data.fromStationId,
        toStation: data.toStationId,
        departureDate: data.departureDate,
        numberSeats: data.passengers,
        systemTypeId: String(SYSTEM_TYPE),
        trainNumber: data.trainNumber,
        type: "phone",
        languageId: languageId(data.locale),
      },
    })
    if (!call.ok) return fail(call)
    const result = unwrap(call.body)
    if (!result.ok) return result
    const code = result.data?.confirmationCode
    // rail.co.il treats a non-numeric confirmation code as an error message
    if (!code || !/^\d+$/.test(code)) return { ok: false, reason: "server", message: code || undefined }
    return { ok: true, data: code }
  })
