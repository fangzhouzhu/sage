// Keep the existing UTF-16 chunk boundaries and separator priority for stored indexes.
export class TextChunks {
  constructor(private options: { chunkSize: number; chunkOverlap: number }) {
    const { chunkSize: size, chunkOverlap: overlap } = options;
    if (!Number.isInteger(size) || !Number.isInteger(overlap) || size <= 0 || overlap < 0 || overlap >= size)
      throw new Error('分片长度或重叠范围无效。');
  }

  splitText(text: string): string[] {
    const { chunkSize: size, chunkOverlap: overlap } = this.options;
    const output: string[] = [];
    const separators = [/\n\n/, /\n/, / /, /(?:)/];
    function visit(value: string, start: number) {
      let level = start;
      while (level < 3 && !separators[level].test(value)) level++;
      const parts = level === 3 ? value.split('') : value.split(new RegExp('(?=' + separators[level].source + ')'));
      let first = 0, length = 0;
      const flush = (end: number) => {
        const chunk = parts.slice(first, end).join('').trim();
        if (chunk) output.push(chunk);
      };
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (part.length >= size) {
          flush(i);
          if (level === 3) output.push(part);
          else visit(part, level + 1);
          first = i + 1;
          length = 0;
          continue;
        }
        if (length + part.length > size) {
          flush(i);
          while (length > overlap || length + part.length > size) length -= parts[first++].length;
        }
        length += part.length;
      }
      flush(parts.length);
    }
    visit(text, 0);
    return output;
  }

  async createDocuments(texts: string[], metadata: Record<string, unknown>[]) {
    return texts.flatMap((text, i) => {
      let offset = -1, line = 1;
      return this.splitText(text).map(pageContent => {
        const index = text.indexOf(pageContent, offset + 1);
        line += text.slice(Math.max(0, offset), index).split('\n').length - 1;
        offset = index;
        const lines = { from: line, to: line + pageContent.split('\n').length - 1 };
        return { pageContent, metadata: { ...metadata[i], loc: { lines } } as Record<string, unknown> };
      });
    });
  }
}
