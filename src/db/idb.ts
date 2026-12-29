import { openDB, DBSchema, IDBPDatabase } from 'idb';
import { guestKey, scopedKey } from '../services/sync/outboxContext';
import { Notebook, Section, Page } from '../types/notebook';
import { Stroke, ShapeObject } from '../types/canvas';
import { TextBlock } from '../types/textblock';
import type { OutboxEntry } from '../services/sync/outbox';
import type { RevisionState } from '../services/sync/revisionState';

export interface ImageAssetRecord {
  id: string;
  pageId?: string;
  blob: Blob;
  mimeType: string;
  name?: string;
  width?: number;
  height?: number;
  createdAt: number;
}

export interface OneNoteDB extends DBSchema {
  syncOutbox: { key: string; value: OutboxEntry | RevisionState };
  notebooks: {
    key: string;
    value: Notebook;
    indexes: { 'by-order': number };
  };
  sections: {
    key: string;
    value: Section;
    indexes: { 'by-notebook': string; 'by-order': number };
  };
  pages: {
    key: string;
    value: Page;
    indexes: { 'by-section': string; 'by-order': number };
  };
  strokes: {
    key: string;
    value: Stroke;
    indexes: { 'by-page': string };
  };
  shapes: {
    key: string;
    value: ShapeObject;
    indexes: { 'by-page': string };
  };
  textBlocks: {
    key: string;
    value: TextBlock;
    indexes: { 'by-page': string };
  };
  assets: {
    key: string;
    value: ImageAssetRecord;
    indexes: { 'by-page': string };
  };
}

const DB_NAME = 'onenote_clone_db';
const DB_VERSION = 3;

let dbPromise: Promise<IDBPDatabase<OneNoteDB>> | null = null;

function openNotes(name: string) {
    const opening = openDB<OneNoteDB>(name, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('syncOutbox')) db.createObjectStore('syncOutbox', { keyPath: 'key' });
        // Notebooks
        if (!db.objectStoreNames.contains('notebooks')) {
          const nbStore = db.createObjectStore('notebooks', { keyPath: 'id' });
          nbStore.createIndex('by-order', 'order');
        }

        // Sections
        if (!db.objectStoreNames.contains('sections')) {
          const secStore = db.createObjectStore('sections', { keyPath: 'id' });
          secStore.createIndex('by-notebook', 'notebookId');
          secStore.createIndex('by-order', 'order');
        }

        // Pages
        if (!db.objectStoreNames.contains('pages')) {
          const pageStore = db.createObjectStore('pages', { keyPath: 'id' });
          pageStore.createIndex('by-section', 'sectionId');
          pageStore.createIndex('by-order', 'order');
        }

        // Strokes
        if (!db.objectStoreNames.contains('strokes')) {
          const strokeStore = db.createObjectStore('strokes', { keyPath: 'id' });
          strokeStore.createIndex('by-page', 'pageId');
        }

        // Shapes
        if (!db.objectStoreNames.contains('shapes')) {
          const shapeStore = db.createObjectStore('shapes', { keyPath: 'id' });
          shapeStore.createIndex('by-page', 'pageId');
        }

        // TextBlocks
        if (!db.objectStoreNames.contains('textBlocks')) {
          const tbStore = db.createObjectStore('textBlocks', { keyPath: 'id' });
          tbStore.createIndex('by-page', 'pageId');
        }

        // Assets (бинарные оригинальные изображения)
        if (!db.objectStoreNames.contains('assets')) {
          const assetStore = db.createObjectStore('assets', { keyPath: 'id' });
          assetStore.createIndex('by-page', 'pageId');
        }
      },
      blocking(_currentVersion, _blockedVersion, event) {
        (event.target as IDBDatabase).close();
        if (dbPromise === opening) dbPromise = null;
      },
      terminated() { if (dbPromise === opening) dbPromise = null; },
    });
    return opening;
}

export async function openGuest() {
  const name = guestKey(DB_NAME);
  if (name === scopedKey(DB_NAME)) throw new Error('Войдите в аккаунт для копирования гостевых записей.');
  return openNotes(name);
}

export function getDB(): Promise<IDBPDatabase<OneNoteDB>> {
  if (!dbPromise) {
    const opening = openNotes(scopedKey(DB_NAME));
    dbPromise = opening;
    void opening.catch(() => { if (dbPromise === opening) dbPromise = null; });
  }
  const connection = dbPromise;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('База ожидает обновления. Закройте другие вкладки Notes и повторите загрузку; заметки не сбрасывались.')), 10000);
    connection.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

