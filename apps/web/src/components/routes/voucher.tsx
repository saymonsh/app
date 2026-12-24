import { useEffect, useRef, useState, type FormEvent } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Printer, Share2, Ticket } from "lucide-react"
import { QRCode } from "@ttsalpha/qrcode"
import type { RouteItem, Train } from "@/lib/api/types"
import {
  getVoucherAvailability,
  getVoucherLimit,
  orderVoucher,
  sendVoucherCode,
  verifyVoucherCode,
  type VoucherFailure,
  type VoucherResult,
} from "@/lib/api/voucher"
import {
  findVoucher,
  formatConfirmationCode,
  getVoucherTrain,
  isVoucherBookable,
  KNOWN_VOUCHER_ERRORS,
  normalizeIsraeliMobile,
  voucherTrip,
  VOUCHER_STATION_ID,
  type StoredVoucher,
} from "@/lib/voucher"
import { storedVouchers, voucherPhone } from "@/lib/storage"
import { useStoredVouchers } from "@/hooks/use-stored"
import { dateKey, formatClock, naiveNow } from "@/lib/time"
import { trackEvent } from "@/lib/analytics"
import { dir, useLocale, useT, type TranslationKey } from "@/i18n"
import { Tooltip } from "../tooltip"

const CODE_LENGTH = 5
const RESEND_COOLDOWN_SECONDS = 30

const availabilityKey = (date: string) => ["voucher-availability", date]

type T = ReturnType<typeof useT>

/** User-facing text for a failed voucher call; Israel Rail's free text is already localized. */
function failureText(t: T, failure: VoucherFailure | null | undefined) {
  if (!failure) return t("voucher.genericError")
  if (failure.reason === "connection") return t("voucher.connectionError")
  if (failure.reason === "expired") return t("voucher.codeExpired")
  const message = failure.message
  if (message && (KNOWN_VOUCHER_ERRORS as readonly string[]).includes(message))
    return t(`voucher.error.${message}` as TranslationKey)
  return message && !/^[A-Z_]+$/.test(message) ? message : t("voucher.genericError")
}

/** A dropped connection to our own server reads like one to Israel Rail. */
async function call<R>(run: () => Promise<VoucherResult<R>>): Promise<VoucherResult<R>> {
  try {
    return await run()
  } catch {
    return { ok: false, reason: "connection" }
  }
}

/** The Jerusalem voucher for a route's Yitzhak Navon leg: what's left, the booking flow, and the voucher once booked. */
export function VoucherCard({ route }: { route: RouteItem }) {
  const t = useT()
  const train = getVoucherTrain(route)
  const date = train ? dateKey(train.departureTime) : ""
  const held = useStoredVouchers()
  const voucher = train ? findVoucher(held, train) : undefined
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)

  const { data: availability } = useQuery({
    queryKey: availabilityKey(date),
    queryFn: () => getVoucherAvailability({ data: { date } }),
    enabled: !!train && !voucher,
    staleTime: 60_000,
    retry: false,
  })

  if (!train) return null

  const config = availability?.config
  const remaining = availability?.remaining?.find((entry) => entry.trainNumber === train.trainNumber)?.remaining
  const bookable = !!config && isVoucherBookable(train, config, naiveNow())
  if (!voucher && !bookable) return null

  const low = config && remaining !== undefined && remaining <= (config.defaultTrainCapacity * config.lowCapacityPercent) / 100
  const title = t(train.originStationId === VOUCHER_STATION_ID ? "voucher.titleFrom" : "voucher.titleTo")
  const status = voucher
    ? voucher.passengers === 1
      ? t("voucher.bookedOne")
      : t("voucher.bookedMany", { count: voucher.passengers })
    : remaining === 0
      ? t("voucher.soldOut")
      : remaining !== undefined
        ? t(low ? "voucher.almostSoldOut" : "voucher.seatsAvailable", { count: remaining })
        : null

  const subtitle = t("voucher.trainOnDate", {
    trainNumber: train.trainNumber,
    date: date.split("-").reverse().join("."),
    departure: formatClock(train.departureTime),
  })

  const show = () => {
    setOpen(true)
    dialog.current?.showModal()
    if (!voucher) trackEvent("voucher_started")
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-4 py-3">
      <div className="flex items-center gap-3">
        <Ticket className="size-5 shrink-0 text-brand-text" aria-hidden="true" />
        <div>
          <p className="text-[15px] font-semibold">{title}</p>
          {status && <p className={remaining === 0 && !voucher ? "text-[13px] text-danger-text" : "text-[13px] text-muted"}>{status}</p>}
        </div>
      </div>
      {(voucher || remaining !== 0) && (
        <button type="button" className={voucher ? "btn-secondary" : "btn-primary"} onClick={show}>
          {t(voucher ? "voucher.show" : "voucher.book")}
        </button>
      )}
      <dialog
        ref={dialog}
        aria-label={title}
        onClose={() => setOpen(false)}
        className="m-auto w-[min(92vw,420px)] rounded-2xl border border-line bg-surface p-0 text-text shadow-pop backdrop:bg-overlay"
      >
        {open && (
          <div className="voucher-print flex flex-col gap-4 p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[18px] font-bold">{title}</h3>
                <p className="text-[13px] text-muted">{subtitle}</p>
              </div>
              <button type="button" className="btn-ghost px-3 py-1.5 print:hidden" onClick={() => dialog.current?.close()}>
                {t("voucher.close")}
              </button>
            </div>
            {voucher ? (
              <VoucherTicket voucher={voucher} title={title} subtitle={subtitle} onRemoved={() => dialog.current?.close()} />
            ) : (
              <BookingFlow train={train} remaining={remaining} />
            )}
          </div>
        )}
      </dialog>
    </div>
  )
}

function BookingFlow({ train, remaining }: { train: Train; remaining: number | undefined }) {
  const [phone, setPhone] = useState<string | null>(null)
  const [verified, setVerified] = useState(false)
  const [expired, setExpired] = useState(false)
  // Israel Rail signs the number in for 5 minutes; past that only a new code helps, so start over from the number
  const restart = () => {
    setVerified(false)
    setPhone(null)
    setExpired(true)
  }
  if (!phone) return <PhoneStep onSent={setPhone} expired={expired} />
  if (!verified) return <CodeStep phone={phone} onVerified={() => setVerified(true)} onChangeNumber={() => setPhone(null)} />
  return <PassengersStep train={train} remaining={remaining} onExpired={restart} />
}

function PhoneStep({ onSent, expired }: { onSent: (phone: string) => void; expired: boolean }) {
  const t = useT()
  const locale = useLocale()
  const [phone, setPhone] = useState(() => voucherPhone.get())
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(() => (expired ? t("voucher.codeExpired") : null))

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (sending) return
    const normalized = normalizeIsraeliMobile(phone)
    if (!normalized) return setError(t("voucher.invalidPhone"))
    setError(null)
    setSending(true)
    const result = await call(() => sendVoucherCode({ data: { phone: normalized, locale } }))
    setSending(false)
    if (!result.ok) return setError(failureText(t, result))
    voucherPhone.set(normalized)
    trackEvent("voucher_code_sent")
    onSent(normalized)
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
      <label className="flex flex-col gap-1">
        <span className="text-[17px] font-bold">{t("voucher.phoneTitle")}</span>
        <span className="text-[14px] text-muted">{t("voucher.phoneHint")}</span>
        <input
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          autoFocus
          dir="ltr"
          value={phone}
          onChange={(event) => {
            setPhone(event.target.value)
            setError(null)
          }}
          placeholder="050-123-4567"
          aria-invalid={!!error}
          aria-describedby="voucher-phone-error"
          className="mt-2 h-12 rounded-xl border border-line bg-surface-2 px-4 text-start text-[18px] font-semibold tabular-nums aria-invalid:border-danger"
        />
      </label>
      <p id="voucher-phone-error" role="alert" className="min-h-5 text-[13px] font-semibold text-danger-text">
        {error}
      </p>
      <button type="submit" className="btn-primary" disabled={sending || !phone}>
        {t("voucher.sendCode")}
      </button>
      <p className="text-center text-[12px] text-muted">{t("voucher.privacyNote")}</p>
    </form>
  )
}

function CodeStep({ phone, onVerified, onChangeNumber }: { phone: string; onVerified: () => void; onChangeNumber: () => void }) {
  const t = useT()
  const locale = useLocale()
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [resendIn, setResendIn] = useState(RESEND_COOLDOWN_SECONDS)
  // A fast second submit would verify a spent code, which fails
  const verifying = useRef(false)
  // The button only disables after a render, and each extra click would text another code
  const resending = useRef(false)

  useEffect(() => {
    if (resendIn <= 0) return
    const timer = setTimeout(() => setResendIn((seconds) => seconds - 1), 1000)
    return () => clearTimeout(timer)
  }, [resendIn])

  const verify = async (value: string) => {
    if (verifying.current || value.length !== CODE_LENGTH) return
    verifying.current = true
    setBusy(true)
    setError(null)
    const result = await call(() => verifyVoucherCode({ data: { phone, code: value, locale } }))
    verifying.current = false
    setBusy(false)
    if (!result.ok) {
      setCode("")
      return setError(failureText(t, result))
    }
    trackEvent("voucher_code_verified")
    onVerified()
  }

  const resend = async () => {
    if (resending.current) return
    resending.current = true
    setError(null)
    setNotice(null)
    setResendIn(RESEND_COOLDOWN_SECONDS)
    const result = await call(() => sendVoucherCode({ data: { phone, locale } }))
    resending.current = false
    if (!result.ok) {
      setResendIn(0)
      return setError(failureText(t, result))
    }
    setNotice(t("voucher.codeResent"))
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        verify(code)
      }}
      className="flex flex-col gap-3"
      noValidate
    >
      <label className="flex flex-col gap-1">
        <span className="text-[17px] font-bold">{t("voucher.codeTitle")}</span>
        {/* ph-no-capture: PostHog records the text of what is clicked, and this has the phone number in it */}
        <span className="ph-no-capture text-[14px] text-muted">
          {/* Isolated left to right, so the dashes don't reorder the groups inside Hebrew */}
          {t("voucher.codeSentTo", { phone: `⁦${phone.slice(0, 3)}-${phone.slice(3, 6)}-${phone.slice(6)}⁩` })}
        </span>
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          dir="ltr"
          maxLength={CODE_LENGTH}
          value={code}
          disabled={busy}
          autoFocus
          onChange={(event) => {
            const value = event.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH)
            setCode(value)
            setError(null)
            if (value.length === CODE_LENGTH) verify(value)
          }}
          aria-invalid={!!error}
          aria-describedby="voucher-code-error"
          className="mt-2 h-12 rounded-xl border border-line bg-surface-2 px-4 text-center text-[22px] font-semibold tracking-[0.4em] tabular-nums aria-invalid:border-danger"
        />
      </label>
      <p id="voucher-code-error" role="alert" className="min-h-5 text-center text-[13px] font-semibold text-danger-text">
        {error}
      </p>
      <button type="submit" className="btn-primary" disabled={busy || code.length !== CODE_LENGTH}>
        {t("voucher.verify")}
      </button>
      <div className="flex flex-wrap justify-center gap-x-4 text-[14px]">
        <button type="button" className="btn-ghost px-2 py-1" onClick={onChangeNumber} disabled={busy}>
          {t("voucher.changeNumber")}
        </button>
        <button type="button" className="btn-ghost px-2 py-1" onClick={resend} disabled={busy || resendIn > 0}>
          {resendIn > 0 ? t("voucher.resendIn", { seconds: resendIn }) : t("voucher.resend")}
        </button>
      </div>
      <p role="status" className="text-center text-[13px] text-success-text">
        {notice}
      </p>
    </form>
  )
}

function PassengersStep({ train, remaining, onExpired }: { train: Train; remaining: number | undefined; onExpired: () => void }) {
  const t = useT()
  const locale = useLocale()
  const queryClient = useQueryClient()
  const trip = voucherTrip(train)
  const [selected, setSelected] = useState(1)
  const [ordering, setOrdering] = useState(false)
  // A double click would order twice, and the extra vouchers can only be cancelled by SMS
  const orderingRef = useRef(false)
  const [error, setError] = useState<string | null>(null)

  const limit = useQuery({
    queryKey: ["voucher-limit", trip.trainNumber, trip.departureDate],
    queryFn: () => call(() => getVoucherLimit({ data: trip })),
    retry: false,
    gcTime: 0,
  })

  const limitExpired = limit.data?.ok === false && limit.data.reason === "expired"
  useEffect(() => {
    if (limitExpired) onExpired()
  }, [limitExpired, onExpired])

  if (limit.isPending) return <p className="text-center text-muted">…</p>
  if (!limit.data?.ok) return <p className="text-center text-[14px] font-semibold text-danger-text">{failureText(t, limit.data)}</p>

  const forPhone = Math.max(0, limit.data.data.maxPassengersPerCustomerPerTrip - limit.data.data.currentPassengers)
  const max = remaining !== undefined ? Math.min(forPhone, remaining) : forPhone
  if (max === 0) return <p className="text-[14px]">{t("voucher.noneLeftForPhone")}</p>
  // The cap can drop after a pick, so what's shown is also what's ordered
  const passengers = Math.max(1, Math.min(selected, max))

  const order = async () => {
    if (orderingRef.current) return
    orderingRef.current = true
    setOrdering(true)
    setError(null)
    const result = await call(() => orderVoucher({ data: { ...trip, passengers, locale } }))
    if (!result.ok) {
      if (result.reason === "expired") return onExpired()
      orderingRef.current = false
      setOrdering(false)
      return setError(failureText(t, result))
    }
    const now = naiveNow()
    storedVouchers.add(
      {
        ...trip,
        confirmationCode: result.data,
        departureTime: train.departureTime,
        arrivalTime: train.arrivalTime,
        passengers,
        createdAt: Date.now(),
      } satisfies StoredVoucher,
      now,
    )
    queryClient.invalidateQueries({ queryKey: availabilityKey(trip.departureDate) })
    trackEvent("voucher_booked", { passengers })
  }

  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-2">
        <span className="text-[17px] font-bold">{t("voucher.passengers")}</span>
        <input
          type="number"
          min={1}
          max={max}
          value={passengers}
          onChange={(event) => setSelected(Number(event.target.value) || 1)}
          className="h-12 w-24 rounded-xl border border-line bg-surface-2 px-3 text-center text-[20px] font-semibold tabular-nums"
        />
        <span className="text-[13px] text-muted">{t("voucher.upTo", { count: max })}</span>
      </label>
      <p role="alert" className="min-h-5 text-[13px] font-semibold text-danger-text">
        {error}
      </p>
      <button type="button" className="btn-primary" onClick={order} disabled={ordering}>
        {t("voucher.orderVouchers")}
      </button>
    </div>
  )
}

function VoucherTicket({
  voucher,
  title,
  subtitle,
  onRemoved,
}: {
  voucher: StoredVoucher
  title: string
  subtitle: string
  onRemoved: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const qr = useRef<HTMLDivElement>(null)
  const image = useRef<Promise<File | null> | null>(null)
  // No image (the drawing failed) means no share button, rather than a button that does nothing.
  const [hasImage, setHasImage] = useState(true)
  const passengers = voucher.passengers === 1 ? t("voucher.forOne") : t("voucher.forMany", { count: voucher.passengers })
  const code = formatConfirmationCode(voucher.confirmationCode)

  const remove = () => {
    if (!window.confirm(t("voucher.removeConfirm"))) return
    storedVouchers.remove(voucher.confirmationCode, naiveNow())
    trackEvent("voucher_removed")
    onRemoved()
  }

  // Drawn ahead of time: Safari only opens the share sheet if share() runs right on the tap, not after awaiting a render.
  const lines = { title, subtitle, codeLabel: t("voucher.confirmationCode"), code, passengers, hint: t("voucher.cancelHint") }
  const key = JSON.stringify(lines)
  useEffect(() => {
    const svg = qr.current?.querySelector("svg")
    const drawn = svg ? drawVoucherImage(svg, JSON.parse(key), dir(locale), `voucher-${voucher.trainNumber}-${voucher.departureDate}.png`) : null
    image.current = drawn
    if (!drawn) setHasImage(false)
    else void drawn.then((file) => image.current === drawn && setHasImage(file !== null))
  }, [key, locale, voucher.trainNumber, voucher.departureDate])

  const share = async () => {
    const file = await image.current
    if (!file) return
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title })
        trackEvent("voucher_shared")
        return
      } catch (error) {
        // Closing the share sheet is a choice, not a failure; anything else falls back to saving the image.
        if (error instanceof DOMException && error.name === "AbortError") return
      }
    }
    const url = URL.createObjectURL(file)
    const link = Object.assign(document.createElement("a"), { href: url, download: file.name })
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
    trackEvent("voucher_image_saved")
  }

  return (
    <div className="flex flex-col items-center gap-3 text-center">
      {/* Same library and settings as the app's voucher screen; white in dark mode too, so scanners keep the contrast */}
      <div ref={qr} className="rounded-xl bg-white p-3">
        <QRCode
          value={voucher.confirmationCode}
          size={180}
          margin={0}
          qr={{ errorCorrectionLevel: "M" }}
          backgroundColor="white"
          dotColor="black"
          ariaLabel={t("voucher.confirmationCode")}
          aria-hidden
        />
      </div>
      <p className="text-[13px] text-muted">{t("voucher.confirmationCode")}</p>
      <p dir="ltr" className="select-all text-[30px] font-bold tracking-wider tabular-nums">
        {code}
      </p>
      <p className="text-[15px] font-semibold">{passengers}</p>
      <p className="text-[13px] text-muted">{t("voucher.cancelHint")}</p>
      {/* mb-6 leaves room for the tooltip bubble, which opens below the buttons, above the remove link */}
      <div className="mb-6 flex items-center gap-1 print:hidden">
        {hasImage && (
          <Tooltip label={t("voucher.share")}>
            <button type="button" onClick={share} className="icon-btn" aria-label={t("voucher.share")}>
              <Share2 className="size-5" />
            </button>
          </Tooltip>
        )}
        <Tooltip label={t("voucher.print")}>
          <button type="button" onClick={() => window.print()} className="icon-btn" aria-label={t("voucher.print")}>
            <Printer className="size-5" />
          </button>
        </Tooltip>
      </div>
      <button type="button" className="btn-ghost px-2 py-1 text-[13px] print:hidden" onClick={remove}>
        {t("voucher.removeCancelled")}
      </button>
    </div>
  )
}

/** A PNG of the pass (title, train, QR, code, passengers) on white, for sharing to a phone's gallery or a chat. */
async function drawVoucherImage(
  svg: SVGSVGElement,
  lines: { title: string; subtitle: string; codeLabel: string; code: string; passengers: string; hint: string },
  direction: CanvasDirection,
  name: string,
): Promise<File | null> {
  try {
    const qrUrl = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }))
    const qr = new Image()
    qr.src = qrUrl
    await Promise.all([qr.decode(), document.fonts.ready]).finally(() => URL.revokeObjectURL(qrUrl))

    const width = 600
    const height = 640
    const scale = 2
    const canvas = Object.assign(document.createElement("canvas"), { width: width * scale, height: height * scale })
    const ctx = canvas.getContext("2d")
    if (!ctx) return null
    ctx.scale(scale, scale)
    ctx.fillStyle = "#fff"
    ctx.fillRect(0, 0, width, height)
    ctx.textAlign = "center"
    ctx.direction = direction
    const text = (value: string, y: number, font: string, color = "#000", dir: CanvasDirection = direction) => {
      ctx.font = `${font} Heebo, system-ui, sans-serif`
      ctx.fillStyle = color
      ctx.direction = dir
      ctx.fillText(value, width / 2, y, width - 48)
    }
    text(lines.title, 60, "bold 28px")
    text(lines.subtitle, 96, "18px", "#555")
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(qr, (width - 300) / 2, 124, 300, 300)
    text(lines.codeLabel, 466, "16px", "#555")
    text(lines.code, 516, "bold 44px", "#000", "ltr")
    text(lines.passengers, 560, "bold 20px")
    text(lines.hint, 600, "15px", "#555")

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"))
    return blob && new File([blob], name, { type: "image/png" })
  } catch {
    return null
  }
}
