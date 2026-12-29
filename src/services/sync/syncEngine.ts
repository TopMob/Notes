import { create } from 'zustand';
import { SyncProviderType, SyncStatus, SyncPayload, ISyncProvider, SyncStats } from './types';
import { TursoProvider } from './tursoProvider';
import { SupabaseProvider, AccessTokenProvider } from './supabaseProvider';
import { loadPageData } from '../../db/storage';
import { getDB } from '../../db/idb';
import { isEmptyStarter } from '../../db/initialData';
import { Notebook, Section, Page } from '../../types/notebook';
import { replaceEmptyStarter, useNotebookStore } from '../../store/useNotebookStore';
import { useCanvasStore } from '../../store/useCanvasStore';
import { applyCloudPull, validateCloudPull } from './safePull';
import { acknowledgeOutbox, pendingOutbox, readOutboxSnapshot, queueLocalChange, outboxSessionId, unconfirmedParents, queueMissingParents } from './outbox';
import { isSyncOwner, rememberSyncOwner, scopedKey } from './outboxContext';
import { checkOutboxReplay } from './replaySafety';
import { getRevision, flagConflict } from './revisionState';
import { canonicalContentVersion, contentVersionHash, versionHash, cloudElementsFor, assetIds } from './protocol.mjs';
import type { OutboxEntry } from './outbox';
import { applyVersionedPull } from './revisionPull';
import { listConflicts, resolveConflict } from './conflicts';
import type { OutboxEntity } from './outbox';
import type { RevisionState } from './revisionState';
import { invalidateLocalSyncEpoch, localSyncEpoch } from './localEpoch';

interface SyncStoreState {
  providerType: SyncProviderType;
  status: SyncStatus;
  pendingCount: number;
  userId: string | null;
  lastSyncedAt: number | null;
  errorMessage: string | null;

  setProviderType: (type: SyncProviderType) => void;
  setUser: (userId: string | null) => void;
  setStatus: (status: SyncStatus) => void;
  setLastSyncedAt: (timestamp: number) => void;
  setError: (err: string | null) => void;
}

const STORAGE_PROVIDER_KEY = 'onenote_sync_provider';
const STORAGE_LAST_SYNCED_KEY = 'onenote_last_synced_at';
const isVersionConflictMessage = (message: string | null) => !!message && [
  'Различаются версии ', 'Есть разные версии заметок.',
  'Облако изменилось во время отправки.',
].some(prefix => message.startsWith(prefix));

const lastSyncKey = (provider: SyncProviderType) => scopedKey(`${STORAGE_LAST_SYNCED_KEY}:${provider}`);

export function readSyncPreferences(): Pick<SyncStoreState, 'providerType' | 'lastSyncedAt'> {
  const saved = localStorage.getItem(scopedKey(STORAGE_PROVIDER_KEY));
  const providerType = saved === 'supabase' || saved === 'local' ? saved : 'turso';
  const num = Number(localStorage.getItem(lastSyncKey(providerType)));
  return { providerType, lastSyncedAt: Number.isFinite(num) && num > 0 ? num : null };
}

export const useSyncStore = create<SyncStoreState>((set) => ({
  providerType: 'turso',
  status: 'idle',
  pendingCount: 0,
  userId: null,
  lastSyncedAt: null,
  errorMessage: null,

  setProviderType: (type) => {
    if (type === useSyncStore.getState().providerType) return;
    syncEngine.invalidateCloudCheckpoints();
    syncEngine.resetPending();
    localStorage.setItem(scopedKey(STORAGE_PROVIDER_KEY), type);
    set({ ...readSyncPreferences(), status: 'idle', errorMessage: null });
  },
  setUser: (userId) => {
    rememberSyncOwner(userId);
    if (userId !== useSyncStore.getState().userId) {
      syncEngine.resetPending();
      set({ userId, status: 'idle', errorMessage: null });
    }
    if (userId) {
      syncEngine.flushPendingChanges();
    }
  },
  setStatus: (status) => set(s => ({ status: status === 'synced' && s.pendingCount ? 'pending' : status })),
  setLastSyncedAt: (lastSyncedAt) => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(lastSyncKey(useSyncStore.getState().providerType), String(lastSyncedAt));
    }
    set({ lastSyncedAt });
  },
  setError: (errorMessage) => set(s => ({ errorMessage, status: errorMessage ? 'error' : s.pendingCount ? 'pending' : 'synced' })),
}));

class SyncEngine {
  // Session-only: a reload or a cleared local database always requires a full check.
  private cloudCheckpoints = new Map<string, { token: string; localEpoch: string }>();
  private async pullForSync(provider: ISyncProvider, userId: string, pages: Page[]) {
    if (!provider.pullChanges) return provider.pullAll(userId);
    const rows = await (await getDB()).getAll('syncOutbox');
    const blocked = new Set(rows.filter(row => row.provider === provider.name && row.userId === userId && row.entity === 'pages').map(row => row.entityId));
    for (const id of useCanvasStore.getState().getUnsavedPageIds()) blocked.add(id);
    const localIds = new Set(pages.map(page => page.id));
    const known = rows.filter((row): row is RevisionState => row.provider === 'state' && row.bindingProvider === provider.name && row.userId === userId && row.entity === 'pages' && row.localEpoch === localSyncEpoch() && !!row.base && !row.conflict && localIds.has(row.entityId) && !blocked.has(row.entityId));
    return provider.pullChanges(userId, known.map(row => ({ id: row.entityId, revision: row.base! })));
  }
  public invalidateCloudCheckpoints() {
    this.cloudCheckpoints.clear();
    this.changeRevision++;
    // Other tabs sharing this database must also discard their short-check cache.
    invalidateLocalSyncEpoch();
  }
  private operationTail: Promise<void> = Promise.resolve();
  private fullSyncPromise: Promise<SyncStats> | null = null;
  private fullSyncBinding = '';
  private changeRevision = 0;
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.operationTail.then(async (): Promise<T> => {
      if (typeof navigator !== 'undefined' && navigator.locks) return await navigator.locks.request('notes-cloud-sync', operation);
      return await operation();
    });
    this.operationTail = next.then(() => {}, () => {});
    return next;
  }
  private tursoProvider: TursoProvider;
  private supabaseProvider: SupabaseProvider;
  private idleTimer: any = null;
  private maxWaitTimer: any = null;
  private retryTimer: any = null;
  private retryDelay = 2000;
  private readonly IDLE_DELAY = 5000;
  private readonly MAX_WAIT = 30000;
  private pendingIds = new Set<string>();

  public resetPending() {
    this.clearTimers();
    this.pendingIds.clear();
    useSyncStore.setState({ pendingCount: 0 });
  }

  private trackPending(entries: OutboxEntry[]) {
    this.pendingIds = new Set(entries.map(entry => `${entry.entity}:${entry.entityId}`));
    useSyncStore.setState({ pendingCount: this.pendingIds.size });
  }

  private markPending() {
    const { status, errorMessage } = useSyncStore.getState();
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    useSyncStore.setState({
      pendingCount: this.pendingIds.size,
      status: errorMessage ? 'error' : offline ? 'offline' : status === 'syncing' ? 'syncing' : 'pending',
    });
  }

  constructor() {
    this.tursoProvider = new TursoProvider();
    this.supabaseProvider = new SupabaseProvider();

    // Best effort only; browsers may stop network work when a tab closes.
    if (typeof window !== 'undefined') {
      const active = () => useSyncStore.getState().userId && this.getActiveProvider();
      const resume = () => {
        if (active() && navigator.onLine !== false) void this.syncAll().catch(() => {});
      };
      window.addEventListener('online', resume);
      window.addEventListener('offline', () => {
        if (active() && !useSyncStore.getState().errorMessage) useSyncStore.getState().setStatus('offline');
      });
      window.addEventListener('beforeunload', () => { if (active()) void this.flushPendingChanges(); });
      document.addEventListener('visibilitychange', () => {
        if (!active()) return;
        if (document.visibilityState === 'visible') resume();
        else if (navigator.onLine !== false) {
          void useCanvasStore.getState().flushAllSaves().then(() => this.flushPendingChanges()).catch(() => {});
        }
      });
    }
  }

  public setAuthTokenProvider(provider: AccessTokenProvider | null, sessionProvider?: AccessTokenProvider | null) {
    this.supabaseProvider.setTokenProvider(provider);
    this.tursoProvider.setTokenProvider?.(sessionProvider === undefined ? provider : sessionProvider);
  }

  private getActiveProvider(): ISyncProvider | null {
    const { providerType } = useSyncStore.getState();
    if (providerType === 'turso') return this.tursoProvider;
    if (providerType === 'supabase') return this.supabaseProvider;
    return null; // 'local'
  }

  public notifyChange(payload: SyncPayload) {
    this.changeRevision++;
    const { userId, providerType } = useSyncStore.getState();
    if (providerType === 'local') {
      return; // Локальный режим, в облако ничего не отправляем
    }

    // Intent was committed atomically by storage.ts; this notification only wakes the sender.

    if (!userId) {
      // Unsent intent survives in IndexedDB even while authentication is loading.
      return;
    }
    if (payload.pageElements?.pageId) this.pendingIds.add(`pages:${payload.pageElements.pageId}`);
    for (const entity of ['notebooks', 'sections', 'pages'] as const) {
      for (const row of payload[entity] || []) this.pendingIds.add(`${entity}:${row.id}`);
    }
    this.markPending();

    // Для структурных изменений (создание/изменение блокнота или раздела) отправляем быстрее (500мс)
    const isStructural =
      (payload.notebooks && payload.notebooks.length > 0) ||
      (payload.sections && payload.sections.length > 0);

    const delay = isStructural ? 500 : this.IDLE_DELAY;

    // Перезапуск таймера бездействия
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }
    this.idleTimer = setTimeout(() => {
      this.flushPendingChanges();
    }, delay);

    // Таймер максимального ожидания
    if (!this.maxWaitTimer) {
      this.maxWaitTimer = setTimeout(() => {
        this.flushPendingChanges();
      }, this.MAX_WAIT);
    }
  }

  /**
   * Уведомление об удалении блокнотов, разделов или страниц
   */
  public notifyDelete(item: { notebookIds?: string[]; sectionIds?: string[]; pageIds?: string[] }) {
    this.changeRevision++;
    const { userId, providerType } = useSyncStore.getState();
    if (!userId || providerType === 'local') return;

    for (const id of item.notebookIds || []) this.pendingIds.add(`notebooks:${id}`);
    for (const id of item.sectionIds || []) this.pendingIds.add(`sections:${id}`);
    for (const id of item.pageIds || []) this.pendingIds.add(`pages:${id}`);
    this.markPending();
    void this.flushPendingChanges();
  }

  public flushPendingChanges(): Promise<boolean> {
    return this.serialize(() => this.flushPendingChangesNow());
  }

  public async getConflicts() {
    const { userId, providerType } = useSyncStore.getState();
    const provider = this.getActiveProvider();
    if (!userId || !provider || providerType === 'local' || !isSyncOwner(userId)) return [];
    const result = await listConflicts(await getDB(), { provider: providerType, userId }, provider);
    if (useSyncStore.getState().userId !== userId || this.getActiveProvider() !== provider) throw new Error('Аккаунт изменился');
    if (result.length && !useSyncStore.getState().errorMessage) useSyncStore.getState().setError(`Различаются версии ${result.length} заметок. Выберите рабочую версию в настройках синхронизации.`);
    if (!result.length && isVersionConflictMessage(useSyncStore.getState().errorMessage)) {
      const pending = await pendingOutbox({ provider: providerType, userId });
      if (useSyncStore.getState().userId !== userId || this.getActiveProvider() !== provider) throw new Error('Аккаунт изменился');
      this.trackPending(pending);
      useSyncStore.getState().setError(null);
    }
    return result;
  }

  public async getConflictHistory(): Promise<string[]> {
    const { userId, providerType } = useSyncStore.getState();
    if (!userId || providerType === 'local' || !isSyncOwner(userId)) return [];
    const rows = await (await getDB()).getAll('syncOutbox');
    if (useSyncStore.getState().userId !== userId || useSyncStore.getState().providerType !== providerType) return [];
    return rows.filter(row => row.provider === 'state' && row.bindingProvider === providerType && row.userId === userId).flatMap(row => 'alternatives' in row ? (row.alternatives || []).map(version => String(version.record.title || '')) : []);
  }

  public chooseConflict(entity: OutboxEntity, id: string, choice: 'local' | 'cloud'): Promise<void> {
    return this.serialize(async () => {
      const { userId, providerType } = useSyncStore.getState(); const provider = this.getActiveProvider();
      if (!userId || !provider?.guarded || providerType === 'local' || !isSyncOwner(userId)) throw new Error('Выбор версии доступен для текущего аккаунта облака');
      await useCanvasStore.getState().flushAllSaves();
      const edits = useCanvasStore.getState().getEditRevision();
      const isCurrent = () => useCanvasStore.getState().getEditRevision() === edits && useSyncStore.getState().userId === userId && this.getActiveProvider() === provider;
      await resolveConflict(await getDB(), { provider: providerType, userId }, provider, entity, id, choice, isCurrent);
      if (isCurrent()) await useNotebookStore.getState().refreshFromStorage();
      if (!await this.flushPendingChangesNow()) throw new Error(useSyncStore.getState().errorMessage || 'Выбранная версия сохранена локально, но ещё не отправлена в облако. Повторите синхронизацию.');
      await this.getConflicts();
    });
  }

  private async sendGuarded(provider: ISyncProvider, userId: string, entry: OutboxEntry, snapshot: NonNullable<Awaited<ReturnType<typeof readOutboxSnapshot>>>, cloud: import('./types').CloudPullResult, assertContext: () => void): Promise<boolean> {
    const db = await getDB();
    const state = await getRevision(db, entry, entry.entity, entry.entityId);
    const remote = cloud[entry.entity].find(row => row.id === entry.entityId);
    const remoteElements = entry.entity === 'pages' ? cloudElementsFor(cloud, entry.entityId) : undefined;
    const actual = await versionHash(entry.entity, remote, remoteElements);
    const deleting = entry.action === 'delete' || !!snapshot.record?.deletedAt;
    if (!deleting && !snapshot.record) throw new Error('Объект очереди отсутствует локально; пустая отправка заблокирована');
    const desiredRecord = deleting ? remote && { ...remote, deletedAt: 1 } : { ...snapshot.record, deletedAt: null };
    const desired = await versionHash(entry.entity, desiredRecord, snapshot.elements);
    const desiredContent = await contentVersionHash(entry.entity, desiredRecord, snapshot.elements);
    assertContext();
    if (desired === actual || !deleting && canonicalContentVersion(entry.entity, desiredRecord, snapshot.elements) === canonicalContentVersion(entry.entity, remote, remoteElements)) {
      if (!deleting && entry.entity === 'pages') await this.uploadPageAssets(db, provider, snapshot.elements || {}, assertContext);
      await acknowledgeOutbox(entry, actual, desiredContent); return true;
    }
    const expected = Object.prototype.hasOwnProperty.call(entry, 'base') ? entry.base : state?.base;
    if (state?.conflict || expected === undefined && actual !== null || expected !== undefined && expected !== actual) {
      await flagConflict(db, entry);
      useSyncStore.getState().setError('Есть разные версии заметок. Обе сохранены; откройте конфликты в настройках синхронизации.');
      return false;
    }
    if (!deleting && entry.entity === 'pages') await this.uploadPageAssets(db, provider, snapshot.elements || {}, assertContext);
    try {
      const result = await provider.commit!(userId, { entity: entry.entity, id: entry.entityId, action: deleting ? 'delete' : 'put', expected: expected ?? null, record: snapshot.record, elements: snapshot.elements || undefined });
      assertContext();
      const checkpointKey = JSON.stringify([provider.name, userId]);
      const previousCheckpoint = this.cloudCheckpoints.get(checkpointKey);
      if (result.syncToken && previousCheckpoint?.localEpoch === localSyncEpoch() && result.previousSyncToken === previousCheckpoint.token) this.cloudCheckpoints.set(checkpointKey, { token: result.syncToken, localEpoch: previousCheckpoint.localEpoch });
      else this.cloudCheckpoints.delete(checkpointKey);
      await acknowledgeOutbox(entry, result.revision, desiredContent);
      const rows = cloud[entry.entity] as any[];
      const next = deleting ? remote && { ...remote, deletedAt: Date.now() } : { ...snapshot.record, deletedAt: null, updatedAt: Date.now() };
      if (next) { const index = rows.findIndex(row => row.id === entry.entityId); if (index < 0) rows.push(next); else rows[index] = next; }
      if (entry.entity === 'pages' && !deleting) {
        cloud.elements = cloud.elements.filter(el => el.pageId !== entry.entityId);
        for (const [key, type] of [['strokes', 'stroke'], ['shapes', 'shape'], ['textBlocks', 'textBlock']] as const) for (const data of snapshot.elements?.[key] || []) cloud.elements.push({ id: data.id, pageId: entry.entityId, type, data, updatedAt: Date.now() });
      }
      return true;
    } catch (error) {
      if ((error as Error & { status?: number }).status === 409) {
        await flagConflict(db, entry);
        useSyncStore.getState().setError('Облако изменилось во время отправки. Локальные правки сохранены; откройте конфликты в настройках синхронизации.');
        return false;
      }
      throw error;
    }
  }

  private async uploadPageAssets(db: Awaited<ReturnType<typeof getDB>>, provider: ISyncProvider, elements: Partial<import('./compression').PageElementsBundle>, assertContext: () => void) {
    for (const id of assetIds(elements)) {
      const asset = await db.get('assets', id);
      if (!asset?.blob || !provider.uploadAsset) throw new Error('Оригинал изображения отсутствует на этом устройстве. Отправка страницы приостановлена; другие версии сохранены.');
      await provider.uploadAsset(id, asset.blob); assertContext();
    }
  }

  private clearTimers() {
    // Сбрасываем таймеры
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.maxWaitTimer) {
      clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private async flushPendingChangesNow(): Promise<boolean> {
    this.clearTimers();

    const { userId } = useSyncStore.getState();
    const provider = this.getActiveProvider();
    if (!userId || !provider) return true;

    try {
      if (!isSyncOwner(userId)) throw new Error('Локальные заметки связаны с другим аккаунтом. Отправка в этот аккаунт остановлена.');
      const binding = { provider: useSyncStore.getState().providerType as 'turso' | 'supabase', userId };
      const assertContext = () => {
        if (useSyncStore.getState().userId !== userId || this.getActiveProvider() !== provider || !isSyncOwner(userId)) throw new Error('Аккаунт или провайдер изменился; очередь сохранена для повтора.');
      };
      // Changing provider must not bypass the explicit first-login decision.
      const entries = await pendingOutbox(binding, true);
      assertContext();
      this.trackPending(entries);
      if (entries.some(entry => entry.userId === null)) {
        useSyncStore.getState().setError('Есть локальные правки, сделанные до входа. В настройках облака выберите, отправлять ли их в этот аккаунт.');
        return false;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        useSyncStore.getState().setStatus('offline');
        return false;
      }
      if (!entries.length) return true;
      useSyncStore.getState().setStatus('syncing');
      const parents = provider.guarded && entries.some(e => e.action === 'put' && e.entity !== 'notebooks')
        ? await unconfirmedParents(binding, entries) : [];
      assertContext();
      const restoredCloud = provider.guarded && provider.pullEntities
        ? await provider.pullEntities(userId, [...entries.map(entry => ({ entity: entry.entity, id: entry.entityId })), ...parents])
        : provider.guarded || entries.some(entry => entry.sessionId !== outboxSessionId) ? await provider.pullAll(userId) : null;
      if (restoredCloud) validateCloudPull(restoredCloud);
      assertContext();
      if (restoredCloud && parents.length) entries.push(...await queueMissingParents(binding, parents, restoredCloud));
      entries.sort((a, b) => ['notebooks', 'sections', 'pages'].indexOf(a.entity) - ['notebooks', 'sections', 'pages'].indexOf(b.entity));
      const blocked = new Set<string>();
      for (const entry of entries) {
        assertContext();
        const snapshot = await readOutboxSnapshot(entry);
        if (!snapshot) continue; // A newer operation replaced this entry.
        assertContext();
        if (provider.guarded && restoredCloud) {
          if (snapshot.notebook && blocked.has(`notebooks:${snapshot.notebook.id}`) ||
            snapshot.section && blocked.has(`sections:${snapshot.section.id}`)) continue;
          if (!await this.sendGuarded(provider, userId, entry, snapshot, restoredCloud, assertContext)) blocked.add(`${entry.entity}:${entry.entityId}`);
          continue;
        }
        if (restoredCloud && entry.sessionId !== outboxSessionId) {
          const replay = checkOutboxReplay(snapshot, restoredCloud);
          if (replay === 'conflict') {
            useSyncStore.getState().setError('После перезапуска локальные правки из очереди отличаются от облака. Обе версии оставлены на своих местах; автоматическая отправка остановлена до выбора версии.');
            return false;
          }
          if (replay === 'acknowledged') { await acknowledgeOutbox(entry); continue; }
        }
        if (entry.action === 'delete' || snapshot.record?.deletedAt) {
          const field = entry.entity === 'notebooks' ? 'notebookIds' : entry.entity === 'sections' ? 'sectionIds' : 'pageIds';
          await provider.deleteItems(userId, { [field]: [entry.entityId] });
        } else {
          if (!snapshot.record) throw new Error('Объект из очереди отсутствует локально. Отправка пустой страницы заблокирована.');
          if (entry.entity === 'notebooks') await provider.pushNotebooks(userId, [snapshot.notebook!]);
          else if (entry.entity === 'sections') await provider.pushSections(userId, [snapshot.section!]);
          else {
            await provider.pushPages(userId, [snapshot.page!]);
            assertContext();
            await provider.pushPageElements(userId, entry.entityId, snapshot.elements!);
          }
        }
        assertContext();
        await acknowledgeOutbox(entry);
      }
      const remaining = await pendingOutbox(binding);
      assertContext();
      this.trackPending(remaining);
      if (blocked.size) return false;
      this.retryDelay = 2000;
      const conflicts = (await (await getDB()).getAll('syncOutbox')).filter(row => row.provider === 'state' && row.bindingProvider === binding.provider && row.userId === userId && row.conflict);
      assertContext();
      if (conflicts.length) useSyncStore.getState().setError(`Различаются версии ${conflicts.length} заметок. Выберите рабочую версию в настройках синхронизации.`);
      else {
        useSyncStore.getState().setError(null);
        if (!this.pendingIds.size) useSyncStore.getState().setLastSyncedAt(Date.now());
      }
      if (remaining.length && !this.idleTimer) this.idleTimer = setTimeout(() => { this.idleTimer = null; void this.flushPendingChanges(); }, 500);
      return true;
    } catch (err: any) {
      console.error('[SyncEngine] Durable queue retained after send failure:', err);
      if (useSyncStore.getState().userId === userId && this.getActiveProvider() === provider && isSyncOwner(userId)) {
        useSyncStore.getState().setError(err.message || 'Ошибка синхронизации');
        this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.flushPendingChanges(); }, this.retryDelay);
        this.retryDelay = Math.min(this.retryDelay * 2, 60000);
      }
      return false;
    }
  }

  /**
   * Полная двусторонняя синхронизация:
   * 1. Сбрасывает текущие очереди изменений в сеть.
   * 2. Выполняет PUSH локальных данных (блокноты, разделы, страницы, элементы), которых еще нет в облаке.
   * 3. Выполняет PULL облачных данных в локальную базу IndexedDB.
   * 4. Применяет входящие данные атомарно; спорные замены и удаления сохраняют локальную версию.
   */
  public syncAll(): Promise<SyncStats> {
    const { userId, providerType } = useSyncStore.getState();
    const binding = JSON.stringify([userId, providerType]);
    if (this.fullSyncPromise && this.fullSyncBinding === binding) return this.fullSyncPromise;
    this.fullSyncBinding = binding;
    const operation = this.serialize(() => {
      if (userId !== useSyncStore.getState().userId || providerType !== useSyncStore.getState().providerType) {
        throw new Error('Аккаунт или провайдер изменился. Синхронизация отменена.');
      }
      return this.syncAllNow();
    });
    this.fullSyncPromise = operation;
    const finish = () => { if (this.fullSyncPromise === operation) this.fullSyncPromise = null; };
    void operation.then(finish, finish);
    return operation;
  }

  private async syncAllNow(): Promise<SyncStats> {
    const { userId } = useSyncStore.getState();
    const provider = this.getActiveProvider();
    if (!userId || !provider) {
      return {
        pushed: { notebooks: 0, sections: 0, pages: 0 },
        pulled: { notebooks: 0, sections: 0, pages: 0, elements: 0 },
      };
    }

    useSyncStore.getState().setStatus('syncing');

    try {
      // 1. Сначала сбрасываем накопившиеся изменения из очереди
      await useCanvasStore.getState().flushAllSaves();
      if (useSyncStore.getState().userId !== userId || this.getActiveProvider() !== provider) throw new Error('Аккаунт или провайдер изменился во время синхронизации');
      if (!await this.flushPendingChangesNow()) throw new Error(useSyncStore.getState().errorMessage || 'Отправка изменений не завершена. Загрузка облака приостановлена, локальные заметки сохранены.');
      if (useSyncStore.getState().userId !== userId || this.getActiveProvider() !== provider) throw new Error('Аккаунт или провайдер изменился во время синхронизации');
      useSyncStore.getState().setStatus('syncing');

      // 2. Читаем все локальные данные из IndexedDB
      const snapshotRevision = this.changeRevision;
      const snapshotEdits = useCanvasStore.getState().getEditRevision();
      const db = await getDB();
      const localNotebooks = await db.getAll('notebooks');
      const localSections = await db.getAll('sections');
      const localPages = await db.getAll('pages');

      const checkpointKey = JSON.stringify([provider.name, userId]);
      const checkpoint = this.cloudCheckpoints.get(checkpointKey);
      if (provider.getSyncToken && checkpoint && checkpoint.localEpoch === localSyncEpoch()) {
        const token = await provider.getSyncToken(userId);
        const states = await db.getAll('syncOutbox');
        const unresolved = states.some(row => row.provider === 'state' && row.bindingProvider === provider.name && row.userId === userId && row.conflict || row.provider === provider.name && row.userId === userId);
        if (snapshotRevision !== this.changeRevision || snapshotEdits !== useCanvasStore.getState().getEditRevision() || useSyncStore.getState().userId !== userId || this.getActiveProvider() !== provider) throw new Error('Во время проверки облака появились правки или изменился аккаунт. Повторите синхронизацию.');
        if (token === checkpoint.token && checkpoint.localEpoch === localSyncEpoch() && !unresolved && !useCanvasStore.getState().getUnsavedPageIds().length) {
          useSyncStore.getState().setError(null);
          useSyncStore.getState().setLastSyncedAt(Date.now());
          return { pushed: { notebooks: 0, sections: 0, pages: 0, elements: 0 }, pulled: { notebooks: 0, sections: 0, pages: 0, elements: 0 } };
        }
      }

      // 3. Получаем все данные из облака
      let cloudData = await this.pullForSync(provider, userId, localPages);
      validateCloudPull(cloudData);
      if (snapshotRevision !== this.changeRevision || snapshotEdits !== useCanvasStore.getState().getEditRevision()) throw new Error('Во время загрузки облака появились локальные правки. Входящая синхронизация отменена; повторите после сохранения.');
      if (useSyncStore.getState().userId !== userId || this.getActiveProvider() !== provider) throw new Error('Аккаунт или провайдер изменился во время синхронизации');
      const pushedPageIds = new Set<string>();

      const cloudNbMap = new Map(cloudData.notebooks.map((n) => [n.id, n]));
      const cloudSecMap = new Map(cloudData.sections.map((s) => [s.id, s]));
      const cloudPageMap = new Map(cloudData.pages.map((p) => [p.id, p]));

      // Adopt an existing account on first login instead of uploading a
      // second empty notebook. The pull transaction rechecks this snapshot.
      const replaceStarter = !!provider.guarded && isEmptyStarter(localNotebooks, localSections, localPages) &&
        cloudData.pages.some(page => {
          const section = cloudSecMap.get(page.sectionId);
          const notebook = section && cloudNbMap.get(section.notebookId);
          return !page.deletedAt && !!section && !section.deletedAt && !!notebook && !notebook.deletedAt;
        }) && !useCanvasStore.getState().getUnsavedPageIds().length &&
        (await Promise.all((['strokes', 'shapes', 'textBlocks', 'assets', 'syncOutbox'] as const).map(name => db.count(name)))).every(count => !count);

      let pushedNotebooks = 0;
      let pushedSections = 0;
      let pushedPages = 0;
      let pushedElements = 0;
      let pulledNotebooks = 0;
      let pulledSections = 0;
      let pulledPages = 0;
      let pulledElements = 0;

      // 4. ЭТАП PUSH: локальные данные -> в облако
      if (provider.guarded && !replaceStarter) {
        const uploaded = new Set<string>();
        // A verified, unchanged page already had its assets confirmed when
        // committed or downloaded. Never preload its canvas or hash files again.
        const omitted = new Set(cloudData.omittedPages?.map(page => page.id));
        for (const page of localPages) if (!page.deletedAt && cloudPageMap.has(page.id) && provider.uploadAsset && !omitted.has(page.id)) {
          const textBlocks = await db.getAllFromIndex('textBlocks', 'by-page', page.id);
          for (const id of assetIds({ textBlocks })) if (!uploaded.has(id)) {
            const asset = await db.get('assets', id);
            if (asset?.blob) { await provider.uploadAsset(id, asset.blob); uploaded.add(id); }
            if (useSyncStore.getState().userId !== userId || this.getActiveProvider() !== provider) throw new Error('Аккаунт изменился; синхронизация остановлена');
          }
        }
        if (snapshotRevision !== this.changeRevision || snapshotEdits !== useCanvasStore.getState().getEditRevision() || useSyncStore.getState().userId !== userId || this.getActiveProvider() !== provider) throw new Error('Заметки или аккаунт изменились. Синхронизация приостановлена.');
        const tx = db.transaction('syncOutbox', 'readwrite');
        for (const [entity, rows, remote] of [['notebooks', localNotebooks, cloudNbMap], ['sections', localSections, cloudSecMap], ['pages', localPages, cloudPageMap]] as const) {
          for (const row of rows) if (!row.deletedAt && !remote.has(row.id)) {
            await queueLocalChange(tx, entity, row.id, 'put', { provider: provider.name as 'turso' | 'supabase', userId });
            if (entity === 'notebooks') pushedNotebooks++;
            if (entity === 'sections') pushedSections++;
            if (entity === 'pages') pushedPages++;
          }
        }
        await tx.done;
        if (pushedNotebooks || pushedSections || pushedPages) {
          if (!await this.flushPendingChangesNow()) throw new Error(useSyncStore.getState().errorMessage || 'Очередь сохранена; отправка приостановлена');
          cloudData = await this.pullForSync(provider, userId, localPages);
          validateCloudPull(cloudData);
        }
      } else if (!provider.guarded) {
      // А) Блокноты
      const nbsToPush: Notebook[] = [];
      for (const nb of localNotebooks) {
        const cNb = cloudNbMap.get(nb.id);
        if (!cNb && !nb.deletedAt) {
          nbsToPush.push(nb);
        }
      }
      if (nbsToPush.length > 0) {
        await provider.pushNotebooks(userId, nbsToPush);
        pushedNotebooks += nbsToPush.length;
      }

      // Б) Разделы
      const secsToPush: Section[] = [];
      const secIdsToDeleteInCloud: string[] = [];
      for (const sec of localSections) {
        const cSec = cloudSecMap.get(sec.id);
        if (sec.deletedAt) {
          if (cSec && !cSec.deletedAt) {
            secIdsToDeleteInCloud.push(sec.id);
          }
        } else {
          if (!cSec) {
            secsToPush.push(sec);
          } else if (cSec.deletedAt && (sec.updatedAt || 0) > (cSec.deletedAt || 0)) {
            secsToPush.push(sec);
          }
        }
      }
      if (secsToPush.length > 0) {
        await provider.pushSections(userId, secsToPush);
        pushedSections += secsToPush.length;
      }

      // В) Страницы
      const pagesToPush: Page[] = [];
      const pageIdsToDeleteInCloud: string[] = [];
      for (const pg of localPages) {
        const cPg = cloudPageMap.get(pg.id);
        if (pg.deletedAt) {
          if (cPg && !cPg.deletedAt) {
            pageIdsToDeleteInCloud.push(pg.id);
          }
        } else {
          if (!cPg) {
            pagesToPush.push(pg);
          }
        }
      }

      if (pagesToPush.length > 0) {
        pushedPages += pagesToPush.length;
        for (const page of pagesToPush) pushedPageIds.add(page.id);
      }

      // Г) Элементы страниц (штрихи, рисунки, фигуры, текст)
      for (const pg of localPages) {
        if (pg.deletedAt) continue;
        const pageData = await loadPageData(pg.id);
        const localElementsCount =
          pageData.strokes.length + pageData.shapes.length + pageData.textBlocks.length;
        const hasLocalElements = localElementsCount > 0;

        const cPg = cloudPageMap.get(pg.id);

        // Automatic reconciliation uploads only pages absent from the cloud.
        // Existing pages are sent through the explicit local-change queue, not timestamp guesses.
        if (!cPg && (hasLocalElements || pagesToPush.some((p) => p.id === pg.id))) {
          const tx = db.transaction('syncOutbox', 'readwrite');
          await queueLocalChange(tx, 'pages', pg.id);
          await tx.done;
          if (!await this.flushPendingChangesNow()) throw new Error(useSyncStore.getState().errorMessage || 'Содержимое новой страницы осталось в очереди для повтора.');
          pushedPageIds.add(pg.id);
          pushedElements += localElementsCount;
        }
      }

      if (secIdsToDeleteInCloud.length > 0 || pageIdsToDeleteInCloud.length > 0) {
        await provider.deleteItems(userId, {
          sectionIds: secIdsToDeleteInCloud,
          pageIds: pageIdsToDeleteInCloud,
        });
      }
      }

      if (snapshotRevision !== this.changeRevision || snapshotEdits !== useCanvasStore.getState().getEditRevision()) throw new Error('Локальные заметки изменились во время отправки. Загрузка облака приостановлена.');
      const pending = await pendingOutbox({ provider: useSyncStore.getState().providerType as 'turso' | 'supabase', userId });
      const protectedPageIds = new Set([...pushedPageIds, ...pending.filter(entry => entry.entity === 'pages').map(entry => entry.entityId), ...useCanvasStore.getState().getUnsavedPageIds()]);
      const editRevision = useCanvasStore.getState().getEditRevision();
      const changeRevision = this.changeRevision;
      const isCurrent = () =>
        useCanvasStore.getState().getEditRevision() === editRevision && this.changeRevision === changeRevision &&
        useSyncStore.getState().userId === userId && this.getActiveProvider() === provider;
      const result = provider.guarded
        ? await applyVersionedPull(db, cloudData, provider, { provider: provider.name as 'turso' | 'supabase', userId }, protectedPageIds, isCurrent, replaceStarter ? replaceEmptyStarter : undefined)
        : await applyCloudPull(db, cloudData, protectedPageIds, isCurrent);
      ({ notebooks: pulledNotebooks, sections: pulledSections, pages: pulledPages, elements: pulledElements } = result.pulled);

      // 6. Обновление UI хранилища
      const hasChanges = pulledNotebooks > 0 || pulledSections > 0 || pulledPages > 0 || pulledElements > 0;
      if (!replaceStarter && hasChanges && useCanvasStore.getState().saveStatus === 'saved') {
        await useNotebookStore.getState().refreshFromStorage(result.changedPageIds);
      }

      console.log(
        `[SyncEngine] syncAll complete. Pushed: nb=${pushedNotebooks}, sec=${pushedSections}, pg=${pushedPages}, el=${pushedElements}. Pulled: nb=${pulledNotebooks}, sec=${pulledSections}, pg=${pulledPages}, el=${pulledElements}`
      );

      this.retryDelay = 2000;
      if (useSyncStore.getState().userId !== userId || this.getActiveProvider() !== provider) throw new Error('Аккаунт или провайдер изменился во время синхронизации');
      useSyncStore.getState().setError(null);

      if (result.conflicts.size) useSyncStore.getState().setError(`Различаются версии ${result.conflicts.size} страниц. Локальные рисунки и текст сохранены; автоматическая замена и облачное удаление этих страниц приостановлены.`);
      else if (!this.pendingIds.size) useSyncStore.getState().setLastSyncedAt(Date.now());
      if (cloudData.syncToken && !result.conflicts.size && !protectedPageIds.size && !this.pendingIds.size) this.cloudCheckpoints.set(checkpointKey, { token: cloudData.syncToken, localEpoch: localSyncEpoch() });
      else this.cloudCheckpoints.delete(checkpointKey);

      return {
        pushed: {
          notebooks: pushedNotebooks,
          sections: pushedSections,
          pages: pushedPages,
          elements: pushedElements,
        },
        pulled: {
          notebooks: pulledNotebooks,
          sections: pulledSections,
          pages: pulledPages,
          elements: pulledElements,
        },
      };
    } catch (err: any) {
      console.error('[SyncEngine] syncAll failed:', err);
      if (useSyncStore.getState().userId !== userId || this.getActiveProvider() !== provider) throw err;
      if (useSyncStore.getState().status === 'offline') throw new Error('Нет сети. Синхронизация продолжится при подключении.');
      let msg = err.message || 'Ошибка синхронизации';
      if (
        msg.includes('socket disconnected') ||
        msg.includes('ECONNRESET') ||
        msg.includes('Failed to fetch') ||
        msg.includes('Client network')
      ) {
        msg = 'Облако недоступно. Проверьте подключение и повторите синхронизацию.';
      }
      useSyncStore.getState().setError(msg);
      throw err;
    }
  }
}

export const syncEngine = new SyncEngine();
