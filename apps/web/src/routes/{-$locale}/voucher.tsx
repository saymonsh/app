import { useEffect, useState } from "react"
import { createFileRoute } from "@tanstack/react-router"
import { ContentPage } from "@/components/content-page"
import { VoucherPass, voucherTitleKey } from "@/components/routes/voucher"
import { resolveLocale, translate, useT } from "@/i18n"
import { cacheHeaders, pageHead } from "@/lib/seo"
import { adoptVoucherHash, sharedVoucherHash } from "@/lib/storage"
import { formatClock } from "@/lib/time"
import { VOUCHER_PAGE_PATH, voucherFromHash, type SharedVoucher } from "@/lib/voucher"

/**
 * Opens a voucher from a link (the "Open on phone" QR, or a shared message) on a device that didn't book it.
 * The voucher comes from the link's `#…`, which the head script in __root.tsx has already moved into sessionStorage.
 */
export const Route = createFileRoute("/{-$locale}/voucher")({
  head: ({ params }) => {
    const locale = resolveLocale(params.locale) ?? "he"
    return pageHead({
      locale,
      path: VOUCHER_PAGE_PATH,
      title: translate(locale, "voucher.pageTitle"),
      description: translate(locale, "voucher.pageDescription"),
      noindex: true,
    })
  },
  headers: () => cacheHeaders(3600, 86400),
  component: VoucherPage,
})

function VoucherPage() {
  const t = useT()
  // undefined until the browser has read the link; the server has nothing to render here.
  const [voucher, setVoucher] = useState<SharedVoucher | null>()
  useEffect(() => {
    const read = () => {
      adoptVoucherHash()
      setVoucher(voucherFromHash(sharedVoucherHash()) ?? null)
    }
    read()
    window.addEventListener("hashchange", read)
    return () => window.removeEventListener("hashchange", read)
  }, [])

  if (voucher === undefined) return null
  if (!voucher) {
    return (
      <ContentPage title={t("voucher.pageTitle")}>
        <p className="site-page-content-text">{t("voucher.linkInvalid")}</p>
      </ContentPage>
    )
  }
  return (
    <div className="voucher-print mx-auto flex w-[min(92vw,420px)] flex-col gap-4 py-8">
      <div className="text-center">
        <h1 className="text-[22px] font-bold">{t(voucherTitleKey(voucher))}</h1>
        <p className="text-[14px] text-muted">
          {t("voucher.trainOnDate", {
            trainNumber: voucher.trainNumber,
            date: voucher.departureDate.split("-").reverse().join("."),
            departure: formatClock(voucher.departureTime),
          })}
        </p>
      </div>
      <VoucherPass voucher={voucher} />
    </div>
  )
}
