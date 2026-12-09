import { afterEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { HtmlViewer } from "./html-viewer"

const UPLOADED_HTML = "<h1>Report</h1><script>window.parent.document.title = 'owned'</script>"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("HtmlViewer", () => {
  it.each(["gallery", "inline"] as const)(
    "should render uploaded HTML through srcDoc in an iframe with an empty sandbox when an html attachment opens in the %s variant",
    async (variant) => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(UPLOADED_HTML))
      render(<HtmlViewer url={`https://s3.example/${variant}/report.html`} filename="report.html" variant={variant} />)

      const frame = await screen.findByTitle("report.html")

      expect({
        tag: frame.tagName,
        sandbox: frame.getAttribute("sandbox"),
        srcdoc: frame.getAttribute("srcdoc"),
        src: frame.getAttribute("src"),
      }).toEqual({ tag: "IFRAME", sandbox: "", srcdoc: UPLOADED_HTML, src: null })
    }
  )
})
