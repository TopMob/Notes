import React, { useEffect, useState } from 'react';
import { Trash2, RotateCcw, X, Folder, FileText } from 'lucide-react';
import { useUiStore } from '../../store/useUiStore';
import { useNotebookStore } from '../../store/useNotebookStore';
import type { TrashItems } from '../../db/storage';
import './navigation.css';

export const TrashModal: React.FC = () => {
  const isOpen = useUiStore(state => state.isTrashOpen);
  return isOpen ? <TrashDialog /> : null;
};

function TrashDialog() {
  const close = useUiStore(state => state.setTrashOpen);
  const { getTrashItems, restoreSection, restorePage, purgeTrash } = useNotebookStore.getState();
  const [items, setItems] = useState<TrashItems>({ sections: [], pages: [] });
  const { sections: trashSections, pages: trashPages } = items;
  const [activeTab, setActiveTab] = useState<'all' | 'sections' | 'pages'>('all');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    void getTrashItems()
      .then(rows => { if (current) setItems(rows); })
      .catch(() => { if (current) setError('Не удалось открыть корзину. Закройте её и попробуйте ещё раз.'); })
      .finally(() => { if (current) setIsLoading(false); });
    return () => { current = false; };
  }, [getTrashItems]);

  const perform = async (action: () => Promise<void>) => {
    if (isLoading) return;
    setIsLoading(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось изменить корзину.');
    }
    try {
      setItems(await getTrashItems());
    } catch {
      setError('Не удалось обновить корзину. Закройте её и попробуйте ещё раз.');
      setItems({ sections: [], pages: [] });
    } finally { setIsLoading(false); }
  };

  const askDelete = (selection: TrashItems, question: string) => {
    if (!isLoading && window.confirm(question + '\nВосстановить из корзины будет невозможно.')) {
      void perform(() => purgeTrash(selection));
    }
  };

  const handleEmptyAll = () => askDelete(items,
    `Очистить всю корзину? Будут удалены разделы (${trashSections.length}) и страницы (${trashPages.length}).`);
  const totalCount = trashSections.length + trashPages.length;
  const dismiss = () => { if (!isLoading) close(false); };

  const formatDate = (timestamp?: number | null) => {
    if (!timestamp) return '';
    return new Date(timestamp).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <div className="modal-backdrop" onClick={dismiss}>
      <div className="modal-content trash-modal" role="dialog" aria-modal="true" aria-label="Корзина"
        onKeyDown={e => { if (e.key === 'Escape') dismiss(); }}
        onClick={(e) => e.stopPropagation()}>
        {/* Шапка модального окна */}
        <div className="modal-header">
          <div className="trash-modal-title-group">
            <Trash2 size={18} className="trash-title-icon" />
            <h3>Корзина</h3>
            {totalCount > 0 && <span className="trash-badge-count">{totalCount}</span>}
          </div>
          <button
            className="modal-close-btn"
            autoFocus
            onClick={dismiss}
            title="Закрыть"
          >
            <X size={16} />
          </button>
        </div>

        {/* Вкладки и кнопка очистки */}
        <div className="trash-toolbar">
          <div className="trash-tabs">
            <button
              className={`trash-tab-btn ${activeTab === 'all' ? 'active' : ''}`}
              onClick={() => setActiveTab('all')}
            >
              Все ({totalCount})
            </button>
            <button
              className={`trash-tab-btn ${activeTab === 'sections' ? 'active' : ''}`}
              onClick={() => setActiveTab('sections')}
            >
              Разделы ({trashSections.length})
            </button>
            <button
              className={`trash-tab-btn ${activeTab === 'pages' ? 'active' : ''}`}
              onClick={() => setActiveTab('pages')}
            >
              Страницы ({trashPages.length})
            </button>
          </div>

          {totalCount > 0 && (
            <button className="btn-empty-trash" disabled={isLoading} onClick={handleEmptyAll}>
              <Trash2 size={13} />
              <span>Очистить корзину</span>
            </button>
          )}
        </div>

        {/* Тело корзины */}
        <div className="modal-body trash-body" aria-busy={isLoading}>
          {error && <p role="alert">{error}</p>}
          {isLoading ? (
            <div className="trash-loading">Загрузка удаленных элементов...</div>
          ) : error && !totalCount ? null : totalCount === 0 ? (
            <div className="trash-empty-state">
              <div className="trash-empty-icon-wrapper">
                <Trash2 size={36} />
              </div>
              <p className="trash-empty-title">Корзина пуста</p>
              <p className="trash-empty-subtitle">
                Удаленные разделы и страницы будут сохраняться здесь. Вы сможете восстановить их в любой момент.
              </p>
            </div>
          ) : (
            <div className="trash-items-list">
              {((activeTab === 'pages' && !trashPages.length) || (activeTab === 'sections' && !trashSections.length)) &&
                <p className="trash-empty-subtitle">В этой категории нет удалённых записей.</p>}
              {/* Разделы */}
              {(activeTab === 'all' || activeTab === 'sections') &&
                trashSections.map((sec) => (
                  <div key={sec.id} className="trash-item">
                    <div className="trash-item-info">
                      <div className="trash-item-icon-tag">
                        <Folder size={16} style={{ color: sec.color }} />
                        <span className="trash-type-badge">Раздел</span>
                      </div>
                      <div className="trash-item-details">
                        <span className="trash-item-title">{sec.title}</span>
                        {sec.deletedAt && (
                          <span className="trash-item-date">
                            {formatDate(sec.deletedAt)} · Страниц в корзине {trashPages.filter(pg => pg.sectionId === sec.id).length}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="trash-item-actions">
                      <button
                        className="trash-action-btn restore"
                        onClick={() => perform(() => restoreSection(sec.id))}
                        title="Восстановить раздел"
                      >
                        <RotateCcw size={14} />
                        <span>Восстановить</span>
                      </button>
                      <button
                        className="trash-action-btn permanent-delete"
                        onClick={() => {
                          const pages = trashPages.filter(pg => pg.sectionId === sec.id);
                          askDelete({ sections: [sec], pages }, `Удалить раздел «${sec.title}» и все его страницы (${pages.length}) навсегда?`);
                        }}
                        title="Удалить навсегда"
                      >
                        <Trash2 size={14} />
                        <span>Удалить</span>
                      </button>
                    </div>
                  </div>
                ))}

              {/* Страницы */}
              {(activeTab === 'all' || activeTab === 'pages') &&
                trashPages.map((pg) => (
                  <div key={pg.id} className="trash-item">
                    <div className="trash-item-info">
                      <div className="trash-item-icon-tag">
                        <FileText size={16} className="page-icon" />
                        <span className="trash-type-badge page-badge">Страница</span>
                      </div>
                      <div className="trash-item-details">
                        <span className="trash-item-title">{pg.title}</span>
                        {pg.deletedAt && (
                          <span className="trash-item-date">
                            {formatDate(pg.deletedAt)}
                            {trashSections.some(s => s.id === pg.sectionId) && ' · Раздел тоже восстановится'}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="trash-item-actions">
                      <button
                        className="trash-action-btn restore"
                        onClick={() => perform(() => restorePage(pg.id))}
                        title="Восстановить страницу"
                      >
                        <RotateCcw size={14} />
                        <span>Восстановить</span>
                      </button>
                      <button
                        className="trash-action-btn permanent-delete"
                        onClick={() => askDelete({ sections: [], pages: [pg] }, `Удалить страницу «${pg.title}» навсегда?`)}
                        title="Удалить навсегда"
                      >
                        <Trash2 size={14} />
                        <span>Удалить</span>
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
