import type { RouteItem, Train } from "@/lib/api/types"
import { dateKey, formatClock, isValidClock, isValidDateKey, naiveFromParts, type NaiveTime } from "@/lib/time"

/** Jerusalem – Yitzhak Navon, the only station that requires an entry voucher */
export const VOUCHER_STATION_ID = "680"

/** Normalizes an Israeli mobile number to the 05XXXXXXXX form Israel Rail expects, or null if it isn't one. */
export function normalizeIsraeliMobile(input: string) {
  let digits = input.replace(/\D/g, "")
  if (digits.startsWith("972")) digits = "0" + digits.slice(3)
  return /^05\d{8}$/.test(digits) ? digits : null
}

/** The leg of a route that boards or alights at Yitzhak Navon. */
export const getVoucherTrain = (route: Pick<RouteItem, "trains">): Train | undefined =>
  route.trains.find((train) => train.originStationId === VOUCHER_STATION_ID || train.destinationStationId === VOUCHER_STATION_ID)

/**
 * Mirrors rail.co.il (and the mobile app): a voucher can be booked from `bookingWindowHours` before departure until
 * `lateBookingMinutes` after arrival. All times are naive Israel wall-clock values.
 */
export function isVoucherBookable(
  train: Pick<Train, "departureTime" | "arrivalTime">,
  config: { bookingWindowHours: number; lateBookingMinutes: number },
  now: NaiveTime,
) {
  const opensAt = train.departureTime - config.bookingWindowHours * 60 * 60 * 1000
  const closesAt = train.arrivalTime + config.lateBookingMinutes * 60 * 1000
  return now >= opensAt && now <= closesAt
}

export type StoredVoucher = {
  confirmationCode: string
  trainNumber: number
  /** yyyy-MM-dd, as Israel Rail keys the train */
  departureDate: string
  departureTime: NaiveTime
  arrivalTime: NaiveTime
  fromStationId: string
  toStationId: string
  passengers: number
  createdAt: number
}

/** The trip a voucher for this train leg is ordered for. */
export const voucherTrip = (train: Train) => ({
  trainNumber: train.trainNumber,
  departureDate: dateKey(train.departureTime),
  fromStationId: train.originStationId,
  toStationId: train.destinationStationId,
})

/**
 * The newest voucher held for this leg. Israel Rail orders them per station pair, but a voucher on the same train counts
 * when only the non-Navon end differs (every trip has Navon on one end, so sharing either end means sharing that one).
 */
export function findVoucher(vouchers: StoredVoucher[], train: Train) {
  const trip = voucherTrip(train)
  return vouchers
    .filter(
      (v) =>
        v.trainNumber === trip.trainNumber &&
        v.departureDate === trip.departureDate &&
        (v.fromStationId === trip.fromStationId || v.toStationId === trip.toStationId),
    )
    .sort((a, b) => b.createdAt - a.createdAt)[0]
}

/** Error codes Israel Rail sends that have their own text; other UPPER_SNAKE codes aren't meant for people. */
export const KNOWN_VOUCHER_ERRORS = ["INVALID_OTP", "OTP_NOT_FOUND", "MAX_PASSENGERS_PER_TRIP_EXCEEDED"] as const

/** Groups of four, like the mobile app shows the confirmation code. */
export const formatConfirmationCode = (code: string) => code.replace(/(\d{4})(?=\d)/g, "$1 ")

/** What a voucher link carries: enough to show the pass on another device, which has nothing in its own storage. */
export type SharedVoucher = Omit<StoredVoucher, "arrivalTime" | "createdAt">

/** Path of the page that shows a voucher from a link. */
export const VOUCHER_PAGE_PATH = "/voucher"

/**
 * The voucher goes after `#`, which browsers never send to a server.
 * Short keys keep the link QR small enough to scan off a laptop screen.
 */
export const voucherToHash = (v: SharedVoucher) =>
  new URLSearchParams({
    c: v.confirmationCode,
    t: String(v.trainNumber),
    d: v.departureDate,
    h: formatClock(v.departureTime),
    f: v.fromStationId,
    to: v.toStationId,
    n: String(v.passengers),
  }).toString()

/** Reads a link's `#…` back; anything malformed is undefined rather than a half-filled pass. */
export function voucherFromHash(hash: string): SharedVoucher | undefined {
  const p = new URLSearchParams(hash.replace(/^#/, ""))
  const [code, train, date, time, from, to, passengers] = ["c", "t", "d", "h", "f", "to", "n"].map((key) => p.get(key) ?? "")
  // isValidDateKey alone lets 2026-13-45 through (it rolls over), so the date must also survive a round trip.
  const realDate = isValidDateKey(date) && dateKey(naiveFromParts(date, "00:00")) === date
  if (!/^\d{4,20}$/.test(code) || !/^\d{1,6}$/.test(train) || !realDate || !isValidClock(time)) return
  if (!/^\d{1,6}$/.test(from) || !/^\d{1,6}$/.test(to) || !/^([1-9]|10)$/.test(passengers)) return
  return {
    confirmationCode: code,
    trainNumber: Number(train),
    departureDate: date,
    departureTime: naiveFromParts(date, time),
    fromStationId: from,
    toStationId: to,
    passengers: Number(passengers),
  }
}
