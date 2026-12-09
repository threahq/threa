import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import { PdfViewer } from "./pdf-viewer"

const PDF_URL = "https://s3.example/report.pdf"

describe("PdfViewer", () => {
  it.each(["gallery", "inline"] as const)(
    "should render the desktop PDF iframe without a sandbox attribute when variant is %s",
    (variant) => {
      render(<PdfViewer url={PDF_URL} filename="report.pdf" variant={variant} />)

      const frame = screen.getByTitle("report.pdf")

      expect({ src: frame.getAttribute("src"), sandbox: frame.hasAttribute("sandbox") }).toEqual({
        src: PDF_URL,
        sandbox: false,
      })
    }
  )
})
