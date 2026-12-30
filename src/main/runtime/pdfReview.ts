import { AsyncLocalStorage } from 'node:async_hooks'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { nativeImage } from 'electron'

type Thumbnail = { page: number; src: string }
type Review = { pages: number; links: number; images: Thumbnail[] }
type Page = { page: number; width: number; height: number; data: Uint8Array }

// Never attach binary previews to the model response, traces or tool results.
export const pdfReviewer = new AsyncLocalStorage<(review: Review) => void>()

export async function reviewPages(pdf: Buffer, links: number, signal?: AbortSignal) {
  const publish = pdfReviewer.getStore()
  if (!publish) return
  signal?.throwIfAborted()
  const images: Thumbnail[] = []
  let bytes = 0
  const worker = new Worker(join(__dirname, 'pdfPages.js'), { workerData: pdf })
  const deadline = AbortSignal.timeout(8000)
  const stop = signal ? AbortSignal.any([deadline, signal]) : deadline
  const terminate = () => { void worker.terminate() }
  stop.addEventListener('abort', terminate, { once: true })
  try {
    const { pages, blank } = await new Promise<{ pages: number; blank: number }>((resolve, reject) => {
      worker.on('message', (item: Page | { pages: number; blank: number }) => {
        if ('pages' in item) { resolve(item); return }
        const { page, width, height, data } = item
        if (bytes > 512 * 1024 || stop.aborted) return
        try {
          const jpeg = nativeImage.createFromBitmap(Buffer.from(data), { width, height }).toJPEG(80)
          if (jpeg.length && jpeg.length <= 48 * 1024) {
            bytes += jpeg.length
            images.push({ page, src: 'data:image/jpeg;base64,' + jpeg.toString('base64') })
          }
        } catch { /* A thumbnail encoding failure does not invalidate a rendered page. */ }
      })
      worker.once('error', reject)
      worker.once('exit', () => reject(new Error('页面预览未完成')))
    })
    stop.throwIfAborted()
    if (blank) return 'PDF 检测到空白页面。'
    publish({ pages, links, images })
  } finally {
    stop.removeEventListener('abort', terminate)
    await worker.terminate()
  }
}
