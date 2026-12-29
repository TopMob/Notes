import type { Notebook, Page, Section } from '../types/notebook';
import type { TextBlock } from '../types/textblock';
import { getDB } from './idb';

interface Notes {
  notebooks: Notebook[];
  sections: Section[];
  pages: Page[];
  textBlocks: TextBlock[];
}

interface Location {
  notebookTitle: string;
  sectionTitle: string;
  pageTitle: string;
  pageId: string;
}

interface Entry {
  location: Location;
  text: string;
  key: string;
  blockId?: string;
}

export interface SearchIndex {
  titles: Entry[];
  blocks: Entry[];
}

function compact(value: string) {
  return value.replace(/\s+/g, ' ').trim();
}

function normalize(text: string) {
  return text.toLowerCase().replace(/ё/g, 'е');
}

function extractText(html: string, template: HTMLTemplateElement) {
  // Template content stays inert. Looking for a word must not load images or
  // activate embedded markup. Preserve line and cell boundaries in the index.
  template.innerHTML = html.replace(/<(?:br\b[^>]*|\/(?:p|li|div|td|th|h[1-6]))>/gi, ' ');
  for (const el of template.content.querySelectorAll('script,style,noscript')) el.remove();
  for (const el of template.content.querySelectorAll('[data-latex]')) el.replaceWith(el.getAttribute('data-latex') || '');
  return compact(template.content.textContent || '');
}

// Keep only plain text while the dialog is open. Work in slices so a long
// notebook does not block the search input. A newer snapshot cancels this one.
export async function buildSearchIndex(data: Notes, signal: AbortSignal): Promise<SearchIndex> {
  const index: SearchIndex = { titles: [], blocks: [] };
  const books = new Map(data.notebooks.filter(n => !n.deletedAt).map(n => [n.id, n]));
  const sections = new Map(data.sections.filter(s => !s.deletedAt).map(s => [s.id, s]));
  const pages = new Map<string, Location>();
  for (const page of data.pages) {
    const section = sections.get(page.sectionId);
    const book = section && books.get(section.notebookId);
    if (!section || !book || page.deletedAt) continue;
    const location = { notebookTitle: book.title, sectionTitle: section.title, pageTitle: page.title, pageId: page.id };
    pages.set(page.id, location);
    index.titles.push({
      location, text: page.title,
      key: [page.title, section.title, book.title].map(s => normalize(compact(s))).join('\n'),
    });
  }

  let template: HTMLTemplateElement | undefined;
  let started = performance.now();
  signal.throwIfAborted();
  for (const block of data.textBlocks) {
    signal.throwIfAborted();
    const location = pages.get(block.pageId);
    if (!location) continue;
    const text = /[<&]/.test(block.contentHTML)
      ? extractText(block.contentHTML, template ??= document.createElement('template'))
      : compact(block.contentHTML);
    if (text) index.blocks.push({
      location, text, key: normalize(text), blockId: block.id,
    });
    if (performance.now() - started > 8) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      started = performance.now();
    }
  }
  return index;
}

export async function loadSearchIndex(signal: AbortSignal) {
  const db = await getDB();
  signal.throwIfAborted();
  const tx = db.transaction(['notebooks', 'sections', 'pages', 'textBlocks']);
  const [notebooks, sections, pages, textBlocks] = await Promise.all([
    tx.objectStore('notebooks').getAll(), tx.objectStore('sections').getAll(),
    tx.objectStore('pages').getAll(), tx.objectStore('textBlocks').getAll(),
  ]);
  signal.throwIfAborted();
  return buildSearchIndex({ notebooks, sections, pages, textBlocks }, signal);
}

export const SEARCH_PAGE_SIZE = 40;

export function searchNotes(index: SearchIndex | null, input: string, offset = 0) {
  const query = normalize(compact(input));
  const results: Entry[] = [];
  let total = 0;
  if (!index || !query) return { results, total };
  for (const entries of [index.titles, index.blocks]) {
    for (const entry of entries) {
      const match = entry.key.indexOf(query);
      if (match < 0) continue;
      total++;
      if (total <= offset || results.length >= SEARCH_PAGE_SIZE) continue;
      if (!entry.blockId || entry.text.length <= 160) {
        results.push(entry);
      } else {
        const start = Math.max(0, match - 54);
        const end = start + Math.max(160, query.length + 54);
        const text = (start ? '…' : '') + entry.text.slice(start, end) + (end < entry.text.length ? '…' : '');
        results.push({ ...entry, text });
      }
    }
  }
  return { results, total };
}
