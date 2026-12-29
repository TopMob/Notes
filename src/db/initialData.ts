import type { Notebook, Section, Page } from '../types/notebook';

// Cloud identifiers are global. A starter created offline belongs to this
// database, not to every installation that happens to use the same labels.
export function createInitialData() {
  const suffix = crypto.randomUUID();
  const createdAt = Date.now();
  const notebook: Notebook = {
    id: `nb-start-${suffix}`, title: 'Мой блокнот', createdAt, order: 0,
  };
  const section: Section = {
    id: `sec-start-${suffix}`, notebookId: notebook.id,
    title: 'Быстрые заметки', color: '#0078D4', order: 0,
  };
  const page: Page = {
    id: `page-start-${suffix}`, sectionId: section.id,
    title: 'Новая страница', createdAt, order: 0,
    camera: { x: 0, y: 0, zoom: 1 }, background: 'grid-small',
  };
  return { notebook, section, page };
}

// Metadata check only. Callers must also verify no local content, assets,
// queued operations, prior sync state or live editor changes before adoption.
export function isEmptyStarter(notebooks: Notebook[], sections: Section[], pages: Page[]) {
  if (notebooks.length !== 1 || sections.length !== 1 || pages.length !== 1) return false;
  const [nb] = notebooks, [section] = sections, [page] = pages;
  const suffix = /^nb-start-([a-f0-9-]{36})$/.exec(nb.id)?.[1];
  const starterIds = suffix
    ? section.id === `sec-start-${suffix}` && page.id === `page-start-${suffix}`
    : nb.id === 'nb-my-notebook' && section.id === 'sec-quick-notes' && page.id === 'page-default';
  return starterIds && section.notebookId === nb.id && page.sectionId === section.id &&
    [nb, section, page].every(row => !row.deletedAt && !row.updatedAt && row.order === 0) &&
    nb.title === 'Мой блокнот' && section.title === 'Быстрые заметки' && section.color === '#0078D4' &&
    page.title === 'Новая страница' && page.background === 'grid-small' &&
    (!page.slug || page.slug === 'novaya-stranitsa') && !page.slugAliases?.length;
}
