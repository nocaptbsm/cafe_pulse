import { CheckCircle2, Circle, Info, Layers, MessageSquare, ShieldAlert, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth';

export interface DashboardPayload {
  restaurant: {
    id: string;
    name: string;
    cafeType: string;
    currencyCode: string;
    defaultCountryCode: string;
    timezone: string;
    analyticsScope: 'none' | 'basic_only' | 'transactions' | 'full_items';
    subscriptionTier: string;
    messagingCooldownHours: number;
    role: string;
  };
  counts: {
    totalCustomers: number;
    optedInCustomers: number;
    pendingConsentCustomers: number;
    optedOutCustomers: number;
    totalOrders: number;
    totalRevenue: number | null;
    averageOrderValue: number | null;
    totalCampaigns: number;
    activeAutomations: number;
  };
  topItems: Array<{
    itemName: string;
    totalQuantity: number;
    orderMentions: number;
  }>;
  whatsapp: {
    connectionStatus: string;
    providerMode: string;
    displayPhoneNumber: string | null;
  };
  onboardingChecklist: {
    workspaceCreated: boolean;
    datasetImported: boolean;
    transactionsConnected: boolean;
    whatsappConnected: boolean;
    firstCampaignSent: boolean;
  };
  segments: Array<{
    id: string;
    key: string;
    name: string;
    description: string | null;
    suggestedStrategy: string | null;
    customerCount: number;
  }>;
  recentImports: Array<{
    id: string;
    fileName: string;
    datasetType: string;
    status: string;
    totalRows: number;
    importedCustomersCount: number;
    importedOrdersCount: number;
    createdAt: string;
  }>;
}

export function OverviewPage() {
  const { activeRestaurant, token } = useAuth();
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeRestaurant || !token) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    apiRequest<DashboardPayload>(`/api/v1/restaurants/${activeRestaurant.id}/dashboard`, {
      token,
    })
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load dashboard');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeRestaurant, token]);

  if (loading) {
    return <div className="text-sm text-[#7B6859]">Loading workspace overview...</div>;
  }

  if (error || !data) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">
        {error ?? 'Could not load dashboard.'}
      </div>
    );
  }

  const checklistItems = [
    {
      done: data.onboardingChecklist.workspaceCreated,
      label: 'Create isolated cafe workspace & RFM preset defaults',
      action: null,
    },
    {
      done: data.onboardingChecklist.datasetImported,
      label: 'Import customer or POS transaction dataset (Phase 2)',
      action: { label: 'Go to Imports', to: '/imports' },
    },
    {
      done: data.onboardingChecklist.transactionsConnected,
      label: 'Upload detailed order history to unlock spend & RFM metrics',
      action: { label: 'View Segments', to: '/segments' },
    },
    {
      done: data.onboardingChecklist.whatsappConnected,
      label: 'Connect Meta WhatsApp Cloud API or Sandbox adapter (Phase 4)',
      action: { label: 'Open Settings', to: '/settings' },
    },
    {
      done: data.onboardingChecklist.firstCampaignSent,
      label: 'Launch consent-checked comeback campaign (Phase 5)',
      action: { label: 'Campaigns', to: '/campaigns' },
    },
  ];

  const completedCount = checklistItems.filter((i) => i.done).length;

  return (
    <div className="space-y-7">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <span className="inline-flex items-center rounded-full bg-[#EFE6D8] px-3 py-1 text-xs font-semibold text-[#7A5E48]">
            {data.restaurant.cafeType.replace('_', ' ')} · {data.restaurant.currencyCode} ·{' '}
            {data.restaurant.defaultCountryCode}
          </span>
          <h1 className="font-display text-3xl font-bold text-[#241913] mt-2">
            {data.restaurant.name}
          </h1>
          <p className="text-sm text-[#6D5B4C] mt-1">
            Workspace health, dataset capability scope, and retention readiness.
          </p>
        </div>
        <Link
          to="/settings"
          className="inline-flex items-center justify-center rounded-xl border border-[#DFD3C3] bg-white px-4 py-2 text-sm font-semibold text-[#241913] hover:bg-[#FAF7F2] transition-colors"
        >
          Workspace Settings
        </Link>
      </div>

      {data.restaurant.analyticsScope === 'none' && (
        <div className="rounded-2xl border border-[#E5C9A8] bg-[#FDF6ED] p-5 flex items-start gap-3.5">
          <Info className="h-5 w-5 text-[#B45309] shrink-0 mt-0.5" />
          <div className="text-sm">
            <div className="font-semibold text-[#241913]">
              No customer dataset imported yet — analytics are accurately held at empty state
            </div>
            <p className="text-[#6D5B4C] mt-1">
              CafePulse never fabricates spend, frequency, or inactivity metrics. Upload either a
              basic customer list or a detailed POS transaction export in Phase 2 to populate
              supported insights.
            </p>
          </div>
        </div>
      )}

      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-[#E8DFD3] bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#7B6859]">
            <span>Total Customers</span>
            <Users className="h-4 w-4 text-[#B45309]" />
          </div>
          <div className="text-3xl font-bold mt-2 font-mono-code">
            {data.counts.totalCustomers}
          </div>
          <div className="text-xs text-[#6D5B4C] mt-1.5">
            {data.counts.optedInCustomers} opted-in · {data.counts.pendingConsentCustomers} pending
          </div>
        </div>

        <div className="rounded-2xl border border-[#E8DFD3] bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#7B6859]">
            <span>Recorded Orders &amp; AOV</span>
            <Layers className="h-4 w-4 text-[#B45309]" />
          </div>
          <div className="text-3xl font-bold mt-2 font-mono-code">
            {data.counts.totalOrders}
          </div>
          <div className="text-xs text-[#6D5B4C] mt-1.5">
            {data.counts.averageOrderValue !== null
              ? `AOV: ${data.restaurant.currencyCode} ${data.counts.averageOrderValue.toFixed(0)} · Spend: ${data.restaurant.currencyCode} ${(data.counts.totalRevenue ?? 0).toFixed(0)}`
              : `Scope: ${data.restaurant.analyticsScope} (no orders yet)`}
          </div>
        </div>

        <div className="rounded-2xl border border-[#E8DFD3] bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#7B6859]">
            <span>WhatsApp Status</span>
            <MessageSquare className="h-4 w-4 text-[#B45309]" />
          </div>
          <div className="text-lg font-bold mt-2 capitalize">
            {data.whatsapp.connectionStatus.replace('_', ' ')}
          </div>
          <div className="text-xs text-[#6D5B4C] mt-1.5">
            Provider: <span className="font-mono-code">{data.whatsapp.providerMode}</span>
          </div>
        </div>

        <div className="rounded-2xl border border-[#E8DFD3] bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#7B6859]">
            <span>Cooldown Guard</span>
            <ShieldAlert className="h-4 w-4 text-[#B45309]" />
          </div>
          <div className="text-3xl font-bold mt-2 font-mono-code">
            {data.restaurant.messagingCooldownHours}h
          </div>
          <div className="text-xs text-[#6D5B4C] mt-1.5">
            Max promo cadence per customer
          </div>
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-lg font-bold">Workspace Launch Checklist</h2>
            <span className="text-xs font-semibold text-[#7B6859]">
              {completedCount} / {checklistItems.length} complete
            </span>
          </div>
          <div className="space-y-3">
            {checklistItems.map((item) => (
              <div
                key={item.label}
                className="flex items-center justify-between gap-3 rounded-xl border border-[#EFE7DB] bg-[#FAF7F2] px-4 py-3"
              >
                <div className="flex items-center gap-3">
                  {item.done ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
                  ) : (
                    <Circle className="h-4 w-4 text-[#B6A492] shrink-0" />
                  )}
                  <span
                    className={`text-sm ${
                      item.done ? 'text-[#241913] font-medium' : 'text-[#5C4B3E]'
                    }`}
                  >
                    {item.label}
                  </span>
                </div>
                {item.action && !item.done && (
                  <Link
                    to={item.action.to}
                    className="text-xs font-semibold text-[#9A4A17] hover:underline shrink-0"
                  >
                    {item.action.label}
                  </Link>
                )}
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-lg font-bold">Seeded RFM Segments</h2>
            <Link to="/segments" className="text-xs font-semibold text-[#9A4A17] hover:underline">
              View all
            </Link>
          </div>
          <div className="space-y-2.5">
            {data.segments.map((seg) => (
              <div
                key={seg.id}
                className="flex items-center justify-between rounded-xl border border-[#EFE7DB] px-4 py-3"
              >
                <div>
                  <div className="text-sm font-semibold text-[#241913]">{seg.name}</div>
                  <div className="text-xs text-[#7B6859]">{seg.description}</div>
                </div>
                <span className="rounded-full bg-[#F6EFE6] px-2.5 py-1 text-xs font-semibold font-mono-code text-[#5C4B3E]">
                  {seg.customerCount}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>

      {data.topItems.length > 0 && (
        <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6">
          <h2 className="font-display text-lg font-bold mb-4">Top Menu Items</h2>
          <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {data.topItems.map((item) => (
              <div
                key={item.itemName}
                className="rounded-xl border border-[#EFE7DB] bg-[#FAF7F2] p-3.5"
              >
                <div className="text-sm font-semibold text-[#241913] truncate">
                  {item.itemName}
                </div>
                <div className="text-xs font-mono-code text-[#7B6859] mt-1">
                  {item.totalQuantity} units · {item.orderMentions} orders
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
