import { describe, expect, it } from "bun:test"
import JSZip from "jszip"
import { extractWord } from "./extractor"

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const RELATIONSHIPS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const PACKAGE = "http://schemas.openxmlformats.org/package/2006"

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
const cell = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`

async function docx(): Promise<Buffer> {
  const zip = new JSZip()
  zip.file(
    "[Content_Types].xml",
    `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
  )
  zip.file(
    "_rels/.rels",
    `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELATIONSHIPS}/officeDocument" Target="word/document.xml"/></Relationships>`
  )
  zip.file(
    "docProps/core.xml",
    `<cp:coreProperties xmlns:cp="${PACKAGE}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"><dc:creator>Test Author</dc:creator><dcterms:created>2026-01-02T03:04:05Z</dcterms:created><dcterms:modified>2026-02-03T04:05:06Z</dcterms:modified></cp:coreProperties>`
  )
  zip.file(
    "docProps/app.xml",
    `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>3</Pages></Properties>`
  )
  zip.file(
    "word/document.xml",
    `<w:document ${W}><w:body>${paragraph("Räksmörgås for 5 €")}<w:tbl><w:tr>${cell("Region")}${cell("Revenue")}</w:tr><w:tr>${cell("Scandinavia")}${cell("5")}</w:tr></w:tbl><w:p><w:r><w:t>before</w:t><w:br/><w:t>after</w:t></w:r></w:p></w:body></w:document>`
  )
  zip.file("word/media/image1.png", Buffer.from("png"))
  return zip.generateAsync({ type: "nodebuffer" })
}

describe("extractWord", () => {
  it("should read text, properties and embedded images from a docx file", async () => {
    const extracted = await extractWord(await docx(), "docx")

    expect(extracted).toEqual({
      text: expect.stringMatching(
        /^Räksmörgås for 5 €\n+\| Region \| Revenue \|\s*\n\| Scandinavia \| 5 \|\s*\n+before\nafter$/
      ),
      images: [{ data: Buffer.from("png"), mimeType: "image/png", index: 0 }],
      properties: {
        author: "Test Author",
        createdAt: new Date("2026-01-02T03:04:05Z"),
        modifiedAt: new Date("2026-02-03T04:05:06Z"),
        pageCount: 3,
      },
    })
  })
})
