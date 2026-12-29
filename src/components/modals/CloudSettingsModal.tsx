import React, { useState, useEffect } from 'react';
import {
  X,
  HardDrive,
  Zap,
  Database,
  RefreshCw,
  CheckCircle,
  Clock3,
  AlertCircle,
  Cloud,
  User,
} from 'lucide-react';
import { useUser } from '@clerk/clerk-react';
import { useSyncStore, syncEngine } from '../../services/sync/syncEngine';
import { useUiStore } from '../../store/useUiStore';
import { SyncProviderType } from '../../services/sync/types';
import { claimUnownedOutbox } from '../../services/sync/outbox';
import { hasPersonalWorkspace, isSyncOwner } from '../../services/sync/outboxContext';
import type { ConflictSummary } from '../../services/sync/conflicts';

export const CloudSettingsModal: React.FC = () => {
  const { isCloudSettingsOpen, setCloudSettingsOpen } = useUiStore();
  const { providerType, setProviderType, status, lastSyncedAt, errorMessage, pendingCount } = useSyncStore();
  const { isSignedIn, user } = useUser();
  const [isManualSyncing, setIsManualSyncing] = useState(false);
  const [syncSuccessMsg, setSyncSuccessMsg] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<ConflictSummary[]>([]);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [conflictHistory, setConflictHistory] = useState<string[]>([]);
  useEffect(() => {
    if (status !== 'synced' || !isCloudSettingsOpen) setSyncSuccessMsg(null);
  }, [status, isCloudSettingsOpen, providerType]);
  useEffect(() => {
    let current = true;
    setConflicts([]); setConflictError(null); setConflictHistory([]);
    if (isCloudSettingsOpen && providerType !== 'local' && isSignedIn) void Promise.all([syncEngine.getConflicts(), syncEngine.getConflictHistory()]).then(([rows, history]) => {
      if (current) {
        setConflicts(rows);
        setConflictHistory(history);
      }
    }).catch(() => { if (current) setConflictError('Не удалось прочитать облачные версии. Повторите синхронизацию после восстановления связи.'); });
    return () => { current = false; };
  }, [isCloudSettingsOpen, providerType, isSignedIn, user?.id, errorMessage]);

  if (!isCloudSettingsOpen) return null;
  const personalOffline = !isSignedIn && hasPersonalWorkspace();

  const handleProviderChange = (type: SyncProviderType) => {
    setProviderType(type);
    if (isSignedIn && type !== 'local') {
      void syncEngine.syncAll().catch(() => {});
    }
  };

  const handleManualSync = async () => {
    if (!isSignedIn) {
      alert('Для синхронизации с облаком сначала выполните вход в аккаунт.');
      return;
    }
    if (providerType === 'local') {
      alert('У вас выбран локальный режим. Переключитесь на Turso или Supabase для облачной синхронизации.');
      return;
    }

    setIsManualSyncing(true);
    setSyncSuccessMsg(null);
    try {
      const stats = await syncEngine.syncAll();
      setConflicts(await syncEngine.getConflicts());
      if (useSyncStore.getState().status !== 'synced') return;
      const pushedTotal = stats.pushed.notebooks + stats.pushed.sections + stats.pushed.pages;
      const pushedElem = stats.pushed.elements || 0;
      const pulledTotal = stats.pulled.notebooks + stats.pulled.sections + stats.pulled.pages;
      const pulledElem = stats.pulled.elements || 0;

      let msg = 'Синхронизация завершена!';
      if (pushedTotal > 0 || pulledTotal > 0 || pushedElem > 0 || pulledElem > 0) {
        const parts: string[] = [];
        if (pushedTotal > 0 || pushedElem > 0) {
          const detail = pushedElem > 0 ? ` (рисунков/блоков: ${pushedElem})` : '';
          parts.push(`отправлено: ${pushedTotal}${detail}`);
        }
        if (pulledTotal > 0 || pulledElem > 0) {
          const detail = pulledElem > 0 ? ` (рисунков/блоков: ${pulledElem})` : '';
          parts.push(`получено: ${pulledTotal}${detail}`);
        }
        msg = `Успешно: ${parts.join(', ')}`;
      } else {
        msg = 'Все блокноты, разделы, страницы и рисунки уже синхронизированы!';
      }
      setSyncSuccessMsg(msg);
      setTimeout(() => setSyncSuccessMsg(null), 6000);
    } catch (e: any) {
      if (!useSyncStore.getState().errorMessage) setConflictError(e instanceof Error ? e.message : 'Не удалось обновить список конфликтов. Повторите синхронизацию.');
    } finally {
      setIsManualSyncing(false);
    }
  };

  const handleClaimDrafts = async () => {
    const userId = useSyncStore.getState().userId;
    if (!userId || providerType === 'local' || !isSyncOwner(userId)) return;
    setIsManualSyncing(true);
    setSyncSuccessMsg(null);
    try {
      await claimUnownedOutbox({ provider: providerType, userId }, true);
      await syncEngine.syncAll();
    } catch (error) {
      useSyncStore.getState().setError(error instanceof Error ? error.message : 'Не удалось отправить локальные правки');
    } finally { setIsManualSyncing(false); }
  };

  const handleConflict = async (item: ConflictSummary, choice: 'local' | 'cloud') => {
    setIsManualSyncing(true); setConflictError(null); setSyncSuccessMsg(null);
    try {
      await syncEngine.chooseConflict(item.entity, item.id, choice);
      const remaining = await syncEngine.getConflicts();
      setConflicts(remaining);
      setConflictHistory(await syncEngine.getConflictHistory());
      if (remaining.length === 0 && useSyncStore.getState().status === 'synced' && !useSyncStore.getState().errorMessage) {
        setSyncSuccessMsg('Конфликт версий успешно разрешён!');
        setTimeout(() => setSyncSuccessMsg(null), 4000);
      }
    } catch (error) { setConflictError(error instanceof Error ? error.message : 'Не удалось выбрать версию'); }
    finally { setIsManualSyncing(false); }
  };

  return (
    <div className="modal-backdrop" onClick={() => setCloudSettingsOpen(false)}>
      <div className="modal-content cloud-modal-content" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-with-icon">
            <Cloud size={20} className="modal-header-icon text-blue" />
            <h2>Хранилище и синхронизация</h2>
          </div>
          <button
            className="modal-close-btn"
            onClick={() => setCloudSettingsOpen(false)}
            title="Закрыть"
          >
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {/* Статус пользователя */}
          <div className="cloud-user-status-card">
            <div className="user-status-avatar">
              {isSignedIn && user?.imageUrl ? (
                <img src={user.imageUrl} alt="Avatar" className="user-avatar-img" />
              ) : (
                <User size={20} />
              )}
            </div>
            <div className="user-status-details">
              <div className="user-status-name">
                {isSignedIn ? user?.fullName || user?.username || 'Авторизованный пользователь'
                  : personalOffline ? 'Личные записи без сети' : 'Гостевой режим'}
              </div>
              <div className="user-status-sub">
                {isSignedIn ? (
                  <span className="text-muted">
                    {providerType === 'local' ? 'Выбран локальный режим' : 'Можно синхронизировать заметки между устройствами'}
                  </span>
                ) : (
                  <span className="text-muted">
                    {personalOffline ? 'Изменения сохраняются в этом браузере. Для синхронизации понадобится подтвердить вход.'
                      : 'Записи остаются в этом браузере. После входа их можно скопировать в аккаунт через настройки.'}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Выбор провайдера */}
          {isSignedIn && <>
          <div className="cloud-section-title">Хранилище данных</div>

          <div className="cloud-providers-list">
            {/* 1. Локально */}
            <button type="button"
              className={`cloud-provider-card ${providerType === 'local' ? 'selected' : ''}`}
              aria-pressed={providerType === 'local'}
              disabled={isManualSyncing || status === 'syncing'}
              onClick={() => handleProviderChange('local')}
            >
              <div className="provider-icon-wrapper local">
                <HardDrive size={22} />
              </div>
              <div className="provider-info">
                <div className="provider-header">
                  <span className="provider-name">Только на этом компьютере (IndexedDB)</span>
                  {providerType === 'local' && <span className="active-pill">Активно</span>}
                </div>
                <p className="provider-desc">
                  Правки сохраняются в этом профиле браузера. Чтобы перенести записи, сделайте копию JSON через меню «Файл».
                </p>
              </div>
            </button>

            {/* 2. Turso */}
            <button type="button"
              className={`cloud-provider-card ${providerType === 'turso' ? 'selected' : ''}`}
              aria-pressed={providerType === 'turso'}
              disabled={isManualSyncing || status === 'syncing'}
              onClick={() => handleProviderChange('turso')}
            >
              <div className="provider-icon-wrapper turso">
                <Zap size={22} />
              </div>
              <div className="provider-info">
                <div className="provider-header">
                  <span className="provider-name">Turso Cloud (libSQL / SQLite)</span>
                  <span className="badge-recommended">Рекомендуется</span>
                  {providerType === 'turso' && <span className="active-pill">Активно</span>}
                </div>
                <p className="provider-desc">
                  Изменения отправляются после паузы в работе. Перед переходом на другое устройство дождитесь подтверждения.
                </p>
              </div>
            </button>

            {/* 3. Supabase */}
            <button type="button"
              className={`cloud-provider-card ${providerType === 'supabase' ? 'selected' : ''}`}
              aria-pressed={providerType === 'supabase'}
              disabled={isManualSyncing || status === 'syncing'}
              onClick={() => handleProviderChange('supabase')}
            >
              <div className="provider-icon-wrapper supabase">
                <Database size={22} />
              </div>
              <div className="provider-info">
                <div className="provider-header">
                  <span className="provider-name">Supabase Cloud (PostgreSQL)</span>
                  {providerType === 'supabase' && <span className="active-pill">Активно</span>}
                </div>
                <p className="provider-desc">
                  Синхронизация через PostgreSQL. Нужен настроенный проект Supabase и доступ к сети.
                </p>
              </div>
            </button>
          </div>

          </>}

          {/* Индикатор статуса и ручной запуск */}
          {providerType !== 'local' && isSignedIn && (
            <div className="cloud-sync-footer">
              <div className="sync-info-row">
                <span className="sync-info-label">Статус:</span>
                <span role="status" className={`sync-status-indicator ${status}`}>
                  {status === 'syncing' ? (
                    <>
                      <RefreshCw size={14} className="spinning" /> Синхронизация…
                    </>
                  ) : status === 'error' ? (
                    <>
                      <AlertCircle size={14} /> Ошибка синхронизации
                    </>
                  ) : status !== 'synced' || pendingCount ? (
                    <>
                      <Clock3 size={14} /> {status === 'offline' ? 'Нет сети' : status === 'idle' ? 'Подключение' : 'Ожидание отправки'}
                    </>
                  ) : (
                    <>
                      <CheckCircle size={14} /> Синхронизировано
                    </>
                  )}
                </span>
                {lastSyncedAt && (
                  <span className="sync-time">
                    Последнее подтверждение {new Date(lastSyncedAt).toLocaleString('ru-RU')}
                  </span>
                )}
              </div>

              {pendingCount > 0 && <p>Ожидают отправки: {pendingCount}</p>}

              {errorMessage && (
                <div className="sync-error-banner">
                  <AlertCircle size={14} />
                  <span>{errorMessage}</span>
                </div>
              )}

              {errorMessage?.includes('сделанные до входа') && (
                <button className="btn-sync-now" disabled={isManualSyncing} onClick={handleClaimDrafts}>
                  Отправить все правки до входа в {providerType === 'turso' ? 'Turso' : 'Supabase'} для {user?.primaryEmailAddress?.emailAddress || user?.username || user?.id}
                </button>
              )}

              {conflictError && <div className="sync-error-banner"><AlertCircle size={14} /><span>{conflictError}</span></div>}
              {conflicts.length > 0 && <div className="sync-conflicts">
                <h3>Разные версии заметок</h3>
                <p>Выберите рабочую версию. Второй вариант страницы сохранится отдельной копией в её разделе; рисунки не смешиваются. Одинаковое количество объектов не означает одинаковое содержимое.</p>
                {conflicts.map(item => <div className="sync-conflict-card" key={`${item.entity}:${item.id}`}>
                  <div><strong>На устройстве:</strong> {item.localTitle}{item.entity === 'pages' && ` · объектов: ${item.localCount}`}</div>
                  <div><strong>В облаке:</strong> {item.cloudTitle}{item.entity === 'pages' && ` · объектов: ${item.cloudCount}`}</div>
                  {item.entity !== 'pages' && <p>Название второго варианта сохранится в истории синхронизации этого устройства.</p>}
                  <div className="sync-conflict-actions">
                    <button className="btn-secondary" disabled={isManualSyncing} onClick={() => handleConflict(item, 'local')}>Работать с локальной</button>
                    <button className="btn-secondary" disabled={isManualSyncing} onClick={() => handleConflict(item, 'cloud')}>Работать с облачной</button>
                  </div>
                </div>)}
              </div>}
              {conflictHistory.length > 0 && <details><summary>Сохранённые варианты названий</summary><ul>{conflictHistory.map((title, index) => <li key={index}>{title}</li>)}</ul></details>}

              {syncSuccessMsg && status === 'synced' && (
                <div className="sync-success-banner">
                  <CheckCircle size={14} />
                  <span>{syncSuccessMsg}</span>
                </div>
              )}

              <button
                className="btn-sync-now"
                onClick={handleManualSync}
                disabled={isManualSyncing || status === 'syncing'}
              >
                <RefreshCw size={15} className={isManualSyncing ? 'spinning' : ''} />
                <span>{isManualSyncing ? 'Синхронизируем...' : 'Синхронизировать сейчас'}</span>
              </button>
            </div>
          )}
        </div>

        <div className="modal-footer" style={{ display: 'flex', justifyContent: 'flex-end', padding: '12px 20px', borderTop: '1px solid var(--hairline)' }}>
          <button
            type="button"
            className="btn-primary"
            onClick={() => setCloudSettingsOpen(false)}
            style={{
              padding: '6px 18px',
              backgroundColor: 'var(--brand-onenote)',
              color: '#ffffff',
              borderRadius: 'var(--r-sm)',
              fontWeight: 600,
              fontSize: '13px',
              cursor: 'pointer',
              border: 'none',
            }}
          >
            Готово
          </button>
        </div>
      </div>
    </div>
  );
};
