import { useCallback, useEffect, useRef, useState } from 'react';

interface CacheEntry<T> {
  data: T;
  updatedAt: number;
}

const queryDataCache = new Map<string, CacheEntry<unknown>>();
const inFlightRequests = new Map<string, Promise<unknown>>();
let currentScopeKey = '';

export function setQueryCacheScope(token: string | null): void {
  const nextScope = token ? token.slice(-24) : '';
  if (nextScope !== currentScopeKey) {
    queryDataCache.clear();
    inFlightRequests.clear();
    currentScopeKey = nextScope;
  }
}

export function clearQueryCache(): void {
  queryDataCache.clear();
  inFlightRequests.clear();
  currentScopeKey = '';
}

export function getCachedQueryData<T>(key: string): CacheEntry<T> | undefined {
  return queryDataCache.get(key) as CacheEntry<T> | undefined;
}

export function setCachedQueryData<T>(key: string, data: T): void {
  queryDataCache.set(key, { data, updatedAt: Date.now() });
}

export function invalidateCachePrefix(prefix: string): void {
  for (const key of queryDataCache.keys()) {
    if (key.startsWith(prefix)) {
      queryDataCache.delete(key);
    }
  }
}

export function invalidateRestaurantCache(restaurantId: string): void {
  invalidateCachePrefix(`r:${restaurantId}:`);
}

export async function fetchWithCache<T>(
  key: string,
  fetcher: () => Promise<T>,
  options: { staleTimeMs?: number; force?: boolean } = {},
): Promise<T> {
  const staleTimeMs = options.staleTimeMs ?? 30_000;
  const cached = queryDataCache.get(key) as CacheEntry<T> | undefined;
  if (!options.force && cached && Date.now() - cached.updatedAt < staleTimeMs) {
    return cached.data;
  }

  const existingInFlight = inFlightRequests.get(key) as Promise<T> | undefined;
  if (existingInFlight) {
    return existingInFlight;
  }

  const promise = fetcher()
    .then((data) => {
      queryDataCache.set(key, { data, updatedAt: Date.now() });
      return data;
    })
    .finally(() => {
      inFlightRequests.delete(key);
    });

  inFlightRequests.set(key, promise);
  return promise;
}

export function useCachedQuery<T>(
  key: string | null,
  fetcher: () => Promise<T>,
  options: { enabled?: boolean; staleTimeMs?: number } = {},
) {
  const enabled = options.enabled ?? true;
  const staleTimeMs = options.staleTimeMs ?? 30_000;

  const [data, setData] = useState<T | null>(() => {
    if (!enabled || !key) return null;
    return getCachedQueryData<T>(key)?.data ?? null;
  });
  const [loading, setLoading] = useState<boolean>(() => {
    if (!enabled || !key) return false;
    return !getCachedQueryData<T>(key);
  });
  const [error, setError] = useState<string | null>(null);

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const activeKey = enabled && key ? key : null;

  useEffect(() => {
    if (!activeKey) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    const cached = getCachedQueryData<T>(activeKey);
    if (cached) {
      setData(cached.data);
      setLoading(false);
      setError(null);
      if (Date.now() - cached.updatedAt < staleTimeMs) {
        return;
      }
    } else {
      setLoading(true);
      setError(null);
    }

    fetchWithCache(activeKey, () => fetcherRef.current(), {
      staleTimeMs,
      force: Boolean(cached),
    })
      .then((fresh) => {
        if (!cancelled) {
          setData(fresh);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled && !cached) {
          setError(err instanceof Error ? err.message : 'Failed to load data');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeKey, staleTimeMs]);

  const reload = useCallback(async () => {
    if (!activeKey) return;
    setError(null);
    try {
      const fresh = await fetchWithCache(activeKey, () => fetcherRef.current(), { force: true });
      setData(fresh);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh data');
    } finally {
      setLoading(false);
    }
  }, [activeKey]);

  return { data, setData, loading, error, reload };
}
