import { useEffect, useLayoutEffect, useState } from 'react';
import { useUser } from '@clerk/clerk-react';
import { bindWorkspace, OFFLINE_OWNER } from '../../services/sync/outboxContext';
import { useSyncStore, readSyncPreferences, syncEngine } from '../../services/sync/syncEngine';
import { finishEditing } from './EditorTab';
import App from '../../App';

export function ClerkWorkspace() {
  const { isLoaded, user } = useUser();
  const [delayed, setDelayed] = useState(!navigator.onLine);
  const [guest, setGuest] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDelayed(true), 3500);
    return () => clearTimeout(timer);
  }, []);
  const trusted = localStorage.getItem(OFFLINE_OWNER);
  const owner = isLoaded ? user?.id || null : undefined;
  useLayoutEffect(() => {
    if (owner !== undefined && owner !== trusted) localStorage.removeItem(OFFLINE_OWNER);
  }, [owner, trusted]);
  const [opened, setOpened] = useState<string | null | undefined>();
  const next = owner !== undefined ? owner : guest ? null : delayed ? trusted || undefined : undefined;
  useEffect(() => {
    if (opened === undefined && next !== undefined) setOpened(next);
  }, [opened, next]);
  // Once mounted, the editor stays in the same workspace during transient
  // auth refreshes. An actual account change saves, hides and reloads it.
  if (opened !== undefined) return <Workspace owner={opened} authenticated={owner} />;
  return <div className="app-loading-screen"><div className="workspace-message">
    <h2>{delayed ? 'Не удалось проверить вход' : 'Открываем Notes…'}</h2>
    {delayed && <>
      <p>Личные записи откроются после входа. Сейчас можно работать в гостевом блокноте этого браузера.</p>
      <button className="btn btn-primary" onClick={() => setGuest(true)}>Открыть гостевой блокнот</button>
      <button className="btn btn-secondary" onClick={() => location.reload()}>Повторить вход</button>
    </>}
  </div></div>;
}

export function Workspace({ owner, authenticated }: { owner: string | null; authenticated?: string | null }) {
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const switching = authenticated !== undefined && owner !== authenticated;
  useLayoutEffect(() => {
    if (failed) return;
    if (!switching) {
      bindWorkspace(owner);
      useSyncStore.setState(readSyncPreferences());
      setReady(true);
      return;
    }
    syncEngine.setAuthTokenProvider(null);
    useSyncStore.getState().setUser(null);
    let current = true;
    void finishEditing().then(() => {
      if (current) {
        // The guest database stays separate even when signing in online
        // from an offline editing session. Offer an explicit copy.
        if (owner === null && authenticated) sessionStorage.setItem('notes_guest_login', authenticated);
        location.replace('/');
      }
    }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [owner, authenticated, switching, failed]);
  if (switching) return <div className="app-loading-screen"><div className="workspace-message" role="status">
    {failed ? <>
      <p>Часть изменений осталась в памяти. Освободите место и повторите сохранение перед сменой профиля.</p>
      <button className="btn btn-primary" onClick={() => setFailed(false)}>Сохранить и продолжить</button>
    </> : 'Сохраняем изменения перед сменой профиля…'}
  </div></div>;
  return ready ? <App /> : null;
}
