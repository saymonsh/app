import type { RouteItem, Train } from "@/lib/api/types"
import { dateKey, type NaiveTime } from "@/lib/time"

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
