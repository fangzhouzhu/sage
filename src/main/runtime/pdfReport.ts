import { BrowserWindow } from 'electron';
import { reviewPages } from './pdfReview';
import { inspectReport } from './pdfInspection';
import { createReportHtml } from './reportTemplate';
import { prepareReportImages } from './reportImages';
import { currentToolSignal, throwIfToolAborted } from './toolContext';

/** Chromium handles font embedding, rich text, tables and physical page breaks. */
export async function renderPdfReport(title: string, content: string): Promise<Buffer> {
  const images = await prepareReportImages(content);
  throwIfToolAborted();
  const report = createReportHtml(title, content, images);
  const window = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, javascript: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  const signal = currentToolSignal();
  const abort = () => { if (!window.isDestroyed()) window.destroy(); };
  signal?.addEventListener('abort', abort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        const print = async (html: string) => {
          await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
          throwIfToolAborted();
          const pdf = await window.webContents.printToPDF({
            pageSize: 'A4', landscape: report.landscape, printBackground: true,
            margins: { top: 0.65, bottom: 0.65, left: 0.7, right: 0.7 },
            displayHeaderFooter: true,
            headerTemplate: '<div></div>',
            footerTemplate: '<div style="width:100%;text-align:center;font-size:8px;color:#73818e;font-family:Microsoft YaHei,sans-serif">第 <span class="pageNumber"></span> / <span class="totalPages"></span> 页</div>',
          });
          throwIfToolAborted();
          return pdf;
        };
        const check = async (pdf: Buffer) => {
          const issue = await inspectReport(pdf, report.links, signal);
          if (issue) return issue;
          // A missing preview must not lose a report that passed structural checks.
          const visual = await reviewPages(pdf, report.links.size, signal).catch(error => { console.warn('PDF 页面预览未完成', error); return undefined; });
          throwIfToolAborted();
          return visual;
        };
        const pdf = await print(report.html);
        if (!await check(pdf)) return pdf;
        // One layout-only retry. Do not regenerate content, fetch images
        // again, or write an unverified first attempt.
        const compact = report.html.replace('</style>', `
          body { font-size: 10pt; line-height: 1.6; }
          p, tr, li, blockquote, :is(ul, ol):not(:has(> li:nth-child(5))) { break-inside: auto; orphans: 1; widows: 1; }
          a { word-break: break-all; }
        </style>`);
        const retry = await print(compact);
        const issue = await check(retry);
        if (issue) throw new Error(issue);
        return retry;
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('PDF 排版超时，请缩小报告后重试')), 45_000); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    if (!window.isDestroyed()) window.destroy();
  }
}
