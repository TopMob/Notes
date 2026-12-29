import React from 'react';
import ReactDOM from 'react-dom/client';
import { ClerkProvider } from '@clerk/clerk-react';
import { EditorTab } from './components/auth/EditorTab';
import { ClerkWorkspace, Workspace } from './components/auth/Workspace';
import { registerOffline } from './offline';
import { OFFLINE_OWNER } from './services/sync/outboxContext';
import { CLERK_PUBLISHABLE_KEY, CLERK_PROXY_URL } from './config/clerk';

if (new URLSearchParams(location.search).has('notes-signed-out')) {
  localStorage.removeItem(OFFLINE_OWNER);
  history.replaceState(null, '', '/');
}
void registerOffline();
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><EditorTab>
    {CLERK_PUBLISHABLE_KEY ? (
      <ClerkProvider
        publishableKey={CLERK_PUBLISHABLE_KEY}
        afterSignOutUrl="/?notes-signed-out=1"
        {...(CLERK_PROXY_URL ? { proxyUrl: CLERK_PROXY_URL } : {})}
      >
        <ClerkWorkspace />
      </ClerkProvider>
    ) : (
      <Workspace owner={null} />
    )}
  </EditorTab></React.StrictMode>
);
