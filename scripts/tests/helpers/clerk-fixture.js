import { useMemo, useSyncExternalStore } from 'react';

const subscribe = callback => {
  addEventListener('profile-changed', callback);
  return () => removeEventListener('profile-changed', callback);
};
const current = () => sessionStorage.getItem('fixture-profile');
const getToken = async () => null;
export const ClerkProvider = ({ children }) => children;
export const SignInButton = ClerkProvider;
export const UserButton = () => null;
export const useAuth = () => ({ getToken });
export function useUser() {
  const id = useSyncExternalStore(subscribe, current);
  return useMemo(() => ({
    isLoaded: id !== 'offline',
    isSignedIn: !!id && id !== 'offline',
    user: id && id !== 'offline' ? { id, fullName: id } : null,
  }), [id]);
}
