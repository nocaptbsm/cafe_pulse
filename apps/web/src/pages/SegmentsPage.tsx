import { Layers } from 'lucide-react';
import { Link } from 'react-router-dom';
import { PageSkeleton } from '../components/PageSkeleton';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useCachedQuery } from '../lib/cache';
import type { DashboardPayload } from './OverviewPage';

export function SegmentsPage() {
  const { activeRestaurant, token } = useAuth();
  const restaurantId = activeRestaurant?.id;

  const { data, loading } = useCachedQuery<DashboardPayload>(
    restaurantId ? `r:${restaurantId}:dashboard` : null,
    () => apiRequest<DashboardPayload>(`/api/v1/restaurants/${restaurantId}/dashboard`, { token }),
    { enabled: Boolean(restaurantId && token), staleTimeMs: 30_000 },
  );
  const segments = data?.segments ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-bold text-[#241913]">Customer Segments</h1>
        <p className="text-sm text-[#6D5B4C] mt-1">
          Explainable, rule-based RFM groups seeded for your cafe type. Counts populate once
          detailed transaction history is imported in Phase 2/3.
        </p>
      </div>

      {loading && segments.length === 0 ? (
        <PageSkeleton cards={0} rows={5} />
      ) : (
        <div className="grid md:grid-cols-2 gap-4">
          {segments.map((segment) => (
            <div
              key={segment.id}
              className="rounded-2xl border border-[#E8DFD3] bg-white p-6 flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Layers className="h-4 w-4 text-[#B45309]" />
                    <h2 className="font-display text-lg font-bold">{segment.name}</h2>
                  </div>
                  <Link
                    to={`/customers?segmentKey=${encodeURIComponent(segment.key)}`}
                    className="rounded-full bg-[#F6EFE6] px-3 py-1 text-xs font-semibold font-mono-code text-[#5C4B3E] hover:bg-[#EFE6D8]"
                  >
                    {segment.customerCount} customers
                  </Link>
                </div>
                <p className="text-sm text-[#5C4B3E] mt-2">{segment.description}</p>
              </div>
              {segment.suggestedStrategy && (
                <div className="rounded-xl bg-[#FAF7F2] border border-[#EFE7DB] px-3.5 py-2.5 text-xs text-[#6D5B4C]">
                  <span className="font-semibold text-[#241913]">Retention Playbook: </span>
                  {segment.suggestedStrategy}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
