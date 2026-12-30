import pdfParse from 'pdf-parse';

// Validate Chromium output in memory before a write can replace an existing
// file. The parser can swallow a page callback error, so count successes.
export async function inspectReport(pdf: Buffer, expected: Set<string>, signal?: AbortSignal) {
  const missing = new Set(expected);
  let pages = 0, empty = 0, replacements = 0;
  const result = await pdfParse(new Uint8Array(pdf), {
    pagerender: async page => {
      signal?.throwIfAborted();
      const text = (await page.getTextContent()).items.map(item => item.str).join('');
      const body = text.replace(/\s/g, '').replace(/第\d+\/\d+页/g, '');
      if (!body) empty++;
      if (body.includes('\uFFFD')) replacements++;
      if (missing.size) {
        for (const annotation of await page.getAnnotations()) {
          const href = annotation.url || annotation.unsafeUrl;
          if (href && /^https?:\/\//i.test(href)) missing.delete(new URL(href).href);
        }
      }
      pages++;
      return '';
    },
  });
  signal?.throwIfAborted();
  if (!pages || pages !== result.numpages) throw new Error('PDF 存在无法解析的页面。');
  if (replacements) throw new Error('PDF 检测到无法识别的替换字符，请检查正文。');
  if (empty) return 'PDF 存在空白页。';
  if (missing.size) return 'PDF 有 ' + missing.size + ' 个来源链接未生成可点击的标注。';
}
