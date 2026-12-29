import { create } from 'zustand';
import { Notebook, Section, Page, SECTION_COLORS } from '../types/notebook';
import {
  initStorage,
  loadNotebooks,
  loadSections,
  loadPages,
  loadAllPages,
  createNotebook as dbCreateNotebook,
  renameNotebook as dbRenameNotebook,
  deleteNotebook as dbDeleteNotebook,
  createSection as dbCreateSection,
  createPage as dbCreatePage,
  purgeTrash as dbPurgeTrash,
  type TrashItems,
  updatePageMetadata,
  updateSection as dbUpdateSection,
  moveToTrashSection as dbMoveToTrashSection,
  restoreSection as dbRestoreSection,
  moveToTrashPage as dbMoveToTrashPage,
  restorePage as dbRestorePage,
  loadTrash as dbLoadTrash,
} from '../db/storage';
import { getDB } from '../db/idb';
import { useCanvasStore } from './useCanvasStore';
import {
  getSlugFromPathname,
  findPageBySlugOrAlias,
  generateUniqueSlug,
  titleToSlug,
  formatPageUrl,
} from '../utils/slug';

interface NotebookState {
  notebooks: Notebook[];
  activeNotebook: Notebook | null;

  sections: Section[];
  activeSection: Section | null;

  pages: Page[];
  activePage: Page | null;

  isLoading: boolean;
  replacingStarter: boolean;
  loadError: string | null;

  // Действия
  init: () => Promise<void>;
  selectNotebook: (notebook: Notebook) => Promise<void>;
  addNotebook: (title?: string) => Promise<Notebook>;
  renameNotebook: (notebookId: string, newTitle: string) => Promise<void>;
  removeNotebook: (notebookId: string) => Promise<void>;
  selectSection: (section: Section) => Promise<void>;
  selectPage: (page: Page, updateUrl?: boolean) => Promise<void>;
  navigateToPage: (pageId: string, updateUrl?: boolean) => Promise<boolean>;

  addSection: (title?: string, color?: string) => Promise<Section>;
  addPage: (title?: string) => Promise<Page>;

  renameSection: (sectionId: string, newTitle: string) => Promise<void>;
  setSectionColor: (sectionId: string, color: string) => Promise<void>;
  moveToTrashSection: (sectionId: string) => Promise<void>;
  restoreSection: (sectionId: string) => Promise<void>;

  moveToTrashPage: (pageId: string) => Promise<void>;
  restorePage: (pageId: string) => Promise<void>;
  purgeTrash: (items: TrashItems) => Promise<void>;
  getTrashItems: () => Promise<TrashItems>;

  renamePage: (pageId: string, newTitle: string) => Promise<void>;
  refreshFromStorage: (changedPageIds?: ReadonlySet<string>) => Promise<void>;
}

let isPopStateBound = false;

// Never expose a writable canvas for a page that is about to disappear.
// Re-read the committed hierarchy on both success and rollback. This also
// covers a failed asset registration after IndexedDB already committed.
export async function replaceEmptyStarter<T>(apply: () => Promise<T>): Promise<T> {
  const canvas = useCanvasStore.getState();
  if (canvas.getUnsavedPageIds().length) throw new Error('В начальном блокноте появились правки. Повторите синхронизацию после сохранения.');
  await canvas.loadPage(null);
  useNotebookStore.setState({ replacingStarter: true });
  try {
    return await apply();
  } finally {
    try {
      await useNotebookStore.getState().refreshFromStorage();
    } catch (error) {
      useNotebookStore.setState({ loadError: 'Не удалось открыть блокнот после синхронизации. Повторите загрузку заметок.' });
      throw error;
    } finally {
      useNotebookStore.setState({ replacingStarter: false });
    }
  }
}

// Mount effects can overlap in development or after a quick retry. Both
// callers must await the same load rather than cancel each other's canvas.
function sharedLoad(init: () => Promise<void>) {
  let pending: Promise<void> | undefined;
  return () => (pending ??= init().finally(() => { pending = undefined; }));
}

function updateLocation(page: Page | null, replace = false) {
  if (typeof window === 'undefined') return;
  const path = page ? formatPageUrl(page.slug || titleToSlug(page.title)) : '/';
  if (window.location.pathname === path) return;
  window.history[replace ? 'replaceState' : 'pushState'](page ? { pageId: page.id } : {}, '', path);
}

function preferredFirst<T extends { id: string }>(rows: T[], id?: string) {
  const preferred = rows.find(row => row.id === id);
  return preferred ? [preferred, ...rows.filter(row => row !== preferred)] : rows;
}

// Keep a valid selection during a sync. When its tree disappeared, skip empty
// notebooks and sections before falling back to an empty canvas.
async function findSelection(notebooks: Notebook[], previous?: NotebookState) {
  const candidates = preferredFirst(notebooks, previous?.activeNotebook?.id);
  let firstSections: Section[] = [];
  for (const activeNotebook of candidates) {
    const sections = await loadSections(activeNotebook.id);
    if (activeNotebook === candidates[0]) firstSections = sections;
    for (const activeSection of preferredFirst(sections, previous?.activeSection?.id)) {
      const pages = await loadPages(activeSection.id);
      if (!pages.length) continue;
      const activePage = pages.find(p => p.id === previous?.activePage?.id) || pages[0];
      return { activeNotebook, sections, activeSection, pages, activePage };
    }
  }
  return { activeNotebook: candidates[0] ?? null, sections: firstSections, activeSection: firstSections[0] ?? null, pages: [], activePage: null };
}

async function selectionForPage(pageId: string) {
  const db = await getDB();
  const tx = db.transaction(['notebooks', 'sections', 'pages']);
  const activePage = await tx.objectStore('pages').get(pageId);
  if (!activePage || activePage.deletedAt) return null;
  const activeSection = await tx.objectStore('sections').get(activePage.sectionId);
  if (!activeSection || activeSection.deletedAt) return null;
  const activeNotebook = await tx.objectStore('notebooks').get(activeSection.notebookId);
  if (!activeNotebook || activeNotebook.deletedAt) return null;
  const [sections, pages] = await Promise.all([
    tx.objectStore('sections').index('by-notebook').getAll(activeNotebook.id),
    tx.objectStore('pages').index('by-section').getAll(activeSection.id),
  ]);
  return {
    activeNotebook, activeSection, activePage,
    sections: sections.filter(s => !s.deletedAt).sort((a, b) => a.order - b.order),
    pages: pages.filter(p => !p.deletedAt).sort((a, b) => a.order - b.order),
  };
}

function setupPopStateListener() {
  if (isPopStateBound || typeof window === 'undefined') return;
  isPopStateBound = true;

  window.addEventListener('popstate', async () => {
    if (useNotebookStore.getState().replacingStarter) return;
    const slug = getSlugFromPathname(window.location.pathname);
    if (!slug) return;

    const allPages = await loadAllPages();
    const matched = findPageBySlugOrAlias(allPages, slug);
    if (matched && await useNotebookStore.getState().navigateToPage(matched.id, false)) return;
    updateLocation(useNotebookStore.getState().activePage, true);
  });
}

export const useNotebookStore = create<NotebookState>((set, get) => ({
  notebooks: [],
  activeNotebook: null,
  sections: [],
  activeSection: null,
  pages: [],
  activePage: null,
  isLoading: true,
  replacingStarter: false,
  loadError: null,

  init: sharedLoad(async () => {
    // Предотвращаем повторную инициализацию
    if (get().notebooks.length > 0 && !get().isLoading && !get().loadError) return;

    setupPopStateListener();

    set({ isLoading: true, loadError: null });
    try {
      await initStorage();

      const notebooks = await loadNotebooks();
      const allPages = await loadAllPages();

      // Мягкая миграция: гарантируем наличие уникального slug у всех существующих страниц
      const existingSlugs: string[] = [];
      const existingAliases: string[] = [];
      for (const p of allPages) {
        if (p.slug) existingSlugs.push(p.slug);
        if (p.slugAliases) existingAliases.push(...p.slugAliases);
      }

      for (const p of allPages) {
        if (!p.slug) {
          p.slug = generateUniqueSlug(p.title, existingSlugs, undefined, existingAliases);
          existingSlugs.push(p.slug);
          if (!p.slugAliases) p.slugAliases = [];
          try {
            await updatePageMetadata(p.id, { slug: p.slug, slugAliases: p.slugAliases });
          } catch (error) {
            // URL maintenance must never prevent reading already stored notes.
            console.warn('Не удалось сохранить адрес страницы; заметка доступна для чтения:', error);
          }
        }
      }

      // Проверяем URL: если передан слаг, ищем целевую страницу
      const targetSlug = typeof window !== 'undefined' ? getSlugFromPathname(window.location.pathname) : null;
      const targetPage = targetSlug ? findPageBySlugOrAlias(allPages, targetSlug) : null;
      const linked = targetPage && await selectionForPage(targetPage.id);
      const selection = linked || await findSelection(notebooks);
      const { activePage } = selection;
      await useCanvasStore.getState().loadPage(activePage?.id ?? null, activePage?.camera, activePage?.background);
      updateLocation(activePage, true);
      set({ notebooks, ...selection, isLoading: false, loadError: null });
    } catch (error) {
      console.error('Ошибка открытия локальных заметок:', error);
      set({ isLoading: false, loadError: error instanceof Error && error.message.startsWith('База ожидает обновления.') ? error.message : 'Не удалось открыть заметки на этом устройстве. Попробуйте загрузить их ещё раз. Сброс базы не выполнялся.' });
    }
  }),

  selectNotebook: async (notebook) => {
    try {
      await useCanvasStore.getState().flushAllSaves();
      const current = (await loadNotebooks()).find(nb => nb.id === notebook.id);
      if (!current) return;
      const selection = await findSelection([current]);
      const { activePage } = selection;
      await useCanvasStore.getState().loadPage(activePage?.id ?? null, activePage?.camera, activePage?.background);
      set(selection);
      updateLocation(activePage);
    } catch { /* Keep the previous selection if saving or loading failed. */ }
  },

  addNotebook: async (title = 'Новый блокнот') => {
    const { notebooks } = get();
    const cleanTitle = title.trim() || 'Новый блокнот';
    const now = Date.now();
    const newNotebook: Notebook = {
      id: `nb-${crypto.randomUUID()}`,
      title: cleanTitle,
      createdAt: now,
      updatedAt: now,
      order: notebooks.length,
    };

    await dbCreateNotebook(newNotebook);

    // Начальный раздел
    const firstSection: Section = {
      id: `sec-${crypto.randomUUID()}`,
      notebookId: newNotebook.id,
      title: 'Быстрые заметки',
      color: SECTION_COLORS[0],
      order: 0,
      updatedAt: now,
    };
    await dbCreateSection(firstSection);

    // Начальная страница
    const today = new Date();
    const formattedDate = `${String(today.getDate()).padStart(2, '0')}.${String(
      today.getMonth() + 1
    ).padStart(2, '0')}.${today.getFullYear()}`;

    const allExistingPages = await loadAllPages(true);
    const existingSlugs = allExistingPages.map((p) => p.slug || titleToSlug(p.title));
    const existingAliases = allExistingPages.flatMap((p) => p.slugAliases || []);
    const firstPageSlug = generateUniqueSlug(formattedDate, existingSlugs, undefined, existingAliases);

    const firstPage: Page = {
      id: `page-${crypto.randomUUID()}`,
      sectionId: firstSection.id,
      title: formattedDate,
      createdAt: now,
      updatedAt: now,
      order: 0,
      camera: { x: 0, y: 0, zoom: 1 },
      background: 'grid-small',
      slug: firstPageSlug,
      slugAliases: [],
    };
    await dbCreatePage(firstPage);

    const updatedNotebooks = [...notebooks, newNotebook];
    set({ notebooks: updatedNotebooks });
    await useCanvasStore.getState().loadPage(firstPage.id, firstPage.camera, firstPage.background);
    set({
      activeNotebook: newNotebook,
      sections: [firstSection],
      activeSection: firstSection,
      pages: [firstPage],
      activePage: firstPage,
    });

    updateLocation(firstPage);

    return newNotebook;
  },

  renameNotebook: async (notebookId: string, newTitle: string) => {
    const cleanTitle = newTitle.trim() || 'Блокнот';
    await dbRenameNotebook(notebookId, cleanTitle);
    const now = Date.now();
    set((state) => ({
      notebooks: state.notebooks.map((nb) =>
        nb.id === notebookId ? { ...nb, title: cleanTitle, updatedAt: now } : nb
      ),
      activeNotebook:
        state.activeNotebook?.id === notebookId
          ? { ...state.activeNotebook, title: cleanTitle, updatedAt: now }
          : state.activeNotebook,
    }));
  },

  removeNotebook: async (notebookId: string) => {
    await useCanvasStore.getState().flushAllSaves();
    await dbDeleteNotebook(notebookId);
    await get().refreshFromStorage(new Set());
  },

  selectSection: async (section) => {
    try {
      await useCanvasStore.getState().flushAllSaves();
      const sections = await loadSections(section.notebookId);
      const activeSection = sections.find(s => s.id === section.id);
      if (!activeSection) return;
      const pages = await loadPages(activeSection.id);
      if (section.notebookId !== get().activeNotebook?.id) return;
      const activePage = pages[0] ?? null;
      await useCanvasStore.getState().loadPage(activePage?.id ?? null, activePage?.camera, activePage?.background);
      set({ sections, activeSection, pages, activePage });
      updateLocation(activePage);
    } catch { /* The canvas still belongs to the previous selection. */ }
  },

  selectPage: async (page, updateUrl = true) => {
    await get().navigateToPage(page.id, updateUrl);
  },

  navigateToPage: async (pageId: string, updateUrl = true) => {
    try {
      await useCanvasStore.getState().flushAllSaves();
      const selection = await selectionForPage(pageId);
      if (!selection) return false;
      const { activePage } = selection;
      if (activePage.id !== useCanvasStore.getState().currentPageId) {
        await useCanvasStore.getState().loadPage(activePage.id, activePage.camera, activePage.background);
      }
      if (useCanvasStore.getState().currentPageId !== activePage.id) return false;
      set(selection);
      if (updateUrl) updateLocation(activePage);
      return true;
    } catch { return false; }
  },

  addSection: async (title = 'Новый раздел', color) => {
    const { activeNotebook, sections } = get();
    if (!activeNotebook) throw new Error('No active notebook');

    const nextColor = color || SECTION_COLORS[sections.length % SECTION_COLORS.length];
    const newSection: Section = {
      id: `sec-${crypto.randomUUID()}`,
      notebookId: activeNotebook.id,
      title,
      color: nextColor,
      order: sections.length,
    };

    await dbCreateSection(newSection);

    // Автоматически создаем первую страницу для нового раздела
    const today = new Date();
    const formattedDate = `${String(today.getDate()).padStart(2, '0')}.${String(
      today.getMonth() + 1
    ).padStart(2, '0')}.${today.getFullYear()}`;

    const allExistingPages = await loadAllPages(true);
    const existingSlugs = allExistingPages.map((p) => p.slug || titleToSlug(p.title));
    const existingAliases = allExistingPages.flatMap((p) => p.slugAliases || []);
    const pageSlug = generateUniqueSlug(formattedDate, existingSlugs, undefined, existingAliases);

    const newPage: Page = {
      id: `page-${crypto.randomUUID()}`,
      sectionId: newSection.id,
      title: formattedDate,
      createdAt: Date.now(),
      order: 0,
      camera: { x: 0, y: 0, zoom: 1 },
      background: 'grid-small',
      slug: pageSlug,
      slugAliases: [],
    };

    await dbCreatePage(newPage);

    if (get().activeNotebook?.id !== activeNotebook.id) return newSection;
    set({ sections: [...sections, newSection] });
    await useCanvasStore.getState().loadPage(newPage.id, newPage.camera, newPage.background);
    set({
      activeSection: newSection,
      pages: [newPage],
      activePage: newPage,
    });

    updateLocation(newPage);

    return newSection;
  },

  addPage: async (title) => {
    const { activeSection, pages } = get();
    if (!activeSection) throw new Error('No active section');

    const today = new Date();
    const formattedDate = `${String(today.getDate()).padStart(2, '0')}.${String(
      today.getMonth() + 1
    ).padStart(2, '0')}.${today.getFullYear()}`;
    const pageTitle = title || formattedDate;

    const allExistingPages = await loadAllPages(true);
    const existingSlugs = allExistingPages.map((p) => p.slug || titleToSlug(p.title));
    const existingAliases = allExistingPages.flatMap((p) => p.slugAliases || []);
    const pageSlug = generateUniqueSlug(pageTitle, existingSlugs, undefined, existingAliases);

    const newPage: Page = {
      id: `page-${crypto.randomUUID()}`,
      sectionId: activeSection.id,
      title: pageTitle,
      createdAt: Date.now(),
      order: pages.length,
      camera: { x: 0, y: 0, zoom: 1 },
      background: 'grid-small',
      slug: pageSlug,
      slugAliases: [],
    };

    await dbCreatePage(newPage);

    if (get().activeSection?.id !== activeSection.id) return newPage;
    const updatedPages = [...pages, newPage];
    set({ pages: updatedPages });
    await useCanvasStore.getState().loadPage(newPage.id, newPage.camera, newPage.background);
    if (useCanvasStore.getState().currentPageId !== newPage.id) return newPage;
    set({ activePage: newPage });

    updateLocation(newPage);

    return newPage;
  },

  renameSection: async (sectionId, newTitle) => {
    await dbUpdateSection(sectionId, { title: newTitle });
    set((state) => ({
      sections: state.sections.map((s) => (s.id === sectionId ? { ...s, title: newTitle } : s)),
      activeSection: state.activeSection?.id === sectionId ? { ...state.activeSection, title: newTitle } : state.activeSection,
    }));
  },

  setSectionColor: async (sectionId, color) => {
    await dbUpdateSection(sectionId, { color });
    set((state) => ({
      sections: state.sections.map((s) => (s.id === sectionId ? { ...s, color } : s)),
      activeSection: state.activeSection?.id === sectionId ? { ...state.activeSection, color } : state.activeSection,
    }));
  },

  moveToTrashSection: async (sectionId) => {
    await useCanvasStore.getState().flushAllSaves();
    await dbMoveToTrashSection(sectionId);
    await get().refreshFromStorage(new Set());
  },

  restoreSection: async (sectionId) => {
    await dbRestoreSection(sectionId);
    await get().refreshFromStorage(new Set());
  },

  moveToTrashPage: async (pageId) => {
    await useCanvasStore.getState().flushAllSaves();
    await dbMoveToTrashPage(pageId);
    await get().refreshFromStorage(new Set());
  },

  restorePage: async (pageId) => {
    await dbRestorePage(pageId);
    await get().refreshFromStorage(new Set());
  },

  purgeTrash: async (items) => {
    await useCanvasStore.getState().flushAllSaves();
    await dbPurgeTrash(items);
    await get().refreshFromStorage(new Set());
  },

  getTrashItems: () => dbLoadTrash(),

  renamePage: async (pageId, newTitle) => {
    const cleanTitle = newTitle.trim();
    if (!cleanTitle) return;

    const { pages, activePage } = get();
    const page = pages.find((p) => p.id === pageId);
    if (!page) return;

    const oldSlug = page.slug || titleToSlug(page.title);
    const allExistingPages = await loadAllPages(true);
    const existingSlugs = allExistingPages.map((p) => p.slug || titleToSlug(p.title));
    const existingAliases = allExistingPages.flatMap((p) => p.slugAliases || []);
    const newSlug = generateUniqueSlug(cleanTitle, existingSlugs, oldSlug, existingAliases);

    let updatedAliases = page.slugAliases || [];
    if (newSlug !== oldSlug && !updatedAliases.includes(oldSlug)) {
      updatedAliases = [...updatedAliases, oldSlug];
    }

    await updatePageMetadata(pageId, {
      title: cleanTitle,
      slug: newSlug,
      slugAliases: updatedAliases,
    });

    set((state) => ({
      pages: state.pages.map((p) =>
        p.id === pageId ? { ...p, title: cleanTitle, slug: newSlug, slugAliases: updatedAliases } : p
      ),
      activePage:
        state.activePage?.id === pageId
          ? { ...state.activePage, title: cleanTitle, slug: newSlug, slugAliases: updatedAliases }
          : state.activePage,
    }));

    if (activePage?.id === pageId && typeof window !== 'undefined') {
      window.history.replaceState({ pageId }, '', formatPageUrl(newSlug));
    }
  },

  refreshFromStorage: async (changedPageIds) => {
    const startedPageId = useCanvasStore.getState().currentPageId;
    const startedEdits = useCanvasStore.getState().getEditRevision();
    const notebooks = await loadNotebooks();
    const selection = await findSelection(notebooks, get());
    const { activePage } = selection;

    if (useCanvasStore.getState().currentPageId !== startedPageId || useCanvasStore.getState().getEditRevision() !== startedEdits) return;
    if ((activePage?.id ?? null) !== startedPageId || (activePage && (!changedPageIds || changedPageIds.has(activePage.id)))) {
      await useCanvasStore.getState().loadPage(activePage?.id ?? null, activePage?.camera, activePage?.background);
      if (useCanvasStore.getState().currentPageId !== (activePage?.id ?? null)) return;
    }
    set({ notebooks, ...selection });
    updateLocation(activePage, true);
  },
}));
