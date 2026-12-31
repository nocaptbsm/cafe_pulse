import { SUBSCRIPTION_TIERS, type SubscriptionTier } from '@cafepulse/shared';
import { AlertCircle, Building2, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth';

interface AdminOverviewPayload {
  summary: {
    totalRestaurants: number;
    totalCustomers: number;
    totalOrders: number;
    totalMessagesSent: number;
    failedMessages: number;
    importsWithErrors: number;
  };
  restaurants: Array<{
    id: string;
    name: string;
    cafeType: string;
    subscriptionTier: SubscriptionTier;
    analyticsScope: string;
    customerCount: number;
    orderCount: number;
    sentMessages: number;
    whatsappStatus: string;
    whatsappMode: string;
  }>;
  recentAlerts: Array<{
    kind: string;
    restaurantName: string;
    detail: string;
    createdAt: string;
  }>;
}

export function AdminPage() {
  const { token, user } = useAuth();
  const [data, setData] = useState<AdminOverviewPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadAdmin = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const res = await apiRequest<AdminOverviewPayload>('/api/v1/admin/overview', { token });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Platform admin access denied');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadAdmin();
  }, [loadAdmin]);

  async function handleTierChange(restaurantId: string, subscriptionTier: SubscriptionTier) {
    if (!token) return;
    await apiRequest(`/api/v1/admin/restaurants/${restaurantId}/subscription`, {
      method: 'PATCH',
      token,
      body: { subscriptionTier },
    });
    await loadAdmin();
  }

  if (!user?.isPlatformAdmin) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-800 flex items-center gap-3">
        <ShieldAlert className="h-5 w-5 shrink-0" />
        <span>Platform administrator privileges are required to view this area.</span>
      </div>
    );
  }

  if (loading) {
    return <div className="text-sm text-[#7B6859]">Loading platform health...</div>;
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
        {error ?? 'Failed to load admin overview'}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl font-bold text-[#241913]">Platform Admin</h1>
        <p className="text-sm text-[#6D5B4C] mt-1">
          SaaS tenant directory, subscription tiers, and platform-wide messaging/import health.
        </p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        {[
          ['Cafes', data.summary.totalRestaurants],
          ['Guests', data.summary.totalCustomers],
          ['Orders', data.summary.totalOrders],
          ['Sent Msgs', data.summary.totalMessagesSent],
          ['Failed Msgs', data.summary.failedMessages],
          ['Import Issues', data.summary.importsWithErrors],
        ].map(([label, val]) => (
          <div key={String(label)} className="rounded-2xl border border-[#E8DFD3] bg-white p-4">
            <div className="text-[11px] font-semibold text-[#7B6859]">{label}</div>
            <div className="text-2xl font-bold font-mono-code mt-1">{val}</div>
          </div>
        ))}
      </div>

      <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-[#B45309]" />
          <h2 className="font-display text-lg font-bold">Onboarded Cafes</h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-[#7B6859] text-left border-b border-[#EFE7DB]">
              <tr>
                <th className="py-2 pr-3">Cafe</th>
                <th className="py-2 pr-3">Plan</th>
                <th className="py-2 pr-3">Scope</th>
                <th className="py-2 pr-3">Guests / Orders</th>
                <th className="py-2 pr-3">WhatsApp</th>
                <th className="py-2">Msgs Sent</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFE7DB]">
              {data.restaurants.map((r) => (
                <tr key={r.id}>
                  <td className="py-2.5 pr-3">
                    <div className="font-semibold text-[#241913]">{r.name}</div>
                    <div className="text-[11px] text-[#7B6859]">{r.cafeType}</div>
                  </td>
                  <td className="py-2.5 pr-3">
                    <select
                      value={r.subscriptionTier}
                      onChange={(e) =>
                        void handleTierChange(r.id, e.target.value as SubscriptionTier)
                      }
                      className="rounded-lg border border-[#DFD3C3] bg-[#FAF7F2] px-2 py-1 text-xs capitalize"
                    >
                      {SUBSCRIPTION_TIERS.map((tier) => (
                        <option key={tier} value={tier}>
                          {tier}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-2.5 pr-3 font-mono-code">{r.analyticsScope}</td>
                  <td className="py-2.5 pr-3 font-mono-code">
                    {r.customerCount} / {r.orderCount}
                  </td>
                  <td className="py-2.5 pr-3">
                    {r.whatsappStatus} ({r.whatsappMode})
                  </td>
                  <td className="py-2.5 font-mono-code">{r.sentMessages}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-4">
        <div className="flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-[#B45309]" />
          <h2 className="font-display text-lg font-bold">Recent Messaging &amp; Import Alerts</h2>
        </div>

        {data.recentAlerts.length === 0 ? (
          <div className="text-sm text-[#7B6859]">No active failures across tenants.</div>
        ) : (
          <div className="space-y-2">
            {data.recentAlerts.map((alert, idx) => (
              <div
                key={`${alert.kind}-${idx}`}
                className="flex items-center justify-between rounded-xl border border-[#EFE7DB] bg-[#FAF7F2] px-4 py-2.5 text-xs"
              >
                <div>
                  <span className="font-semibold text-[#241913]">{alert.restaurantName}</span> ·{' '}
                  <span className="text-[#9A4A17] font-mono-code">{alert.kind}</span> —{' '}
                  {alert.detail}
                </div>
                <span className="text-[#7B6859]">
                  {new Date(alert.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
