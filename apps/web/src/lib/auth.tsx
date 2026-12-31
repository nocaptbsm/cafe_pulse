import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest } from './api';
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

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [authMode, setAuthMode] = useState<'local' | 'supabase'>(
    import.meta.env.VITE_AUTH_MODE === 'supabase' ? 'supabase' : 'local',
  );
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(TOKEN_STORAGE_KEY));
  const [user, setUser] = useState<AuthUser | null>(null);
  const [restaurants, setRestaurants] = useState<RestaurantMembership[]>([]);
  const [activeRestaurantId, setActiveRestaurantIdState] = useState<string | null>(() =>
    localStorage.getItem(ACTIVE_RESTAURANT_KEY),
  );
  const [loading, setLoading] = useState(true);

  const setActiveRestaurantId = useCallback((id: string) => {
    localStorage.setItem(ACTIVE_RESTAURANT_KEY, id);
    setActiveRestaurantIdState(id);
  }, []);

  const refreshProfile = useCallback(
    async (overrideToken?: string | null) => {
      const activeToken = overrideToken !== undefined ? overrideToken : token;
      if (!activeToken) {
        setUser(null);
        setRestaurants([]);
        return;
      }

      const data = await apiRequest<{
        user: AuthUser;
        restaurants: RestaurantMembership[];
      }>('/api/v1/auth/me', { token: activeToken });

      setUser(data.user);
      setRestaurants(data.restaurants);

      if (data.restaurants.length > 0) {
        const storedId = localStorage.getItem(ACTIVE_RESTAURANT_KEY);
        const matches = data.restaurants.some((r) => r.id === storedId);
        if (!matches) {
          setActiveRestaurantId(data.restaurants[0]!.id);
        }
      }
    },
    [token, setActiveRestaurantId],
  );

  useEffect(() => {
    let cancelled = false;
    let unsubscribeAuth: (() => void) | undefined;

    async function bootstrap() {
      try {
        const cfg = await apiRequest<{ authMode: 'local' | 'supabase' }>('/api/v1/auth/config').catch(
          () => ({ authMode: 'local' as const }),
        );
        if (cancelled) return;
        setAuthMode(cfg.authMode);

        let initialToken = localStorage.getItem(TOKEN_STORAGE_KEY);

        if (cfg.authMode === 'supabase') {
          const sb = getSupabaseClient();
          if (sb) {
            const { data: sub } = sb.auth.onAuthStateChange((_event, session) => {
              if (cancelled) return;
              const nextToken = session?.access_token ?? null;
              if (nextToken) {
                localStorage.setItem(TOKEN_STORAGE_KEY, nextToken);
                setToken(nextToken);
                void refreshProfile(nextToken).catch(() => {});
              } else {
                localStorage.removeItem(TOKEN_STORAGE_KEY);
                setToken(null);
                setUser(null);
                setRestaurants([]);
              }
            });
            unsubscribeAuth = () => sub.subscription.unsubscribe();

            const { data } = await sb.auth.getSession();
            initialToken = data.session?.access_token ?? null;
            if (initialToken) {
              localStorage.setItem(TOKEN_STORAGE_KEY, initialToken);
            } else {
              localStorage.removeItem(TOKEN_STORAGE_KEY);
            }
            setToken(initialToken);
          }
        }

        if (initialToken) {
          await refreshProfile(initialToken);
        }
      } catch {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        if (!cancelled) {
          setToken(null);
          setUser(null);
          setRestaurants([]);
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
        setToken(accessToken);
        await refreshProfile(accessToken);
        return;
      }

      const data = await apiRequest<{ accessToken: string }>('/api/v1/auth/login', {
        method: 'POST',
        body: { email, password },
      });
      localStorage.setItem(TOKEN_STORAGE_KEY, data.accessToken);
      setToken(data.accessToken);
      await refreshProfile(data.accessToken);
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
        setToken(accessToken);
        await refreshProfile(accessToken);
        return { requiresEmailConfirmation: false };
      }

      const data = await apiRequest<{ accessToken: string }>('/api/v1/auth/register', {
        method: 'POST',
        body: { email, password, fullName },
      });
      localStorage.setItem(TOKEN_STORAGE_KEY, data.accessToken);
      setToken(data.accessToken);
      await refreshProfile(data.accessToken);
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
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    localStorage.removeItem(ACTIVE_RESTAURANT_KEY);
    setToken(null);
    setUser(null);
    setRestaurants([]);
    setActiveRestaurantIdState(null);
  }, [authMode]);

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
        refreshProfile,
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
