import {
  DISCOUNT_TYPES,
  TEMPLATE_VARIABLE_SOURCES,
  type DiscountType,
  type TemplateVariableSource,
} from '@cafepulse/shared/constants';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Megaphone,
  Plus,
  Send,
  Ticket,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageSkeleton } from '../components/PageSkeleton';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  fetchWithCache,
  getCachedQueryData,
  invalidateRestaurantCache,
} from '../lib/cache';
import type { DashboardPayload } from './OverviewPage';

interface CampaignItem {
  id: string;
  name: string;
  status: string;
  scheduledAt: string | null;
  audienceTotalCount: number;
  audienceEligibleCount: number;
  segmentName: string;
  templateName: string | null;
  couponCode: string | null;
  stats: {
    queued: number;
    sent: number;
    delivered: number;
    read: number;
    failed: number;
    skipped: number;
    redemptions: number;
  };
  createdAt: string;
}

interface TemplateItem {
  id: string;
  name: string;
  language: string;
  category: string;
  status: string;
  bodyText: string;
  variablesSchema: string[];
}

interface AudienceEstimate {
  totalInSegment: number;
  optedInCount: number;
  eligibleAfterCooldownCount: number;
  excludedOptOutOrPending: number;
  excludedCooldown: number;
  cooldownHours: number;
}

interface MessageLogItem {
  id: string;
  customerId: string;
  customerName: string | null;
  phoneE164: string;
  status: string;
  providerMessageId: string | null;
  errorMessage: string | null;
}

export function CampaignsPage() {
  const { activeRestaurant, token } = useAuth();
  const restaurantId = activeRestaurant?.id;
  const [campaigns, setCampaigns] = useState<CampaignItem[]>(
    () =>
      (restaurantId
        ? getCachedQueryData<{ campaigns: CampaignItem[] }>(`r:${restaurantId}:campaigns`)?.data
            .campaigns
        : undefined) ?? [],
  );
  const [segments, setSegments] = useState<DashboardPayload['segments']>(
    () =>
      (restaurantId
        ? getCachedQueryData<DashboardPayload>(`r:${restaurantId}:dashboard`)?.data.segments
        : undefined) ?? [],
  );
  const [templates, setTemplates] = useState<TemplateItem[]>(
    () =>
      (restaurantId
        ? getCachedQueryData<{ templates: TemplateItem[] }>(
            `r:${restaurantId}:whatsapp-templates`,
          )?.data.templates
        : undefined) ?? [],
  );
  const [waStatus, setWaStatus] = useState<{ connectionStatus: string; providerMode: string }>(
    () =>
      (restaurantId
        ? getCachedQueryData<{ whatsapp: { connectionStatus: string; providerMode: string } }>(
            `r:${restaurantId}:whatsapp`,
          )?.data.whatsapp
        : undefined) ?? {
        connectionStatus: 'not_configured',
        providerMode: 'mock',
      },
  );

  const [showBuilder, setShowBuilder] = useState(false);
  const [name, setName] = useState('');
  const [segmentId, setSegmentId] = useState<string>('');
  const [templateId, setTemplateId] = useState<string>('');
  const [estimate, setEstimate] = useState<AudienceEstimate | null>(null);
  const [variableMapping, setVariableMapping] = useState<
    Record<string, { source: TemplateVariableSource; staticValue?: string }>
  >({});
  const [launchMode, setLaunchMode] = useState<'now' | 'schedule' | 'draft'>('now');
  const [scheduledAt, setScheduledAt] = useState('');

  const [attachCoupon, setAttachCoupon] = useState(true);
  const [couponCode, setCouponCode] = useState('COMEBACK20');
  const [discountType, setDiscountType] = useState<DiscountType>('percentage');
  const [discountValue, setDiscountValue] = useState(20);
  const [couponDesc, setCouponDesc] = useState('20% off your next order');

  const [inspectCampaign, setInspectCampaign] = useState<{
    campaign: { id: string; name: string; status: string };
    messageLogs: MessageLogItem[];
  } | null>(null);

  const [loading, setLoading] = useState(
    () =>
      !(
        restaurantId &&
        getCachedQueryData(`r:${restaurantId}:campaigns`) &&
        getCachedQueryData(`r:${restaurantId}:whatsapp-templates`)
      ),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(
    async (force = false) => {
      if (!activeRestaurant || !token) return;
      const rid = activeRestaurant.id;
      const hasCached = Boolean(
        getCachedQueryData(`r:${rid}:campaigns`) &&
          getCachedQueryData(`r:${rid}:whatsapp-templates`),
      );
      if (!hasCached) setLoading(true);
      try {
        const [campRes, dashRes, tplRes, waRes] = await Promise.all([
          fetchWithCache(
            `r:${rid}:campaigns`,
            () =>
              apiRequest<{ campaigns: CampaignItem[] }>(`/api/v1/restaurants/${rid}/campaigns`, {
                token,
              }),
            { force, staleTimeMs: 30_000 },
          ),
          fetchWithCache(
            `r:${rid}:dashboard`,
            () => apiRequest<DashboardPayload>(`/api/v1/restaurants/${rid}/dashboard`, { token }),
            { force, staleTimeMs: 30_000 },
          ),
          fetchWithCache(
            `r:${rid}:whatsapp-templates`,
            () =>
              apiRequest<{ templates: TemplateItem[] }>(
                `/api/v1/restaurants/${rid}/whatsapp/templates`,
                { token },
              ),
            { force, staleTimeMs: 60_000 },
          ),
          fetchWithCache(
            `r:${rid}:whatsapp`,
            () =>
              apiRequest<{ whatsapp: { connectionStatus: string; providerMode: string } }>(
                `/api/v1/restaurants/${rid}/whatsapp`,
                { token },
              ),
            { force, staleTimeMs: 60_000 },
          ),
        ]);
        setCampaigns(campRes.campaigns);
        setSegments(dashRes.segments);
        setTemplates(tplRes.templates);
        setWaStatus(waRes.whatsapp);
        if (tplRes.templates.length > 0 && !templateId) {
          setTemplateId(tplRes.templates[0]!.id);
        }
      } finally {
        setLoading(false);
      }
    },
    [activeRestaurant, token, templateId],
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!showBuilder || !activeRestaurant || !token) return;
    apiRequest<{ estimate: AudienceEstimate }>(
      `/api/v1/restaurants/${activeRestaurant.id}/campaigns/estimate-audience`,
      {
        method: 'POST',
        token,
        body: { segmentId: segmentId || null },
      },
    )
      .then((res) => setEstimate(res.estimate))
      .catch(() => {});
  }, [showBuilder, segmentId, activeRestaurant, token]);

  const selectedTemplate = templates.find((t) => t.id === templateId);

  useEffect(() => {
    if (!selectedTemplate) return;
    setVariableMapping((prev) => {
      const next = { ...prev };
      for (const idx of selectedTemplate.variablesSchema ?? []) {
        if (!next[idx]) {
          next[idx] = {
            source:
              idx === '1'
                ? 'customer_first_name'
                : idx === '2'
                  ? 'cafe_name'
                  : 'coupon_code',
          };
        }
      }
      return next;
    });
  }, [selectedTemplate]);

  function renderPreviewText() {
    if (!selectedTemplate) return '';
    return selectedTemplate.bodyText.replace(/\{\{(\d+)\}\}/g, (_match, idx: string) => {
      const rule = variableMapping[idx];
      if (!rule) return `{{${idx}}}`;
      switch (rule.source) {
        case 'customer_first_name':
          return 'Rahul';
        case 'customer_full_name':
          return 'Rahul Sharma';
        case 'cafe_name':
          return activeRestaurant?.name ?? 'Cafe Aroma';
        case 'coupon_code':
          return attachCoupon ? couponCode || 'CAFEPERK' : 'CAFEPERK';
        case 'offer_summary':
          return couponDesc || 'a special treat';
        case 'static':
          return rule.staticValue || `{{${idx}}}`;
        default:
          return `{{${idx}}}`;
      }
    });
  }

  async function handleCreateCampaign(e: React.FormEvent) {
    e.preventDefault();
    if (!activeRestaurant || !token) return;
    setError(null);
    setSubmitting(true);

    try {
      await apiRequest(`/api/v1/restaurants/${activeRestaurant.id}/campaigns`, {
        method: 'POST',
        token,
        body: {
          name,
          segmentId: segmentId || null,
          templateId,
          variableMapping,
          launchMode,
          scheduledAt:
            launchMode === 'schedule' && scheduledAt ? new Date(scheduledAt).toISOString() : null,
          ...(attachCoupon
            ? {
                coupon: {
                  code: couponCode,
                  discountType,
                  discountValue: Number(discountValue),
                  description: couponDesc,
                  isSingleUsePerCustomer: true,
                },
              }
            : {}),
        },
      });
      setShowBuilder(false);
      setName('');
      invalidateRestaurantCache(activeRestaurant.id);
      await loadData(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create campaign');
    } finally {
      setSubmitting(false);
    }
  }

  async function openCampaignLogs(campaignId: string) {
    if (!activeRestaurant || !token) return;
    const res = await apiRequest<{
      campaign: { id: string; name: string; status: string };
      messageLogs: MessageLogItem[];
    }>(`/api/v1/restaurants/${activeRestaurant.id}/campaigns/${campaignId}`, { token });
    setInspectCampaign(res);
  }

  async function simulateWebhook(
    eventType: 'delivered' | 'read' | 'failed' | 'stop_reply',
    opts: { messageLogId?: string; phoneE164?: string },
  ) {
    if (!activeRestaurant || !token || !inspectCampaign) return;
    await apiRequest(`/api/v1/restaurants/${activeRestaurant.id}/whatsapp/simulate-webhook`, {
      method: 'POST',
      token,
      body: { eventType, ...opts },
    });
    invalidateRestaurantCache(activeRestaurant.id);
    await Promise.all([openCampaignLogs(inspectCampaign.campaign.id), loadData(true)]);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold text-[#241913]">Campaigns</h1>
          <p className="text-sm text-[#6D5B4C] mt-1">
            Launch targeted WhatsApp template campaigns with send-time consent verification and
            attached coupons.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowBuilder(true)}
          disabled={templates.length === 0}
          className="inline-flex items-center gap-2 rounded-xl bg-[#2C1E16] px-4 py-2.5 text-sm font-semibold text-[#FAF7F2] hover:bg-[#3F2C21] disabled:opacity-50"
        >
          <Plus className="h-4 w-4" />
          New Campaign
        </button>
      </div>

      {waStatus.connectionStatus !== 'connected' && (
        <div className="rounded-2xl border border-[#E5C9A8] bg-[#FDF6ED] p-5 flex items-center justify-between gap-4">
          <div className="flex items-start gap-3 text-sm">
            <AlertTriangle className="h-5 w-5 text-[#B45309] shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-[#241913]">WhatsApp provider not connected</div>
              <div className="text-xs text-[#6D5B4C] mt-0.5">
                Connect Sandbox (Mock) mode or Meta Cloud API in Settings to seed templates and
                dispatch campaigns.
              </div>
            </div>
          </div>
          <Link
            to="/settings"
            className="rounded-xl bg-[#2C1E16] px-3.5 py-2 text-xs font-semibold text-[#FAF7F2] shrink-0"
          >
            Configure WhatsApp
          </Link>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      {loading ? (
        <PageSkeleton cards={0} rows={4} />
      ) : campaigns.length === 0 ? (
        <div className="rounded-2xl border border-[#E8DFD3] bg-white p-10 text-center space-y-2">
          <Megaphone className="h-8 w-8 text-[#B45309] mx-auto" />
          <div className="font-display text-lg font-bold">No campaigns yet</div>
          <p className="text-sm text-[#6D5B4C] max-w-md mx-auto">
            Connect WhatsApp in Settings, choose an RFM segment, attach a comeback coupon, and send
            or schedule your first retention campaign.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {campaigns.map((c) => (
            <div
              key={c.id}
              className="rounded-2xl border border-[#E8DFD3] bg-white p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-lg font-bold">{c.name}</h2>
                  <span className="rounded-full bg-[#F6EFE6] px-2.5 py-0.5 text-xs font-semibold capitalize text-[#5C4B3E]">
                    {c.status}
                  </span>
                  {c.couponCode && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#FDF6ED] border border-[#E5C9A8] px-2.5 py-0.5 text-xs font-mono-code font-semibold text-[#9A4A17]">
                      <Ticket className="h-3 w-3" />
                      {c.couponCode}
                    </span>
                  )}
                </div>
                <div className="text-xs text-[#6D5B4C]">
                  Audience: <strong>{c.segmentName}</strong> · Template:{' '}
                  <span className="font-mono-code">{c.templateName}</span> · Eligible:{' '}
                  <span className="font-mono-code">{c.audienceEligibleCount}</span> /{' '}
                  {c.audienceTotalCount}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <div className="grid grid-cols-5 gap-3 text-center text-xs">
                  <div>
                    <div className="font-mono-code font-bold text-sm">{c.stats.sent}</div>
                    <div className="text-[10px] text-[#7B6859]">Sent</div>
                  </div>
                  <div>
                    <div className="font-mono-code font-bold text-sm">{c.stats.delivered}</div>
                    <div className="text-[10px] text-[#7B6859]">Delivered</div>
                  </div>
                  <div>
                    <div className="font-mono-code font-bold text-sm">{c.stats.read}</div>
                    <div className="text-[10px] text-[#7B6859]">Read</div>
                  </div>
                  <div>
                    <div className="font-mono-code font-bold text-sm">{c.stats.skipped}</div>
                    <div className="text-[10px] text-[#7B6859]">Skipped</div>
                  </div>
                  <div>
                    <div className="font-mono-code font-bold text-sm text-emerald-700">
                      {c.stats.redemptions}
                    </div>
                    <div className="text-[10px] text-[#7B6859]">Redeemed</div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void openCampaignLogs(c.id)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 text-xs font-semibold text-[#241913] hover:bg-[#EFE7DB]"
                >
                  <Eye className="h-3.5 w-3.5" />
                  Inspect Logs
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Campaign Builder Modal */}
      {showBuilder && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={(e) => void handleCreateCampaign(e)}
            className="w-full max-w-2xl rounded-3xl border border-[#E8DFD3] bg-[#FFFDF9] p-6 sm:p-8 space-y-5 shadow-2xl my-8"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-2xl font-bold">New WhatsApp Campaign</h2>
              <button
                type="button"
                onClick={() => setShowBuilder(false)}
                className="rounded-lg p-1.5 text-[#7B6859] hover:bg-[#F3ECE2]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#5C4B3E] mb-1">
                  Campaign Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="December Win-Back 20%"
                  className="w-full rounded-xl border border-[#DFD3C3] bg-white px-3.5 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#5C4B3E] mb-1">
                  Target Segment
                </label>
                <select
                  value={segmentId}
                  onChange={(e) => setSegmentId(e.target.value)}
                  className="w-full rounded-xl border border-[#DFD3C3] bg-white px-3.5 py-2 text-sm"
                >
                  <option value="">All Customers</option>
                  {segments.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.customerCount})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {estimate && (
              <div className="rounded-xl border border-[#EFE7DB] bg-[#FAF7F2] p-3.5 grid grid-cols-3 gap-3 text-xs">
                <div>
                  <div className="text-[#7B6859]">Total in Segment</div>
                  <div className="text-base font-bold font-mono-code">
                    {estimate.totalInSegment}
                  </div>
                </div>
                <div>
                  <div className="text-[#7B6859]">Opted-In Eligible</div>
                  <div className="text-base font-bold font-mono-code text-emerald-700">
                    {estimate.eligibleAfterCooldownCount}
                  </div>
                </div>
                <div>
                  <div className="text-[#7B6859]">Excluded (Consent / Cap)</div>
                  <div className="text-base font-bold font-mono-code text-[#8C7766]">
                    {estimate.excludedOptOutOrPending + estimate.excludedCooldown}
                  </div>
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-[#5C4B3E] mb-1">
                WhatsApp Template
              </label>
              <select
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
                className="w-full rounded-xl border border-[#DFD3C3] bg-white px-3.5 py-2 text-sm"
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.status})
                  </option>
                ))}
              </select>
            </div>

            {selectedTemplate && (
              <div className="space-y-3 rounded-xl border border-[#EFE7DB] bg-white p-4">
                <div className="text-xs font-semibold text-[#5C4B3E]">Variable Mapping</div>
                {(selectedTemplate.variablesSchema ?? []).map((idx) => (
                  <div key={idx} className="flex items-center gap-2 text-xs">
                    <span className="font-mono-code w-12 font-semibold">{`{{${idx}}}`}</span>
                    <select
                      value={variableMapping[idx]?.source ?? 'customer_first_name'}
                      onChange={(e) =>
                        setVariableMapping((prev) => ({
                          ...prev,
                          [idx]: {
                            ...prev[idx],
                            source: e.target.value as TemplateVariableSource,
                          },
                        }))
                      }
                      className="rounded-lg border border-[#DFD3C3] bg-[#FAF7F2] px-2.5 py-1.5"
                    >
                      {TEMPLATE_VARIABLE_SOURCES.map((src) => (
                        <option key={src} value={src}>
                          {src.replace(/_/g, ' ')}
                        </option>
                      ))}
                    </select>
                    {variableMapping[idx]?.source === 'static' && (
                      <input
                        type="text"
                        placeholder="Static text"
                        value={variableMapping[idx]?.staticValue ?? ''}
                        onChange={(e) =>
                          setVariableMapping((prev) => ({
                            ...prev,
                            [idx]: { source: 'static', staticValue: e.target.value },
                          }))
                        }
                        className="flex-1 rounded-lg border border-[#DFD3C3] px-2.5 py-1.5"
                      />
                    )}
                  </div>
                ))}
                <div className="rounded-xl bg-[#E7F8EE] border border-[#BDE5CE] p-3 text-xs text-[#17462B]">
                  <span className="font-semibold block mb-1">Live WhatsApp Preview:</span>
                  {renderPreviewText()}
                </div>
              </div>
            )}

            <div className="rounded-xl border border-[#EFE7DB] bg-white p-4 space-y-3">
              <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={attachCoupon}
                  onChange={(e) => setAttachCoupon(e.target.checked)}
                />
                Attach Trackable Redeemable Coupon
              </label>

              {attachCoupon && (
                <div className="grid sm:grid-cols-4 gap-2.5">
                  <input
                    type="text"
                    required
                    value={couponCode}
                    onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                    placeholder="CODE"
                    className="rounded-lg border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 text-xs font-mono-code"
                  />
                  <select
                    value={discountType}
                    onChange={(e) => setDiscountType(e.target.value as DiscountType)}
                    className="rounded-lg border border-[#DFD3C3] bg-[#FAF7F2] px-2.5 py-2 text-xs"
                  >
                    {DISCOUNT_TYPES.map((dt) => (
                      <option key={dt} value={dt}>
                        {dt.replace('_', ' ')}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={0}
                    value={discountValue}
                    onChange={(e) => setDiscountValue(Number(e.target.value))}
                    className="rounded-lg border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 text-xs font-mono-code"
                  />
                  <input
                    type="text"
                    value={couponDesc}
                    onChange={(e) => setCouponDesc(e.target.value)}
                    placeholder="Offer text"
                    className="rounded-lg border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 text-xs"
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <div className="flex items-center gap-3 text-xs">
                <select
                  value={launchMode}
                  onChange={(e) => setLaunchMode(e.target.value as typeof launchMode)}
                  className="rounded-xl border border-[#DFD3C3] bg-white px-3 py-2 font-semibold"
                >
                  <option value="now">Send Immediately</option>
                  <option value="schedule">Schedule Later</option>
                  <option value="draft">Save Draft</option>
                </select>
                {launchMode === 'schedule' && (
                  <input
                    type="datetime-local"
                    required
                    value={scheduledAt}
                    onChange={(e) => setScheduledAt(e.target.value)}
                    className="rounded-xl border border-[#DFD3C3] bg-white px-3 py-2"
                  />
                )}
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 rounded-xl bg-[#2C1E16] px-5 py-2.5 text-sm font-semibold text-[#FAF7F2] hover:bg-[#3F2C21]"
              >
                <Send className="h-4 w-4" />
                {submitting ? 'Submitting...' : 'Launch Campaign'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Message Logs & Sandbox Webhook Simulator Modal */}
      {inspectCampaign && (
        <div className="fixed inset-0 z-50 bg-black/40 flex justify-end">
          <div className="w-full max-w-xl bg-[#FFFDF9] h-full overflow-y-auto p-6 space-y-5 border-l border-[#E8DFD3] shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-xl font-bold">{inspectCampaign.campaign.name}</h2>
                <div className="text-xs text-[#7B6859]">
                  Status: {inspectCampaign.campaign.status} · Mode: {waStatus.providerMode}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectCampaign(null)}
                className="rounded-lg p-1.5 text-[#7B6859] hover:bg-[#F3ECE2]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {inspectCampaign.messageLogs.length === 0 ? (
              <div className="text-sm text-[#7B6859]">No message dispatch logs recorded yet.</div>
            ) : (
              <div className="space-y-2.5">
                {inspectCampaign.messageLogs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded-xl border border-[#EFE7DB] bg-white p-3.5 text-xs space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="font-semibold text-[#241913]">
                          {log.customerName || 'Guest'}
                        </span>{' '}
                        <span className="font-mono-code text-[#7B6859]">{log.phoneE164}</span>
                      </div>
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#F6EFE6] px-2.5 py-0.5 font-semibold capitalize">
                        <CheckCircle2 className="h-3 w-3 text-[#B45309]" />
                        {log.status.replace('_', ' ')}
                      </span>
                    </div>
                    {log.errorMessage && (
                      <div className="text-red-700">{log.errorMessage}</div>
                    )}
                    {waStatus.providerMode === 'mock' && log.providerMessageId && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() => void simulateWebhook('delivered', { messageLogId: log.id })}
                          className="rounded-lg border border-[#DFD3C3] bg-[#FAF7F2] px-2 py-1 text-[11px] font-medium hover:bg-[#EFE7DB]"
                        >
                          Simulate Delivered
                        </button>
                        <button
                          type="button"
                          onClick={() => void simulateWebhook('read', { messageLogId: log.id })}
                          className="rounded-lg border border-[#DFD3C3] bg-[#FAF7F2] px-2 py-1 text-[11px] font-medium hover:bg-[#EFE7DB]"
                        >
                          Simulate Read
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void simulateWebhook('stop_reply', { phoneE164: log.phoneE164 })
                          }
                          className="rounded-lg border border-red-200 bg-red-50 px-2 py-1 text-[11px] font-medium text-red-800 hover:bg-red-100"
                        >
                          Simulate STOP Opt-Out
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
