import { useShallow } from 'zustand/react/shallow';
import { AlertCircle, CheckCircle2, RefreshCw, Save } from 'lucide-react';
import { useCanvasStore } from '../../store/useCanvasStore';

export function LocalSaveStatus() {
  const { saveStatus, saveError, flushAllSaves } = useCanvasStore(useShallow(state => ({
    saveStatus: state.saveStatus,
    saveError: state.saveError,
    flushAllSaves: state.flushAllSaves,
  })));
  const label = saveStatus === 'error' ? 'Повторить сохранение' : saveStatus === 'saving' ? 'Сохранение…' : saveStatus === 'unsaved' ? 'Есть правки' : 'Сохранено на устройстве';
  const Icon = saveStatus === 'error' ? AlertCircle : saveStatus === 'saving' ? RefreshCw : saveStatus === 'unsaved' ? Save : CheckCircle2;
  return (
    <button className={`sync-badge-btn local-save ${saveStatus === 'error' ? 'error' : ''}`} title={saveError || label}
      onClick={() => { void flushAllSaves().catch(() => {}); }} aria-label={label}>
      <Icon size={14} className={saveStatus === 'saving' ? 'spinning' : undefined} />
      <span role="status" aria-live="polite">{label}</span>
      <span className="mobile-save" aria-hidden="true">{saveStatus === 'saved' ? 'Сохранено' :
        saveStatus === 'error' ? 'Повторить' : saveStatus === 'saving' ? 'Запись…' : 'Правки'}</span>
    </button>
  );
}
