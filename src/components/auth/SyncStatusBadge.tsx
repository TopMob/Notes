import { CLERK_PUBLISHABLE_KEY } from '../../config/clerk';
import React from 'react';
import { RefreshCw, AlertCircle, HardDrive, CheckCircle2, Clock3, CloudOff } from 'lucide-react';
import { useSyncStore } from '../../services/sync/syncEngine';
import { useUiStore } from '../../store/useUiStore';

export const SyncStatusBadge: React.FC = () => {
  const { providerType, status, userId, errorMessage, pendingCount } = useSyncStore();
  const { setCloudSettingsOpen, setExportOpen } = useUiStore();

  const isLocalOnly = !userId || providerType === 'local';
  const waiting = pendingCount ? `Ожидают отправки: ${pendingCount}` : 'Ожидание синхронизации';
  const label = status === 'offline' ? 'Нет сети' : waiting;

  return (
    <button
      className={`sync-badge-btn ${status} ${isLocalOnly ? 'mode-local' : 'mode-cloud'}`}
      onClick={() => CLERK_PUBLISHABLE_KEY ? setCloudSettingsOpen(true) : setExportOpen(true)}
      title={CLERK_PUBLISHABLE_KEY ? errorMessage || (!isLocalOnly && pendingCount ? waiting : 'Настройки хранилища и синхронизации') : 'Локальное хранилище и резервные копии'}
    >
      {isLocalOnly ? (
        <>
          <HardDrive size={14} className="badge-icon local" />
          <span className="badge-text">Локально</span>
        </>
      ) : status === 'syncing' ? (
        <>
          <RefreshCw size={14} className="badge-icon spinning" />
          <span className="badge-text">Синхронизация…</span>
        </>
      ) : status === 'error' ? (
        <>
          <AlertCircle size={14} className="badge-icon error" />
          <span className="badge-text">Ошибка</span>
        </>
      ) : status !== 'synced' || pendingCount > 0 ? (
        <>
          {status === 'offline' ? <CloudOff size={14} className="badge-icon" /> : <Clock3 size={14} className="badge-icon" />}
          <span className="badge-text">{label}</span>
        </>
      ) : (
        <>
          <CheckCircle2 size={14} className="badge-icon synced" />
          <span className="badge-text">
            {providerType === 'turso' ? 'Turso' : 'Supabase'}
          </span>
        </>
      )}
    </button>
  );
};
