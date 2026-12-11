import { useQueryClient } from '@tanstack/react-query';
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import i18n from '../i18n';
import { post, refreshSession, setAccessToken, setOnUnauthorized } from './api';
import { connectRealtime, disconnectRealtime } from './realtime';
import type { User } from './types';

interface AuthState {
  user: User | null;
  loading: boolean;
  signIn: (r: { accessToken: string; user: User }) => void;
  signOut: () => Promise<void>;
  setUser: (u: User) => void;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUserState] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const qc = useQueryClient();

  const setUser = useCallback((u: User) => {
    setUserState(u);
    if (i18n.language !== u.locale) i18n.changeLanguage(u.locale);
  }, []);

  const clear = useCallback(() => {
    disconnectRealtime();
    setAccessToken(null);
    setUserState(null);
    qc.clear();
  }, [qc]);

  useEffect(() => {
    if (user) connectRealtime();
  }, [user]);

  useEffect(() => {
    setOnUnauthorized(clear);
    refreshSession().then((r) => { if (r) setUser(r.user); }).finally(() => setLoading(false));
  }, [clear, setUser]);

  const value = useMemo<AuthState>(() => ({
    user,
    loading,
    setUser,
    signIn: (r) => { setAccessToken(r.accessToken); setUser(r.user); },
    signOut: async () => { await post('/auth/logout').catch(() => undefined); clear(); },
  }), [user, loading, setUser, clear]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
}
