import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ApiClientError, apiRequest } from './api';
import { clearQueryCache, setQueryCacheScope } from './cache';
import { getSupabaseClient } from './supabase';

export interface RestaurantMembership {
  id: string;
  role: 'owner' | 'manager' | 'staff';
  name: string;
  slug: string;
  cafeType: string;
  currencyCode: string;
  defaultCountryCode: string;
  timezone: string;
  analyticsScope: string;
}

export interface AuthUser {
  id: string;
  email: string;
  fullName: string | null;
  isPlatformAdmin: boolean;
}

interface ProfileSnapshot {
  tokenFingerprint: string;
  user: AuthUser;
  restaurants: RestaurantMembership[];
}

interface AuthContextValue {
  authMode: 'local' | 'supabase';
  loading: boolean;
  token: string | null;
  user: AuthUser | null;
  restaurants: RestaurantMembership[];
  activeRestaurant: RestaurantMembership | null;
  setActiveRestaurantId: (id: string) => void;
  refreshProfile: (overrideToken?: string | null) => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  register: (
    email: string,
    password: string,
    fullName: string,
  ) => Promise<{ requiresEmailConfirmation: boolean }>;
  logout: () => Promise<void>;
}

const TOKEN_STORAGE_KEY = 'cafepulse_access_token';
const ACTIVE_RESTAURANT_KEY = 'cafepulse_active_restaurant_id';
const PROFILE_SNAPSHOT_KEY = 'cafepulse_profile_snapshot_v1';

const AuthContext = createContext<AuthContextValue | null>(null);

function tokenFingerprint(tok: string): string {
  return `${tok.length}:${tok.slice(-24)}`;
}

function readSnapshot(tok: string | null): ProfileSnapshot | null {
  if (!tok) return null;
  try {
    const raw = localStorage.getItem(PROFILE_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ProfileSnapshot;
    if (parsed.tokenFingerprint !== tokenFingerprint(tok) || !parsed.user?.id) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeSnapshot(tok: string, user: AuthUser, restaurants: RestaurantMembership[]): void {
  try {
    const payload: ProfileSnapshot = {
      tokenFingerprint: tokenFingerprint(tok),
      user,
      restaurants,
    };
    localStorage.setItem(PROFILE_SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

function hasPendingAuthUrlCallback(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.hash.includes('access_token=') ||
    window.location.search.includes('code=')
  );
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const envAuthMode =
    import.meta.env.VITE_AUTH_MODE === 'supabase'
      ? 'supabase'
      : import.meta.env.VITE_AUTH_MODE === 'local'
        ? 'local'
        : null;

  const [authMode, setAuthMode] = useState<'local' | 'supabase'>(
    envAuthMode ?? 'local',
  );

  const initialToken =
    typeof window !== 'undefined' ? localStorage.getItem(TOKEN_STORAGE_KEY) : null;
  const initialSnapshot = readSnapshot(initialToken);
  if (initialToken) {
    setQueryCacheScope(initialToken);
  }

  const [token, setToken] = useState<string | null>(initialToken);
  const [user, setUser] = useState<AuthUser | null>(initialSnapshot?.user ?? null);
  const [restaurants, setRestaurants] = useState<RestaurantMembership[]>(
    initialSnapshot?.restaurants ?? [],
  );
  const [activeRestaurantId, setActiveRestaurantIdState] = useState<string | null>(() =>
    localStorage.getItem(ACTIVE_RESTAURANT_KEY),
  );
  // Only block rendering if we have an un-snapshotted token or an incoming Supabase redirect callback.
  const [loading, setLoading] = useState<boolean>(
    () => (Boolean(initialToken) && !initialSnapshot) || hasPendingAuthUrlCallback(),
  );

  const inFlightProfileRef = useRef<{ token: string; promise: Promise<void> } | null>(null);
  const lastProfileFetchRef = useRef<{ token: string; at: number } | null>(null);

  const setActiveRestaurantId = useCallback((id: string) => {
    localStorage.setItem(ACTIVE_RESTAURANT_KEY, id);
    setActiveRestaurantIdState(id);
  }, []);

  const clearSessionState = useCallback(() => {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    localStorage.removeItem(PROFILE_SNAPSHOT_KEY);
    clearQueryCache();
    setToken(null);
    setUser(null);
    setRestaurants([]);
  }, []);

  const refreshProfile = useCallback(
    async (overrideToken?: string | null, opts: { force?: boolean } = {}) => {
      const activeToken = overrideToken !== undefined ? overrideToken : token;
      if (!activeToken) {
        clearSessionState();
        return;
      }

      setQueryCacheScope(activeToken);

      if (!opts.force && inFlightProfileRef.current?.token === activeToken) {
        return inFlightProfileRef.current.promise;
      }

      if (
        !opts.force &&
        lastProfileFetchRef.current?.token === activeToken &&
        Date.now() - lastProfileFetchRef.current.at < 2_500
      ) {
        return;
      }

      const promise = (async () => {
        try {
          const data = await apiRequest<{
            user: AuthUser;
            restaurants: RestaurantMembership[];
          }>('/api/v1/auth/me', { token: activeToken });

          lastProfileFetchRef.current = { token: activeToken, at: Date.now() };
          writeSnapshot(activeToken, data.user, data.restaurants);
          setUser(data.user);
          setRestaurants(data.restaurants);

          if (data.restaurants.length > 0) {
            const storedId = localStorage.getItem(ACTIVE_RESTAURANT_KEY);
            const matches = data.restaurants.some((r) => r.id === storedId);
            if (!matches) {
              setActiveRestaurantId(data.restaurants[0]!.id);
            }
          }
        } catch (err) {
          if (err instanceof ApiClientError && err.status === 401) {
            clearSessionState();
          }
          throw err;
        } finally {
          if (inFlightProfileRef.current?.token === activeToken) {
            inFlightProfileRef.current = null;
          }
        }
      })();

      inFlightProfileRef.current = { token: activeToken, promise };
      return promise;
    },
    [token, setActiveRestaurantId, clearSessionState],
  );

  useEffect(() => {
    let cancelled = false;
    let unsubscribeAuth: (() => void) | undefined;

    async function bootstrap() {
      try {
        const resolvedMode =
          envAuthMode ??
          (await apiRequest<{ authMode: 'local' | 'supabase' }>('/api/v1/auth/config').then(
            (r) => r.authMode,
            () => 'local' as const,
          ));

        if (cancelled) return;
        setAuthMode(resolvedMode);

        let activeToken = localStorage.getItem(TOKEN_STORAGE_KEY);

        if (resolvedMode === 'supabase') {
          const sb = getSupabaseClient();
          if (sb) {
            const { data: sub } = sb.auth.onAuthStateChange((event, session) => {
              if (cancelled) return;
              const nextToken = session?.access_token ?? null;
              if (nextToken) {
                localStorage.setItem(TOKEN_STORAGE_KEY, nextToken);
                setQueryCacheScope(nextToken);
                setToken(nextToken);
                // Avoid duplicating INITIAL_SESSION fetch alongside bootstrap check below
                if (event !== 'INITIAL_SESSION') {
                  void refreshProfile(nextToken).catch(() => {});
                }
              } else {
                clearSessionState();
              }
            });
            unsubscribeAuth = () => sub.subscription.unsubscribe();

            const { data } = await sb.auth.getSession();
            activeToken = data.session?.access_token ?? null;
            if (activeToken) {
              localStorage.setItem(TOKEN_STORAGE_KEY, activeToken);
              setQueryCacheScope(activeToken);
              setToken(activeToken);
            } else {
              clearSessionState();
            }
          }
        }

        if (activeToken) {
          await refreshProfile(activeToken);
        }
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 401) {
          clearSessionState();
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void bootstrap();
    return () => {
      cancelled = true;
      unsubscribeAuth?.();
    };
    // Run bootstrap once on mount; session updates flow through onAuthStateChange or login/register.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      if (authMode === 'supabase') {
        const sb = getSupabaseClient();
        if (!sb) {
          throw new Error('Supabase client is not configured');
        }
        const { data, error } = await sb.auth.signInWithPassword({ email, password });
        if (error || !data.session) {
          throw new Error(error?.message ?? 'Supabase login failed');
        }
        const accessToken = data.session.access_token;
        localStorage.setItem(TOKEN_STORAGE_KEY, accessToken);
        setQueryCacheScope(accessToken);
        setToken(accessToken);
        await refreshProfile(accessToken, { force: true });
        return;
      }

      const data = await apiRequest<{ accessToken: string }>('/api/v1/auth/login', {
        method: 'POST',
        body: { email, password },
      });
      localStorage.setItem(TOKEN_STORAGE_KEY, data.accessToken);
      setQueryCacheScope(data.accessToken);
      setToken(data.accessToken);
      await refreshProfile(data.accessToken, { force: true });
    },
    [authMode, refreshProfile],
  );

  const register = useCallback(
    async (
      email: string,
      password: string,
      fullName: string,
    ): Promise<{ requiresEmailConfirmation: boolean }> => {
      if (authMode === 'supabase') {
        const sb = getSupabaseClient();
        if (!sb) {
          throw new Error('Supabase client is not configured');
        }
        const { data, error } = await sb.auth.signUp({
          email,
          password,
          options: {
            data: { full_name: fullName },
            emailRedirectTo: window.location.origin,
          },
        });
        if (error) {
          throw new Error(error.message);
        }
        if (!data.session) {
          return { requiresEmailConfirmation: true };
        }
        const accessToken = data.session.access_token;
        localStorage.setItem(TOKEN_STORAGE_KEY, accessToken);
        setQueryCacheScope(accessToken);
        setToken(accessToken);
        await refreshProfile(accessToken, { force: true });
        return { requiresEmailConfirmation: false };
      }

      const data = await apiRequest<{ accessToken: string }>('/api/v1/auth/register', {
        method: 'POST',
        body: { email, password, fullName },
      });
      localStorage.setItem(TOKEN_STORAGE_KEY, data.accessToken);
      setQueryCacheScope(data.accessToken);
      setToken(data.accessToken);
      await refreshProfile(data.accessToken, { force: true });
      return { requiresEmailConfirmation: false };
    },
    [authMode, refreshProfile],
  );

  const logout = useCallback(async () => {
    if (authMode === 'supabase') {
      const sb = getSupabaseClient();
      if (sb) {
        await sb.auth.signOut();
      }
    }
    localStorage.removeItem(ACTIVE_RESTAURANT_KEY);
    setActiveRestaurantIdState(null);
    clearSessionState();
  }, [authMode, clearSessionState]);

  const activeRestaurant =
    restaurants.find((r) => r.id === activeRestaurantId) ?? restaurants[0] ?? null;

  return (
    <AuthContext.Provider
      value={{
        authMode,
        loading,
        token,
        user,
        restaurants,
        activeRestaurant,
        setActiveRestaurantId,
        refreshProfile: (overrideToken) => refreshProfile(overrideToken, { force: true }),
        login,
        register,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
