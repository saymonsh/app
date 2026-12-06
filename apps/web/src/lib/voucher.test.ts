import { describe, expect, test } from "bun:test"
import type { Train } from "@/lib/api/types"
import { naiveFromParts } from "@/lib/time"
import {
  findVoucher,
  formatConfirmationCode,
  getVoucherTrain,
  isVoucherBookable,
  normalizeIsraeliMobile,
  voucherFromHash,
  voucherToHash,
  type StoredVoucher,
} from "./voucher"

const train = (from: string, to: string, number = 101) =>
  ({
    trainNumber: number,
    originStationId: from,
    destinationStationId: to,
    departureTime: naiveFromParts("2026-12-08", "08:00"),
    arrivalTime: naiveFromParts("2026-12-08", "08:40"),
  }) as Train

describe("normalizeIsraeliMobile", () => {
  test("accepts local and international forms", () => {
    expect(normalizeIsraeliMobile("050-123-4567")).toBe("0501234567")
    expect(normalizeIsraeliMobile("+972 50 123 4567")).toBe("0501234567")
  })
  test("rejects landlines and short numbers", () => {
    expect(normalizeIsraeliMobile("02-6234567")).toBeNull()
    expect(normalizeIsraeliMobile("050123456")).toBeNull()
  })
})

describe("getVoucherTrain", () => {
  test("finds the leg that touches Yitzhak Navon", () => {
    const leg = train("3700", "680", 7)
    expect(getVoucherTrain({ trains: [train("4600", "3700"), leg] })).toBe(leg)
    expect(getVoucherTrain({ trains: [train("4600", "3700")] })).toBeUndefined()
  })
})

describe("isVoucherBookable", () => {
  const config = { bookingWindowHours: 72, lateBookingMinutes: 60 }
  const leg = train("680", "3700")
  test("opens 72 hours before departure and closes an hour after arrival", () => {
    expect(isVoucherBookable(leg, config, naiveFromParts("2026-12-05", "08:00"))).toBe(true)
    expect(isVoucherBookable(leg, config, naiveFromParts("2026-12-05", "07:59"))).toBe(false)
    expect(isVoucherBookable(leg, config, naiveFromParts("2026-12-08", "09:40"))).toBe(true)
    expect(isVoucherBookable(leg, config, naiveFromParts("2026-12-08", "09:41"))).toBe(false)
  })
})

describe("findVoucher", () => {
  const held = (from: string, to: string, createdAt: number): StoredVoucher => ({
    confirmationCode: String(createdAt),
    trainNumber: 101,
    departureDate: "2026-12-08",
    departureTime: 0,
    arrivalTime: 0,
    fromStationId: from,
    toStationId: to,
    passengers: 1,
    createdAt,
  })
  test("matches the same train when only the non-Navon end differs, newest first", () => {
    const vouchers = [held("3700", "680", 1), held("4600", "680", 2)]
    expect(findVoucher(vouchers, train("3700", "680"))?.createdAt).toBe(2)
    expect(findVoucher(vouchers, train("680", "3700"))).toBeUndefined()
    expect(findVoucher(vouchers, train("3700", "680", 102))).toBeUndefined()
  })
})

test("formatConfirmationCode groups by four", () => {
  expect(formatConfirmationCode("123456789")).toBe("1234 5678 9")
})

describe("voucher links", () => {
  const shared = {
    confirmationCode: "987654321",
    trainNumber: 101,
    departureDate: "2026-12-07",
    departureTime: naiveFromParts("2026-12-07", "08:00"),
    fromStationId: "3700",
    toStationId: "680",
    passengers: 2,
  }
  test("round-trips through the #fragment", () => {
    expect(voucherFromHash("#" + voucherToHash(shared))).toEqual(shared)
  })
  test("rejects a cut or tampered link", () => {
    const hash = voucherToHash(shared)
    expect(voucherFromHash(hash.replace(/&n=2$/, ""))).toBeUndefined()
    expect(voucherFromHash(hash.replace("c=987654321", "c=98a"))).toBeUndefined()
    expect(voucherFromHash(hash.replace("h=08%3A00", "h=25%3A00"))).toBeUndefined()
    expect(voucherFromHash(hash.replace("n=2", "n=0"))).toBeUndefined()
    expect(voucherFromHash(hash.replace("d=2026-12-07", "d=2026-13-45"))).toBeUndefined()
    expect(voucherFromHash("")).toBeUndefined()
  })
})
