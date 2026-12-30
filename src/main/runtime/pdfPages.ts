import { parentPort, workerData } from 'node:worker_threads'
import { PDFiumLibrary } from '@hyzyla/pdfium'

// Only receives bytes from our own print job, never a path or a URL. Keep
// one page in memory at a time. Long reports still get checked end to end.
async function inspect() {
  const library = await PDFiumLibrary.init()
  try {
    const document = await library.loadDocument(workerData)
    try {
      const pages = document.getPageCount()
      if (!pages) throw new Error('PDF 没有页面')
      let blank = 0
      for (let i = 0; i < pages; i++) {
        const page = document.getPage(i)
        try {
          // PDFium leaves an omitted dimension at its original size.
          const { originalWidth, originalHeight } = page.getOriginalSize()
          const { data, width, height } = await page.render({
            width: 216, height: Math.round(216 * originalHeight / originalWidth),
          })
          // Exclude the page number. An invisible text layer alone cannot
          // establish that a printed page actually contains visible content.
          let ink = 0
          for (let p = 0; p < data.length; p += 4) {
            const red = data[p]
            data[p] = data[p + 2]
            data[p + 2] = red // Electron nativeImage expects BGRA
            if (p < data.length * .94 && Math.min(red, data[p], data[p + 1]) < 225) ink++
          }
          if (ink < 2) blank++
          if (i < 24) parentPort!.postMessage({ page: i + 1, data, width, height })
        } finally { page.close() }
      }
      parentPort!.postMessage({ pages, blank })
    } finally { document.destroy() }
  } finally { library.destroy() }
}

void inspect()
