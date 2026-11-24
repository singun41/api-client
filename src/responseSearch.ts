export const BODY_PAGE_SIZE = 64 * 1024;

export function textOffset(text: string, offset: number) {
  const code = text.charCodeAt(offset);
  return code >= 0xdc00 && code <= 0xdfff ? offset - 1 : offset;
}

function pageForOffset(text: string, offset: number) {
  const page = Math.floor(offset / BODY_PAGE_SIZE);
  return offset < textOffset(text, (page + 1) * BODY_PAGE_SIZE) ? page : page + 1;
}

export interface SearchHighlight {
  start: number;
  end: number;
  active: boolean;
}

function literalPattern(text: string, flags: string) {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
}

function responseMatcher(text: string, query: string) {
  // Split long pasted queries to stay within webview regexp size limits.
  const chunkLength = 4096;
  const prefixLength = Math.min(query.length, textOffset(query, chunkLength));
  const prefix = literalPattern(query.slice(0, prefixLength), "giu");
  const fragments: { offset: number; end: number; pattern: RegExp }[] = [];
  for (let offset = prefixLength; offset < query.length;) {
    const end = Math.min(query.length, textOffset(query, offset + chunkLength));
    fragments.push({ offset, end, pattern: literalPattern(query.slice(offset, end), "iuy") });
    offset = end;
  }
  fragments.reverse();

  return (from: number) => {
    prefix.lastIndex = from;
    while (prefix.test(text)) {
      const start = prefix.lastIndex - prefixLength;
      if (start + query.length > text.length) break;
      if (!fragments.length || fragments.every(({ offset, end, pattern }) => {
        pattern.lastIndex = start + offset;
        // Unicode RegExp can back up if lastIndex falls inside a surrogate pair.
        return pattern.test(text) && pattern.lastIndex === start + end;
      })) return start;
      prefix.lastIndex = text.codePointAt(start)! > 0xffff ? start + 2 : start + 1;
    }
    return -1;
  };
}

export function searchResponse(text: string, query: string) {
  if (!query || query.length > text.length) return null;

  const find = responseMatcher(text, query);
  const pages: ({ offset: number; index: number } | undefined)[] = [];
  let count = 0;

  for (let offset = find(0); offset >= 0; offset = find(offset + query.length)) {
    const firstPage = pageForOffset(text, offset);
    const lastPage = pageForOffset(text, offset + query.length - 1);
    // Index the first visible match on each page, including matches that started on an earlier page.
    for (let page = firstPage; page <= lastPage; page += 1) {
      pages[page] ??= { offset, index: count };
    }
    count += 1;
  }

  return {
    count,
    pageAt(index: number) {
      if (index < 0 || index >= count) return undefined;
      for (let page = pages.length - 1; page >= 0; page -= 1) {
        const first = pages[page];
        if (!first || first.index > index) continue;
        return first.index === index ? pageForOffset(text, first.offset) : page;
      }
      return undefined;
    },
    highlightsOnPage(page: number, activeIndex: number) {
      const highlights: SearchHighlight[] = [];
      const first = pages[page];
      if (!first) return highlights;

      const pageStart = textOffset(text, page * BODY_PAGE_SIZE);
      const pageEnd = textOffset(text, (page + 1) * BODY_PAGE_SIZE);
      let index = first.index;
      for (let offset = first.offset; offset >= 0 && offset < pageEnd; offset = find(offset + query.length)) {
        const start = Math.max(offset, pageStart) - pageStart;
        const end = Math.min(offset + query.length, pageEnd) - pageStart;
        const active = index === activeIndex;
        const previous = highlights[highlights.length - 1];
        if (previous && !active && !previous.active && previous.end === start) {
          previous.end = end;
        } else {
          highlights.push({ start, end, active });
        }
        index += 1;
      }
      return highlights;
    },
  };
}
