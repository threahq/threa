import { afterEach, describe, expect, it } from "vitest"
import { useLayoutEffect } from "react"
import { render, screen } from "@testing-library/react"
import { clearDecryptCache, getCachedDecryption, seedDecryption } from "@/lib/crypto/decrypt-cache"
import { useDecryptionsVersion } from "./use-decryptions-version"

const EVENT_ID = "evt_synthetic"

function Reader() {
  useDecryptionsVersion([EVENT_ID])
  return <span>{getCachedDecryption(EVENT_ID)?.status ?? "missing"}</span>
}

function SeedBeforeSubscribe() {
  useLayoutEffect(() => {
    seedDecryption(EVENT_ID, { contentMarkdown: "hello", contentJson: { type: "doc", content: [] } })
  }, [])
  return null
}

afterEach(() => {
  clearDecryptCache()
})

describe("useDecryptionsVersion", () => {
  it("should re-render when an entry lands between render and subscribe", () => {
    render(
      <>
        <Reader />
        <SeedBeforeSubscribe />
      </>
    )

    expect(screen.getByText("decrypted")).toBeInTheDocument()
  })
})
