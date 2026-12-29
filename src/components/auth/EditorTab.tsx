import React, { useEffect, useState } from 'react';
import { finishPageInteraction, useCanvasStore } from '../../store/useCanvasStore';

const LOCK = 'notes-active-editor-v1';
const transferKey = LOCK + '-transfer';
const grantKey = LOCK + '-recipient';
const tabId = crypto.randomUUID();

// Never move a live editor (including its undo stack) onto a different
// database. The next editor starts from disk after the first one unloads.
export async function finishEditing() {
  finishPageInteraction();
  (document.activeElement as HTMLElement | null)?.blur?.();
  const canvas = useCanvasStore.getState();
  await canvas.flushAllSaves();
  if (canvas.getUnsavedPageIds().length || useCanvasStore.getState().saveStatus !== 'saved') {
    throw new Error('В редакторе есть незавершённые правки.');
  }
}

// A document-scoped lock survives StrictMode remounts. The browser releases it
// on navigation, close or process crash. No timeout can steal a suspended tab.
let acquisition: Promise<void> | undefined;
function acquireEditor() {
  if (acquisition) return acquisition;
  acquisition = new Promise<void>((ready, reject) => {
    const start = () => {
      let transferring = false;
      window.addEventListener('storage', async event => {
        if (event.key !== transferKey || !event.newValue || transferring) return;
        if (document.querySelector('.modal-backdrop, .cl-modalBackdrop, .rename-input, .notebook-create-input')) return;
        const recipient = event.newValue.split(':')[0];
        transferring = true;
        try {
          document.body.inert = true;
          await finishEditing();
          localStorage.setItem(grantKey, recipient + ':' + Date.now());
          window.location.reload();
        } catch {
          document.body.inert = false;
          transferring = false;
        }
      });
      window.addEventListener('pageshow', event => { if (event.persisted) window.location.reload(); });
      ready();
    };
    if (navigator.locks) {
      // Other waiters yield their place in the queue to the requested tab.
      // Only a preference expires (the recipient may close), never the lock.
      const request = () => void navigator.locks.request(LOCK, async () => {
        const [recipient, time] = (localStorage.getItem(grantKey) || '').split(':');
        const age = Date.now() - Number(time);
        if (recipient && recipient !== tabId && age >= 0 && age < 2500) {
          setTimeout(request, 2500 - age);
          return;
        }
        localStorage.removeItem(grantKey);
        start();
        await new Promise<void>(() => {});
      }).catch(reject);
      request();
    } else {
      // Do not silently enable a second writer in an insecure context.
      reject(new Error('Для безопасного редактирования нужен современный браузер с поддержкой Web Locks и HTTPS.'));
    }
  });
  return acquisition;
}

export function EditorTab({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<'loading' | 'waiting' | 'active' | 'request' | 'failed'>('loading');
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => { if (current) setState('waiting'); }, 250);
    void acquireEditor().then(() => { if (current) setState('active'); }, () => {
      if (current) setState('failed');
    }).finally(() => clearTimeout(timer));
    return () => { current = false; clearTimeout(timer); };
  }, []);
  if (state === 'active') return <>{children}</>;
  if (state === 'loading') return null;
  if (state === 'failed') return <div className="app-loading-screen" role="alert">
    Откройте Notes по HTTPS в браузере с поддержкой Web Locks.
  </div>;
  return <div className="app-loading-screen">
    <div className="workspace-message" role="status">
      <h2>Notes открыт в другой вкладке</h2>
      <p>Закройте её или перенесите редактирование сюда. Перед переходом Notes сохранит записи. История отмены начнётся заново.</p>
      {state === 'request' && <p>Ожидание сохранения. Если переход задерживается, проверьте первую вкладку и закройте открытое окно настроек или экспорта.</p>}
      <button className="btn btn-primary" onClick={() => {
        localStorage.setItem(transferKey, tabId + ':' + crypto.randomUUID());
        setState('request');
      }}>Продолжить здесь</button>
    </div>
  </div>;
}
