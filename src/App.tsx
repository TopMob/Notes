import React, { useEffect } from 'react';
import { Minimize2 } from 'lucide-react';
import { useNotebookStore } from './store/useNotebookStore';
import { useUiStore } from './store/useUiStore';
import { Header } from './components/header/Header';
import { Ribbon } from './components/ribbon/Ribbon';
import { Sidebar } from './components/sidebar/Sidebar';
import { InfiniteCanvas } from './components/canvas/InfiniteCanvas';
import { FloatingPalette } from './components/canvas/FloatingPalette';
import { SearchModal } from './components/modals/SearchModal';
import { ExportModal } from './components/modals/ExportModal';
import { SettingsModal } from './components/modals/SettingsModal';
import { CloudSettingsModal } from './components/modals/CloudSettingsModal';
import { CreateSectionModal } from './components/modals/CreateSectionModal';
import { ConfirmDeleteModal } from './components/modals/ConfirmDeleteModal';
import { TrashModal } from './components/modals/TrashModal';
import './styles/app.css';
import './styles/mobile.css';
import { finishPageInteraction, useCanvasStore } from './store/useCanvasStore';
import { CLERK_PUBLISHABLE_KEY } from './config/clerk';

export const App: React.FC = () => {
  const { init, isLoading, replacingStarter, loadError } = useNotebookStore();
  const { isZenMode, toggleZenMode, theme } = useUiStore();
  const canvasPageId = useCanvasStore(state => state.currentPageId);

  useEffect(() => {
    init();
  }, [init]);

  useEffect(() => {
    const save = () => {
      finishPageInteraction();
      void useCanvasStore.getState().flushAllSaves().catch(() => {});
    };
    const hidden = () => { if (document.visibilityState === 'hidden') save(); };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (useCanvasStore.getState().saveStatus !== 'saved' || useCanvasStore.getState().getUnsavedPageIds().length) {
        save();
        event.preventDefault();
        event.returnValue = '';
      }
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', save);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', save);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Выход из Zen-режима по клавише Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isZenMode) {
        toggleZenMode();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isZenMode, toggleZenMode]);

  if (loadError) {
    return <div className="app-loading-screen"><div role="alert">
      <p>{loadError}</p>
      <button onClick={() => { void init(); }}>Повторить загрузку заметок</button>
    </div></div>;
  }

  if (isLoading) {
    return (
      <div className="app-loading-screen">
        <div className="loading-spinner">
          <div className="onenote-logo">
            <span>N</span>
          </div>
          <p>Открываем Notes…</p>
        </div>
      </div>
    );
  }

  if (replacingStarter) {
    return <div className="app-container">
      <Header />
      <div className="app-loading-screen" role="status">Открываем облачный блокнот…</div>
    </div>;
  }

  return (
    <div className={`app-container ${isZenMode ? 'zen-mode' : ''}`}>
      {/* Шапка приложения */}
      <Header />

      {/* Лента вкладок Ribbon */}
      <Ribbon />

      {/* Основная рабочая область: Сайдбар + Бесконечный холст */}
      <main className="app-main-layout">
        <Sidebar />
        <InfiniteCanvas key={canvasPageId} />
      </main>

      {/* Плавающие панели и модальные окна */}
      <FloatingPalette />
      <SearchModal />
      <ExportModal />
      <SettingsModal />
      {CLERK_PUBLISHABLE_KEY && <CloudSettingsModal />}
      <CreateSectionModal />
      <ConfirmDeleteModal />
      <TrashModal />

      {/* Кнопка выхода из Zen-режима (всегда видна в полноэкранном режиме) */}
      {isZenMode && (
        <button
          className="zen-mode-exit-btn"
          onClick={toggleZenMode}
          title="Выйти из Zen-режима (Esc)"
        >
          <Minimize2 size={16} />
          <span>Выйти из Zen-режима (Esc)</span>
        </button>
      )}
    </div>
  );
};

export default App;
