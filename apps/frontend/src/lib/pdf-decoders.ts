import jbig2 from "pdfjs-dist/wasm/jbig2.wasm?url"
import openjpeg from "pdfjs-dist/wasm/openjpeg.wasm?url"

const DECODER_URLS: Record<string, string> = {
  "jbig2.wasm": jbig2,
  "openjpeg.wasm": openjpeg,
}

export class PdfDecoderFactory {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const url = DECODER_URLS[filename]
    if (!url) throw new Error(`No bundled PDF decoder for ${filename}`)
    const response = await fetch(url)
    if (!response.ok) throw new Error(`PDF decoder ${filename} failed to load: ${response.status}`)
    return new Uint8Array(await response.arrayBuffer())
  }
}
