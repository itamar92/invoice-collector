export class PdfError extends Error {
  constructor(public code: 'unreadable_pdf', message: string) {
    super(message);
    this.name = 'PdfError';
  }
}

const MIN_CHARS_PER_PAGE = 40;
/** A page with less text than this that also draws a large picture is a scan with a text footer or stamp. */
const MAX_CHARS_IMAGE_PAGE = 300;
/** Pixels of a picture big enough to be the page itself rather than a logo (about 450x450). */
const MIN_PAGE_IMAGE_PIXELS = 200_000;

/** True when the page paints an image of at least MIN_PAGE_IMAGE_PIXELS. */
async function drawsLargeImage(pdfjs: any, page: any): Promise<boolean> {
  const ops = await page.getOperatorList();
  const paints = new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageXObjectRepeat]);
  return (ops.fnArray as number[]).some((fn, i) => {
    if (!paints.has(fn)) return false;
    const args = ops.argsArray[i] ?? [];
    // paintImageXObject: [objId, width, height]; inline: [{ width, height, ... }]
    const w = Number(typeof args[0] === 'object' ? args[0]?.width : args[1]) || 0;
    const h = Number(typeof args[0] === 'object' ? args[0]?.height : args[2]) || 0;
    return w * h >= MIN_PAGE_IMAGE_PIXELS;
  });
}

/**
 * Extracts the text of a PDF. Items are joined with spaces per page, pages with '\n'.
 * Hebrew items may come out in visual order; the parsers normalize that.
 * `isScan` is true when the average non-space characters per page is under 40, or when a page is a large
 * picture with only a little text on it (a scanned receipt under a printed "computerized document" footer):
 * its text alone does not hold the document.
 */
export async function extractPdfText(pdf: Buffer): Promise<{ text: string; pages: number; isScan: boolean }> {
  // The legacy build is the one that runs under Node without a DOM.
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  let doc: any;
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(pdf),
      // Untrusted document: no eval, no font fetching, no worker.
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
      useWorkerFetch: false,
      disableWorker: true,
      verbosity: 0,
    }).promise;
  } catch (err) {
    throw new PdfError('unreadable_pdf', `unreadable PDF: ${(err as Error).message}`);
  }
  try {
    const pageTexts: string[] = [];
    let imagePage = false;
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const pageText = (content.items as any[]).map((i) => String(i.str ?? '')).filter((s) => s.trim() !== '').join(' ');
      pageTexts.push(pageText);
      if (!imagePage && pageText.replace(/\s/g, '').length < MAX_CHARS_IMAGE_PAGE) imagePage = await drawsLargeImage(pdfjs, page);
    }
    const text = pageTexts.join('\n');
    const pages: number = doc.numPages;
    const chars = text.replace(/\s/g, '').length;
    return { text, pages, isScan: pages === 0 || chars / pages < MIN_CHARS_PER_PAGE || imagePage };
  } catch (err) {
    throw new PdfError('unreadable_pdf', `unreadable PDF: ${(err as Error).message}`);
  } finally {
    await doc.destroy?.();
  }
}
