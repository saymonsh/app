import { describe, expect, test } from "bun:test"
import { POSTHOG_SNIPPET, STRIP_VOUCHER_HASH } from "./analytics"

describe("PostHog voucher privacy", () => {
  const strip = new Function(`return ${STRIP_VOUCHER_HASH}`)() as (e: unknown) => any

  test("drops the voucher after # from every URL an event carries", () => {
    const out = strip({
      event: "$pageview",
      properties: { $current_url: "https://better-rail.co.il/en/voucher#c=987654321&n=1", $pathname: "/en/voucher", n: 2 },
      $set_once: { $initial_current_url: "https://better-rail.co.il/voucher/#c=987654321" },
    })
    expect(out.properties.$current_url).toBe("https://better-rail.co.il/en/voucher")
    expect(out.properties.n).toBe(2)
    expect(out.$set_once.$initial_current_url).toBe("https://better-rail.co.il/voucher/")
  })

  test("leaves other pages' hashes alone and passes a null event through", () => {
    expect(strip({ properties: { $current_url: "https://better-rail.co.il/routes#top" } }).properties.$current_url).toBe(
      "https://better-rail.co.il/routes#top",
    )
    expect(strip(null)).toBeNull()
  })

  test("the snippet hands it to posthog.init", () => {
    expect(POSTHOG_SNIPPET).toContain(`before_send:${STRIP_VOUCHER_HASH}`)
    expect(() => new Function(POSTHOG_SNIPPET)).not.toThrow()
  })
})
