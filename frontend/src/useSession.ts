import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, messageFor } from './api';
import type { Profile } from './api';

type Phase = 'checking' | 'anonymous' | 'authenticated' | 'signing_out' | 'logout_unconfirmed';
export function useSession() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [phase, setPhase] = useState<Phase>('checking');
  const [notice, setNotice] = useState('');
  const [epoch, setEpoch] = useState(0);
  const generation = useRef(0);
  const pending = useRef<AbortController | null>(null);

  const clear = useCallback(() => {
    generation.current += 1;
    pending.current?.abort();
    pending.current = null;
    setProfile(null);
    setEpoch(value => value + 1);
    return generation.current;
  }, []);

  const expire = useCallback(() => {
    clear();
    setPhase('anonymous');
    setNotice('Your session has expired or is no longer available. Sign in again.');
  }, [clear]);

  const check = useCallback(async (reason = '') => {
    const requestGeneration = clear();
    const controller = new AbortController();
    pending.current = controller;
    setPhase('checking');
    setNotice(reason);
    try {
      const next = await api.me(controller.signal);
      if (controller.signal.aborted || requestGeneration !== generation.current) return;
      setProfile(next);
      setPhase('authenticated');
    } catch (error) {
      if (controller.signal.aborted || requestGeneration !== generation.current) return;
      setPhase('anonymous');
      setNotice(error instanceof ApiError && error.status === 401 ? reason : messageFor(error));
    }
  }, [clear]);

  useEffect(() => {
    void check();
    return () => {
      generation.current += 1;
      pending.current?.abort();
    };
  }, [check]);

  useEffect(() => {
    if (!profile) return;
    const delay = Math.max(0, new Date(profile.expires_at).getTime() - Date.now());
    const timeout = window.setTimeout(expire, Math.min(delay, 2147483647));
    return () => window.clearTimeout(timeout);
  }, [profile, expire]);

  async function login(username: string, password: string) {
    const requestGeneration = clear();
    const controller = new AbortController();
    pending.current = controller;
    const next = await api.login(username, password, controller.signal);
    if (controller.signal.aborted || requestGeneration !== generation.current) return;
    setNotice('');
    setProfile(next);
    setPhase('authenticated');
  }

  async function logout() {
    const requestGeneration = clear();
    setPhase('signing_out');
    setNotice('');
    try {
      await api.logout();
      if (requestGeneration !== generation.current) return;
      setPhase('anonymous');
      setNotice('Signed out. The server session has been revoked.');
    } catch {
      if (requestGeneration !== generation.current) return;
      setPhase('logout_unconfirmed');
      setNotice('The workspace is cleared, but server revocation could not be confirmed. Retry sign out.');
    }
  }

  const onAccessError = useCallback((error: unknown) => {
    if (!(error instanceof ApiError)) return false;
    if (error.status === 401) {
      expire();
      return true;
    }
    if (error.status === 403) {
      void check('Your permissions changed. The workspace was cleared and memberships were refreshed.');
      return true;
    }
    return false;
  }, [expire, check]);

  return { profile, phase, notice, epoch, login, logout, check, onAccessError };
}
