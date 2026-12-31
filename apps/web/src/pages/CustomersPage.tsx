import { Download, RefreshCw, Search, ShieldCheck, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageSkeleton } from '../components/PageSkeleton';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth';
import { invalidateRestaurantCache, useCachedQuery } from '../lib/cache';

interface CustomerRow {
  id: string;
  fullName: string | null;
  phoneE164: string;
  email: string | null;
  birthday: string | null;
  analyticsScope: 'basic_only' | 'transactions';
  consentStatus: 'opted_in' | 'pending' | 'opted_out';
  metrics: {
    totalSpent: number;
    orderCount: number;
    aov: number;
    lastOrderAt: string | null;
    recencyDays: number | null;
    rfmScore: string | null;
    segmentKey: string | null;
  } | null;
}

interface CustomerDetail {
  customer: CustomerRow & {
    metrics: (NonNullable<CustomerRow['metrics']> & {
      rfmR: number | null;
      rfmF: number | null;
      rfmM: number | null;
    }) | null;
  };
  orders: Array<{
    id: string;
    externalOrderId: string | null;
    orderDate: string;
    orderAmount: number;
    currencyCode: string;
    couponCodeUsed: string | null;
    items: Array<{ itemName: string; quantity: number }>;
  }>;
  consentHistory: Array<{
    id: string;
    status: string;
    source: string;
    purpose: string;
    recordedAt: string;
  }>;
}

function consentBadgeClass(status: string) {
  if (status === 'opted_in') return 'bg-emerald-100 text-emerald-800';
  if (status === 'opted_out') return 'bg-red-100 text-red-800';
  return 'bg-amber-100 text-amber-800';
}

export function CustomersPage() {
  const { activeRestaurant, token } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [consentFilter, setConsentFilter] = useState('');
  const [segmentFilter, setSegmentFilter] = useState(() => searchParams.get('segmentKey') ?? '');
  const [page, setPage] = useState(1);

  const [recomputing, setRecomputing] = useState(false);

  const [selectedDetail, setSelectedDetail] = useState<CustomerDetail | null>(null);
  const [consentSourceInput, setConsentSourceInput] = useState('');
  const [savingConsent, setSavingConsent] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const qs = new URLSearchParams({
    page: String(page),
    pageSize: '25',
  });
  if (debouncedSearch) qs.set('search', debouncedSearch);
  if (consentFilter) qs.set('consentStatus', consentFilter);
  if (segmentFilter) qs.set('segmentKey', segmentFilter);
  const queryString = qs.toString();

  const { data: listData, loading, reload: fetchCustomers } = useCachedQuery<{
    total: number;
    totalPages: number;
    customers: CustomerRow[];
  }>(
    activeRestaurant ? `r:${activeRestaurant.id}:customers:${queryString}` : null,
    () =>
      apiRequest(`/api/v1/restaurants/${activeRestaurant!.id}/customers?${queryString}`, {
        token,
      }),
    { enabled: Boolean(activeRestaurant && token), staleTimeMs: 30_000 },
  );

  const customers = listData?.customers ?? [];
  const total = listData?.total ?? 0;
  const totalPages = listData?.totalPages ?? 1;

  async function openCustomerDetail(customerId: string) {
    if (!activeRestaurant || !token) return;
    const detail = await apiRequest<CustomerDetail>(
      `/api/v1/restaurants/${activeRestaurant.id}/customers/${customerId}`,
      { token },
    );
    setSelectedDetail(detail);
    setConsentSourceInput('');
  }

  async function handleRecordConsent(status: 'opted_in' | 'opted_out') {
    if (!activeRestaurant || !token || !selectedDetail) return;
    setSavingConsent(true);
    try {
      await apiRequest(
        `/api/v1/restaurants/${activeRestaurant.id}/customers/${selectedDetail.customer.id}/consent`,
        {
          method: 'POST',
          token,
          body: {
            status,
            source:
              consentSourceInput.trim() ||
              (status === 'opted_in' ? 'Manual cafe staff opt-in' : 'Customer requested opt-out'),
          },
        },
      );
      invalidateRestaurantCache(activeRestaurant.id);
      await Promise.all([openCustomerDetail(selectedDetail.customer.id), fetchCustomers()]);
    } finally {
      setSavingConsent(false);
    }
  }

  async function handleRecomputeRfm() {
    if (!activeRestaurant || !token) return;
    setRecomputing(true);
    try {
      await apiRequest(
        `/api/v1/restaurants/${activeRestaurant.id}/customers/recompute-intelligence`,
        { method: 'POST', token },
      );
      invalidateRestaurantCache(activeRestaurant.id);
      await fetchCustomers();
    } finally {
      setRecomputing(false);
    }
  }

  async function handleExportCustomerData() {
    if (!activeRestaurant || !token || !selectedDetail) return;
    const bundle = await apiRequest<unknown>(
      `/api/v1/restaurants/${activeRestaurant.id}/customers/${selectedDetail.customer.id}/export`,
      { token },
    );
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dpdp-export-${selectedDetail.customer.id.slice(0, 8)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function handleEraseCustomer(mode: 'anonymize' | 'delete') {
    if (!activeRestaurant || !token || !selectedDetail) return;
    const confirmed = window.confirm(
      mode === 'delete'
        ? 'Permanently delete this guest and scrub their staged import rows?'
        : 'Anonymize all personal identifiers for this guest while retaining aggregate order totals?',
    );
    if (!confirmed) return;

    await apiRequest(
      `/api/v1/restaurants/${activeRestaurant.id}/customers/${selectedDetail.customer.id}?mode=${mode}`,
      { method: 'DELETE', token },
    );
    setSelectedDetail(null);
    invalidateRestaurantCache(activeRestaurant.id);
    await fetchCustomers();
  }

  const currency = activeRestaurant?.currencyCode ?? 'INR';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold text-[#241913]">Customers</h1>
          <p className="text-sm text-[#6D5B4C] mt-1">
            {total} total records · Capability-aware spend, RFM scores, and consent history.
          </p>
        </div>
        {(activeRestaurant?.role === 'owner' || activeRestaurant?.role === 'manager') && (
          <button
            type="button"
            disabled={recomputing}
            onClick={() => void handleRecomputeRfm()}
            className="inline-flex items-center gap-2 rounded-xl border border-[#DFD3C3] bg-white px-4 py-2 text-xs font-semibold text-[#241913] hover:bg-[#FAF7F2]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${recomputing ? 'animate-spin' : ''}`} />
            Recalculate RFM
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#E8DFD3] bg-white p-4">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-[#8C7766]" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search by guest name, +91 phone, or email..."
            className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] pl-9 pr-3 py-2 text-sm"
          />
        </div>

        <select
          value={segmentFilter}
          onChange={(e) => {
            const val = e.target.value;
            setSegmentFilter(val);
            setPage(1);
            if (val) setSearchParams({ segmentKey: val });
            else setSearchParams({});
          }}
          className="rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 text-xs font-medium"
        >
          <option value="">All Segments</option>
          <option value="champions">Champions</option>
          <option value="potential_loyalists">Potential Loyalists</option>
          <option value="at_risk">At-Risk</option>
          <option value="one_time">One-Time</option>
          <option value="lost_dormant">Lost / Dormant</option>
        </select>

        <select
          value={consentFilter}
          onChange={(e) => {
            setConsentFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 text-xs font-medium"
        >
          <option value="">All Consent Statuses</option>
          <option value="opted_in">Opted In</option>
          <option value="pending">Pending Consent</option>
          <option value="opted_out">Opted Out</option>
        </select>
      </div>

      <div className="rounded-2xl border border-[#E8DFD3] bg-white overflow-hidden">
        {loading && customers.length === 0 ? (
          <div className="p-6">
            <PageSkeleton cards={0} rows={6} />
          </div>
        ) : customers.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#7B6859]">
            No matching customers found. Upload a dataset in Data Imports to get started.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-[#FAF7F2] text-xs text-[#7B6859] text-left border-b border-[#EFE7DB]">
                <tr>
                  <th className="px-4 py-3">Guest</th>
                  <th className="px-4 py-3">Consent</th>
                  <th className="px-4 py-3">Segment</th>
                  <th className="px-4 py-3">RFM</th>
                  <th className="px-4 py-3">Orders</th>
                  <th className="px-4 py-3">Total Spend</th>
                  <th className="px-4 py-3">Recency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE7DB]">
                {customers.map((c) => (
                  <tr
                    key={c.id}
                    onClick={() => void openCustomerDetail(c.id)}
                    className="hover:bg-[#FAF7F2] cursor-pointer transition-colors"
                  >
                    <td className="px-4 py-3">
                      <div className="font-semibold text-[#241913]">
                        {c.fullName || 'Unnamed Guest'}
                      </div>
                      <div className="text-xs font-mono-code text-[#7B6859]">{c.phoneE164}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${consentBadgeClass(
                          c.consentStatus,
                        )}`}
                      >
                        {c.consentStatus.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs capitalize">
                      {c.metrics?.segmentKey
                        ? c.metrics.segmentKey.replace('_', ' ')
                        : 'Basic List Only'}
                    </td>
                    <td className="px-4 py-3 font-mono-code text-xs">
                      {c.metrics?.rfmScore ?? '—'}
                    </td>
                    <td className="px-4 py-3 font-mono-code">
                      {c.metrics ? c.metrics.orderCount : '—'}
                    </td>
                    <td className="px-4 py-3 font-mono-code">
                      {c.metrics ? `${currency} ${c.metrics.totalSpent.toFixed(0)}` : '—'}
                    </td>
                    <td className="px-4 py-3 text-xs text-[#6D5B4C]">
                      {c.metrics?.recencyDays !== null && c.metrics?.recencyDays !== undefined
                        ? `${c.metrics.recencyDays}d ago`
                        : 'No orders'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-[#EFE7DB] text-xs text-[#6D5B4C]">
            <span>
              Page {page} of {totalPages}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="rounded-lg border border-[#DFD3C3] px-3 py-1 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="rounded-lg border border-[#DFD3C3] px-3 py-1 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Customer Profile Modal / Drawer */}
      {selectedDetail && (
        <div className="fixed inset-0 z-50 bg-black/40 flex justify-end">
          <div className="w-full max-w-lg bg-[#FFFDF9] h-full overflow-y-auto p-6 space-y-6 shadow-2xl border-l border-[#E8DFD3]">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-2xl font-bold text-[#241913]">
                  {selectedDetail.customer.fullName || 'Unnamed Guest'}
                </h2>
                <div className="text-sm font-mono-code text-[#7B6859] mt-0.5">
                  {selectedDetail.customer.phoneE164}
                </div>
                {selectedDetail.customer.birthday && (
                  <div className="text-xs text-[#6D5B4C] mt-1">
                    Birthday: {selectedDetail.customer.birthday}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelectedDetail(null)}
                className="rounded-lg p-1.5 text-[#7B6859] hover:bg-[#F3ECE2]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {selectedDetail.customer.metrics ? (
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-xl border border-[#EFE7DB] bg-white p-3">
                  <div className="text-[11px] text-[#7B6859]">Total Spend</div>
                  <div className="text-lg font-bold font-mono-code">
                    {currency} {selectedDetail.customer.metrics.totalSpent.toFixed(0)}
                  </div>
                </div>
                <div className="rounded-xl border border-[#EFE7DB] bg-white p-3">
                  <div className="text-[11px] text-[#7B6859]">Orders / AOV</div>
                  <div className="text-lg font-bold font-mono-code">
                    {selectedDetail.customer.metrics.orderCount} ·{' '}
                    {selectedDetail.customer.metrics.aov.toFixed(0)}
                  </div>
                </div>
                <div className="rounded-xl border border-[#EFE7DB] bg-white p-3">
                  <div className="text-[11px] text-[#7B6859]">RFM Score</div>
                  <div className="text-lg font-bold font-mono-code">
                    {selectedDetail.customer.metrics.rfmScore}
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-[#E5C9A8] bg-[#FDF6ED] p-4 text-xs text-[#6D5B4C]">
                Transaction history has not been uploaded for this guest. Spend, AOV, and inactivity
                metrics are hidden rather than estimated.
              </div>
            )}

            <div className="rounded-2xl border border-[#E8DFD3] bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-[#B45309]" />
                  WhatsApp Marketing Consent
                </span>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${consentBadgeClass(
                    selectedDetail.customer.consentStatus,
                  )}`}
                >
                  {selectedDetail.customer.consentStatus.replace('_', ' ')}
                </span>
              </div>

              <input
                type="text"
                value={consentSourceInput}
                onChange={(e) => setConsentSourceInput(e.target.value)}
                placeholder="Source note (e.g. Counter opt-in or Guest asked STOP)"
                className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 text-xs"
              />

              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={savingConsent}
                  onClick={() => void handleRecordConsent('opted_in')}
                  className="flex-1 rounded-xl bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
                >
                  Record Opt-In
                </button>
                <button
                  type="button"
                  disabled={savingConsent}
                  onClick={() => void handleRecordConsent('opted_out')}
                  className="flex-1 rounded-xl bg-red-700 px-3 py-2 text-xs font-semibold text-white hover:bg-red-800"
                >
                  Record Opt-Out
                </button>
              </div>

              {selectedDetail.consentHistory.length > 0 && (
                <div className="pt-2 border-t border-[#EFE7DB] space-y-1.5">
                  {selectedDetail.consentHistory.slice(0, 4).map((h) => (
                    <div key={h.id} className="text-[11px] text-[#6D5B4C] flex justify-between">
                      <span>
                        <strong>{h.status}</strong> — {h.source}
                      </span>
                      <span>{new Date(h.recordedAt).toLocaleDateString()}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-3">
              <h3 className="font-display text-base font-bold">Order Timeline</h3>
              {selectedDetail.orders.length === 0 ? (
                <div className="text-xs text-[#7B6859]">No recorded transactions.</div>
              ) : (
                <div className="space-y-2.5">
                  {selectedDetail.orders.map((o) => (
                    <div
                      key={o.id}
                      className="rounded-xl border border-[#EFE7DB] bg-white p-3.5 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between font-semibold">
                        <span>{new Date(o.orderDate).toLocaleDateString()}</span>
                        <span className="font-mono-code">
                          {o.currencyCode} {o.orderAmount.toFixed(2)}
                        </span>
                      </div>
                      {o.items.length > 0 && (
                        <div className="text-[#6D5B4C]">
                          {o.items.map((it) => `${it.itemName} ×${it.quantity}`).join(', ')}
                        </div>
                      )}
                      {o.externalOrderId && (
                        <div className="text-[11px] font-mono-code text-[#8C7766]">
                          Bill #{o.externalOrderId}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {(activeRestaurant?.role === 'owner' || activeRestaurant?.role === 'manager') && (
              <div className="rounded-2xl border border-[#E8DFD3] bg-[#FAF7F2] p-4 space-y-2.5">
                <div className="text-xs font-semibold text-[#5C4B3E]">
                  DPDP Data Portability &amp; Erasure Rights
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleExportCustomerData()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#DFD3C3] bg-white px-3 py-1.5 text-xs font-semibold text-[#241913] hover:bg-[#EFE7DB]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleEraseCustomer('anonymize')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                  >
                    Anonymize PII
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleEraseCustomer('delete')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Guest
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
