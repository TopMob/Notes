import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X, ArrowRight } from 'lucide-react';
import { useUiStore } from '../../store/useUiStore';
import { useNotebookStore } from '../../store/useNotebookStore';
import { useCanvasStore } from '../../store/useCanvasStore';
import { loadSearchIndex, SEARCH_PAGE_SIZE, searchNotes, type SearchIndex } from '../../db/searchIndex';
import './navigation.css';

export const SearchModal: React.FC = () => {
  const isSearchOpen = useUiStore(s => s.isSearchOpen);
  const setSearchOpen = useUiStore(s => s.setSearchOpen);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyK' || e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        if (!e.repeat) setSearchOpen(!isSearchOpen);
      } else if (e.key === 'Escape' && isSearchOpen) {
        setSearchOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSearchOpen, setSearchOpen]);

  return isSearchOpen ? <SearchDialog close={() => setSearchOpen(false)} /> : null;
};

function SearchDialog({ close }: { close: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState<SearchIndex | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(0);
  const [offset, setOffset] = useState(0);
  // A background pull replaces the page list, even if it updated a different notebook.
  const pages = useNotebookStore(s => s.pages);

  useEffect(() => {
    const controller = new AbortController();
    setIndex(null);
    setError('');
    setSelected(0);
    setOffset(0);
    void useCanvasStore.getState().flushAllSaves()
      .then(() => loadSearchIndex(controller.signal))
      .then(snapshot => { if (!controller.signal.aborted) setIndex(snapshot); })
      .catch(() => {
        if (!controller.signal.aborted) setError('Не удалось открыть поиск. Проверьте сохранение заметок и попробуйте ещё раз.');
      });
    return () => controller.abort();
  }, [pages]);

  const { results, total } = useMemo(() => searchNotes(index, query, offset), [index, query, offset]);

  const goTo = async (position: number) => {
    const result = results[position];
    if (!result) return;
    if (!await useNotebookStore.getState().navigateToPage(result.location.pageId)) {
      setError('Не удалось открыть страницу. Проверьте сохранение заметок и корзину.');
      return;
    }
    const canvas = useCanvasStore.getState();
    if (result.blockId && canvas.currentPageId === result.location.pageId) {
      const current = canvas.textBlocks.find(block => block.id === result.blockId);
      if (current) canvas.setCamera({ x: current.x + 100, y: current.y + 50, zoom: 1 });
    }
    close();
  };

  const showPage = (start: number) => {
    setSelected(0);
    setOffset(start);
    if (list.current) list.current.scrollTop = 0;
    input.current?.focus();
  };

  const changeQuery = (text: string) => {
    setQuery(text);
    if (index) setError('');
    showPage(0);
  };

  const handleKeys = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || !results.length) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      void goTo(selected);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.max(0, Math.min(results.length - 1, selected + (e.key === 'ArrowDown' ? 1 : -1)));
      setSelected(next);
      list.current?.querySelector(`#note-hit-${next}`)?.scrollIntoView({ block: 'nearest' });
    }
  };

  return (
    <div className="modal-backdrop" onClick={close}>
      <div className="modal-content search-modal" role="dialog" aria-modal="true" aria-label="Поиск заметок" onClick={e => e.stopPropagation()}>
        <div className="search-input-row">
          <Search size={18} className="search-modal-icon" />
          <input ref={input} type="text" className="search-modal-input" autoFocus
            placeholder="Поиск по названию и тексту"
            aria-label="Поиск по названию и тексту" role="combobox" aria-controls="note-matches"
            aria-expanded={!!results.length} aria-activedescendant={results.length ? `note-hit-${selected}` : undefined}
            value={query} onChange={e => changeQuery(e.target.value)} onKeyDown={handleKeys}
          />
          {query && (
            <button className="search-clear-btn" aria-label="Очистить запрос" onClick={() => changeQuery('')}>
              <X size={16} />
            </button>
          )}
          <button className="modal-close-btn" aria-label="Закрыть поиск" onClick={close}>
            <kbd>ESC</kbd>
          </button>
        </div>

        {error ? <div className="search-empty" role="alert">{error}</div>
          : !query.trim() ? <div className="search-empty">Ctrl+K — поиск по блокнотам, разделам, страницам и тексту.</div>
          : !index ? <div className="search-loading" role="status">Поиск…</div>
          : !total && <div className="search-empty" role="status">Ничего не найдено по запросу «{query.trim()}»</div>}

        <div ref={list} id="note-matches" role="listbox" aria-label="Найденные заметки" className="search-results-list" hidden={!results.length}>
          {results.map(({ location, blockId, text }, i) => (
            <button key={blockId ? 'block-' + blockId : 'page-' + location.pageId}
              type="button" className="search-result-item" role="option" tabIndex={-1}
              id={`note-hit-${i}`} aria-selected={selected === i} onClick={() => goTo(i)}>
              <span className="result-header">
                <span>{location.notebookTitle}</span> / <span className="result-section">{location.sectionTitle}</span>
                {blockId && <> / <span className="result-page">{location.pageTitle}</span></>}
              </span>
              <span className={blockId ? 'result-body' : 'result-body result-page'}>{text}</span>
              <ArrowRight className="result-arrow" size={14} />
            </button>
          ))}
        </div>
        {total > 0 && <div className="search-footer">
          {total > SEARCH_PAGE_SIZE && <button disabled={!offset} onClick={() => showPage(offset - SEARCH_PAGE_SIZE)}>Назад</button>}
          <span role="status">{offset + 1}–{offset + results.length} из {total}</span>
          {total > SEARCH_PAGE_SIZE ?
            <button disabled={offset + results.length >= total} onClick={() => showPage(offset + SEARCH_PAGE_SIZE)}>Далее</button>
            : <span>↑ ↓ · Enter</span>}
        </div>}
      </div>
    </div>
  );
}
