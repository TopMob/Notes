import React from 'react';
import {
  Maximize2,
  Minimize2,
  Trash2,
  Settings,
  Menu,
} from 'lucide-react';
import { useUiStore } from '../../store/useUiStore';
import { useNotebookStore } from '../../store/useNotebookStore';
import { SyncStatusBadge } from '../auth/SyncStatusBadge';
import { AuthControls } from '../auth/AuthControls';
import { LocalSaveStatus } from '../common/LocalSaveStatus';

export const Header: React.FC = () => {
  const {
    isZenMode,
    toggleZenMode,
    setTrashOpen,
    setSettingsOpen,
    isSidebarOpen,
    toggleSidebar,
  } = useUiStore();
  const pageTitle = useNotebookStore(state => state.activePage?.title);

  return (
    <header className="app-header">
      {/* Левая группа: бренд OneNote */}
      <div className="header-left">
        <button className="mobile-nav-button" aria-label="Разделы и страницы" aria-expanded={isSidebarOpen}
          aria-controls={isSidebarOpen ? 'notebook-sidebar' : undefined} onClick={toggleSidebar}>
          <Menu size={19} />
          <span>{pageTitle || 'Блокноты'}</span>
        </button>
        <div className="brand-group">
          <div className="onenote-logo" title="OneNote">
            <span>N</span>
          </div>
        </div>
      </div>

      {/* Центральная группа (свободное пространство для чистого вида) */}
      <div className="header-center" />

      {/* Правая группа: Статус синхронизации, Корзина, Zen-режим, Настройки, Авторизация */}
      <div className="header-right">
        <LocalSaveStatus />
        {/* Индикатор синхронизации с облаком / локально */}
        <SyncStatusBadge />

        {/* Корзина (удалённые разделы и страницы) */}
        <button
          className="header-icon-btn trash-header-btn"
          onClick={() => setTrashOpen(true)}
          title="Корзина (удалённые разделы и страницы)"
        >
          <Trash2 size={16} />
        </button>

        {/* Zen-режим */}
        <button
          className="header-icon-btn zen-btn"
          onClick={toggleZenMode}
          title={isZenMode ? 'Выйти из Zen-режима' : 'Zen-режим (во весь экран)'}
        >
          {isZenMode ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>

        {/* Настройки */}
        <button
          className="header-icon-btn"
          onClick={() => setSettingsOpen(true)}
          title="Параметры и настройки"
        >
          <Settings size={16} />
        </button>

        {/* Авторизация Clerk (Вход / Профиль) */}
        <AuthControls />
      </div>
    </header>
  );
};

