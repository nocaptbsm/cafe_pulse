import { BarChart3, Info, Repeat, Send, Ticket } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth';

interface AnalyticsPayload {
  analyticsScope: string;
  currencyCode: string;
  messagingFunnel: {
    totalLogs: number;
    sent: number;
    delivered: number;
    read: number;
    failed: number;
    skippedOptOut: number;
    skippedCooldown: number;
    deliveryRatePct: number | null;
    readRatePct: number | null;
  };
  attribution: {
    directCoupon: {
      totalRedemptions: number;
      staffManualRedemptions: number;
      posMatchRedemptions: number;
      uniqueCustomers: number;
      attributedRevenue: number;
    };
    windowedReturn14d: {
      ordersCount: number;
      uniqueCustomers: number;
      estimatedRevenue: number;
      methodologyNote: string;
    };
  };
  retention: {
    totalCustomers: number;
    basicOnlyCustomers: number;
    transactionCustomers: number;
    singleVisitCustomers: number;
    repeatCustomers: number;
    repeatPurchaseRatePct: number | null;
    totalOrders: number;
    totalRevenue: number | null;
  };
  monthlyTrends: Array<{
    month: string;
    ordersCount: number;
    uniqueGuests: number;
    repeatGuests: number;
    revenue: number;
  }>;
  segments: Array<{
    key: string;
    name: string;
    customerCount: number;
    optedInCount: number;
    totalSpend: number;
    averageAov: number;
  }>;
  campaignPerformance: Array<{
    id: string;
    name: string;
    status: string;
    sent: number;
    delivered: number;
    read: number;
    redemptions: number;
    attributedRevenue: number;
  }>;
}

export function AnalyticsPage() {
  const { activeRestaurant, token } = useAuth();
  const [data, setData] = useState<AnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeRestaurant || !token) return;
    setLoading(true);
    apiRequest<AnalyticsPayload>(`/api/v1/restaurants/${activeRestaurant.id}/analytics`, { token })
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load analytics'))
      .finally(() => setLoading(false));
  }, [activeRestaurant, token]);

  if (loading) {
    return <div className="text-sm text-[#7B6859]">Loading retention &amp; attribution analytics...</div>;
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
        {error ?? 'Analytics unavailable'}
      </div>
    );
  }

  const cur = data.currencyCode;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl font-bold text-[#241913]">
          Retention &amp; Outcome Analytics
        </h1>
        <p className="text-sm text-[#6D5B4C] mt-1">
          Transparent separation between verified coupon attribution, 14-day post-message return
          windows, and customer retention cohorts.
        </p>
      </div>

      {/* KPI Strip */}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-[#E8DFD3] bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#7B6859]">
            <span>Direct Coupon Revenue</span>
            <Ticket className="h-4 w-4 text-[#B45309]" />
          </div>
          <div className="text-2xl font-bold font-mono-code mt-2">
            {cur} {data.attribution.directCoupon.attributedRevenue.toFixed(0)}
          </div>
          <div className="text-xs text-[#6D5B4C] mt-1">
            {data.attribution.directCoupon.totalRedemptions} redemptions (
            {data.attribution.directCoupon.staffManualRedemptions} counter ·{' '}
            {data.attribution.directCoupon.posMatchRedemptions} POS match)
          </div>
        </div>

        <div className="rounded-2xl border border-[#E8DFD3] bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#7B6859]">
            <span>14d Window Returns (Est.)</span>
            <BarChart3 className="h-4 w-4 text-[#B45309]" />
          </div>
          <div className="text-2xl font-bold font-mono-code mt-2">
            {cur} {data.attribution.windowedReturn14d.estimatedRevenue.toFixed(0)}
          </div>
          <div className="text-xs text-[#6D5B4C] mt-1">
            {data.attribution.windowedReturn14d.ordersCount} unlinked orders from{' '}
            {data.attribution.windowedReturn14d.uniqueCustomers} guests
          </div>
        </div>

        <div className="rounded-2xl border border-[#E8DFD3] bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#7B6859]">
            <span>Repeat Purchase Rate</span>
            <Repeat className="h-4 w-4 text-[#B45309]" />
          </div>
          <div className="text-2xl font-bold font-mono-code mt-2">
            {data.retention.repeatPurchaseRatePct !== null
              ? `${data.retention.repeatPurchaseRatePct}%`
              : 'N/A'}
          </div>
          <div className="text-xs text-[#6D5B4C] mt-1">
            {data.retention.repeatCustomers} repeat / {data.retention.transactionCustomers} tx guests
          </div>
        </div>

        <div className="rounded-2xl border border-[#E8DFD3] bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#7B6859]">
            <span>WhatsApp Delivery / Read</span>
            <Send className="h-4 w-4 text-[#B45309]" />
          </div>
          <div className="text-2xl font-bold font-mono-code mt-2">
            {data.messagingFunnel.deliveryRatePct !== null
              ? `${data.messagingFunnel.deliveryRatePct}%`
              : '—'}{' '}
            <span className="text-sm font-normal text-[#7B6859]">
              / {data.messagingFunnel.readRatePct !== null ? `${data.messagingFunnel.readRatePct}%` : '—'}
            </span>
          </div>
          <div className="text-xs text-[#6D5B4C] mt-1">
            {data.messagingFunnel.sent} sent · {data.messagingFunnel.skippedOptOut} opt-out ·{' '}
            {data.messagingFunnel.skippedCooldown} cooldown
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-[#E5C9A8] bg-[#FDF6ED] px-4 py-3 text-xs text-[#5C4B3E] flex items-center gap-2.5">
        <Info className="h-4 w-4 text-[#B45309] shrink-0" />
        <span>{data.attribution.windowedReturn14d.methodologyNote}</span>
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-4">
          <h2 className="font-display text-lg font-bold">Segment Performance Breakdown</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-[#7B6859] text-left border-b border-[#EFE7DB]">
                <tr>
                  <th className="py-2 pr-3">Segment</th>
                  <th className="py-2 pr-3">Guests</th>
                  <th className="py-2 pr-3">Opted-In</th>
                  <th className="py-2 pr-3">Avg AOV</th>
                  <th className="py-2">Total Spend</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE7DB]">
                {data.segments.map((seg) => (
                  <tr key={seg.key}>
                    <td className="py-2.5 pr-3 font-semibold">{seg.name}</td>
                    <td className="py-2.5 pr-3 font-mono-code">{seg.customerCount}</td>
                    <td className="py-2.5 pr-3 font-mono-code">{seg.optedInCount}</td>
                    <td className="py-2.5 pr-3 font-mono-code">
                      {cur} {seg.averageAov.toFixed(0)}
                    </td>
                    <td className="py-2.5 font-mono-code font-semibold">
                      {cur} {seg.totalSpend.toFixed(0)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-4">
          <h2 className="font-display text-lg font-bold">Campaign Outcome Leaderboard</h2>
          {data.campaignPerformance.length === 0 ? (
            <div className="text-sm text-[#7B6859]">No campaigns launched yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-[#7B6859] text-left border-b border-[#EFE7DB]">
                  <tr>
                    <th className="py-2 pr-3">Campaign</th>
                    <th className="py-2 pr-3">Sent</th>
                    <th className="py-2 pr-3">Deliv / Read</th>
                    <th className="py-2 pr-3">Redemptions</th>
                    <th className="py-2">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE7DB]">
                  {data.campaignPerformance.map((cp) => (
                    <tr key={cp.id}>
                      <td className="py-2.5 pr-3 font-semibold">{cp.name}</td>
                      <td className="py-2.5 pr-3 font-mono-code">{cp.sent}</td>
                      <td className="py-2.5 pr-3 font-mono-code">
                        {cp.delivered} / {cp.read}
                      </td>
                      <td className="py-2.5 pr-3 font-mono-code">{cp.redemptions}</td>
                      <td className="py-2.5 font-mono-code font-semibold">
                        {cur} {cp.attributedRevenue.toFixed(0)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {data.monthlyTrends.length > 0 && (
        <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-4">
          <h2 className="font-display text-lg font-bold">Monthly Order &amp; Repeat Guest Trends</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-[#7B6859] text-left border-b border-[#EFE7DB]">
                <tr>
                  <th className="py-2 pr-4">Month</th>
                  <th className="py-2 pr-4">Orders</th>
                  <th className="py-2 pr-4">Unique Guests</th>
                  <th className="py-2 pr-4">Repeat Guests</th>
                  <th className="py-2">Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE7DB]">
                {data.monthlyTrends.map((m) => (
                  <tr key={m.month}>
                    <td className="py-2.5 pr-4 font-mono-code font-semibold">{m.month}</td>
                    <td className="py-2.5 pr-4 font-mono-code">{m.ordersCount}</td>
                    <td className="py-2.5 pr-4 font-mono-code">{m.uniqueGuests}</td>
                    <td className="py-2.5 pr-4 font-mono-code">{m.repeatGuests}</td>
                    <td className="py-2.5 font-mono-code font-semibold">
                      {cur} {m.revenue.toFixed(0)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
