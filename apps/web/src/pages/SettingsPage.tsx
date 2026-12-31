import {
  RESTAURANT_ROLES,
  type RestaurantRole,
  type RfmThresholdConfig,
  type WhatsAppProviderMode,
} from '@cafepulse/shared/constants';
import { MessageSquare, Shield, Trash2, UserPlus } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { PageSkeleton } from '../components/PageSkeleton';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  fetchWithCache,
  getCachedQueryData,
  invalidateRestaurantCache,
} from '../lib/cache';

interface RestaurantDetails {
  id: string;
  name: string;
  cafeType: string;
  defaultCountryCode: string;
  currencyCode: string;
  timezone: string;
  messagingCooldownHours: number;
  rfmConfig: RfmThresholdConfig;
  role: RestaurantRole;
}

interface MemberItem {
  id: string;
  userId: string;
  role: RestaurantRole;
  email: string;
  fullName: string | null;
  createdAt: string;
}

interface WhatsAppAccountState {
  providerMode: WhatsAppProviderMode;
  wabaId?: string | null;
  phoneNumberId?: string | null;
  displayPhoneNumber?: string | null;
  connectionStatus: string;
  hasAccessToken?: boolean;
}

interface TemplateItem {
  id: string;
  name: string;
  category: string;
  status: string;
  bodyText: string;
}

export function SettingsPage() {
  const { activeRestaurant, token, refreshProfile } = useAuth();
  const [activeTab, setActiveTab] = useState<'workspace' | 'whatsapp'>('workspace');

  const restaurantId = activeRestaurant?.id;
  const cachedRest = restaurantId
    ? getCachedQueryData<{ restaurant: RestaurantDetails }>(`r:${restaurantId}:settings`)?.data
        .restaurant
    : undefined;
  const cachedMembers = restaurantId
    ? getCachedQueryData<{ members: MemberItem[] }>(`r:${restaurantId}:members`)?.data.members
    : undefined;
  const cachedWa = restaurantId
    ? getCachedQueryData<{ whatsapp: WhatsAppAccountState }>(`r:${restaurantId}:whatsapp`)?.data
        .whatsapp
    : undefined;
  const cachedTpls = restaurantId
    ? getCachedQueryData<{ templates: TemplateItem[] }>(`r:${restaurantId}:whatsapp-templates`)
        ?.data.templates
    : undefined;

  const [details, setDetails] = useState<RestaurantDetails | null>(() => cachedRest ?? null);
  const [members, setMembers] = useState<MemberItem[]>(() => cachedMembers ?? []);
  const [name, setName] = useState(() => cachedRest?.name ?? '');
  const [cooldown, setCooldown] = useState(() => cachedRest?.messagingCooldownHours ?? 72);
  const [winbackDays, setWinbackDays] = useState(
    () => cachedRest?.rfmConfig.inactivityWinbackDays ?? 21,
  );
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<RestaurantRole>('staff');

  const [waAccount, setWaAccount] = useState<WhatsAppAccountState>(
    () =>
      cachedWa ?? {
        providerMode: 'mock',
        connectionStatus: 'not_configured',
      },
  );
  const [waMode, setWaMode] = useState<WhatsAppProviderMode>(
    () => cachedWa?.providerMode ?? 'mock',
  );
  const [wabaId, setWabaId] = useState(() => cachedWa?.wabaId ?? '');
  const [phoneNumberId, setPhoneNumberId] = useState(() => cachedWa?.phoneNumberId ?? '');
  const [accessToken, setAccessToken] = useState('');
  const [verifyToken, setVerifyToken] = useState('');
  const [templates, setTemplates] = useState<TemplateItem[]>(() => cachedTpls ?? []);
  const [tplName, setTplName] = useState('');
  const [tplBody, setTplBody] = useState(
    'Hey {{1}}! Enjoy a fresh coffee at {{2}} with code {{3}}.',
  );
  const [testTemplateId, setTestTemplateId] = useState(() => cachedTpls?.[0]?.id ?? '');
  const [testPhone, setTestPhone] = useState('');

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSettings = useCallback(
    async (force = false) => {
      if (!activeRestaurant || !token) return;
      const rid = activeRestaurant.id;
      const [restRes, memRes, waRes, tplRes] = await Promise.all([
        fetchWithCache(
          `r:${rid}:settings`,
          () =>
            apiRequest<{ restaurant: RestaurantDetails }>(`/api/v1/restaurants/${rid}`, {
              token,
            }),
          { force, staleTimeMs: 30_000 },
        ),
        fetchWithCache(
          `r:${rid}:members`,
          () =>
            apiRequest<{ members: MemberItem[] }>(`/api/v1/restaurants/${rid}/members`, {
              token,
            }),
          { force, staleTimeMs: 30_000 },
        ),
        fetchWithCache(
          `r:${rid}:whatsapp`,
          () =>
            apiRequest<{ whatsapp: WhatsAppAccountState }>(
              `/api/v1/restaurants/${rid}/whatsapp`,
              { token },
            ),
          { force, staleTimeMs: 60_000 },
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
      ]);
      setDetails(restRes.restaurant);
      setName(restRes.restaurant.name);
      setCooldown(restRes.restaurant.messagingCooldownHours);
      setWinbackDays(restRes.restaurant.rfmConfig.inactivityWinbackDays);
      setMembers(memRes.members);

      setWaAccount(waRes.whatsapp);
      setWaMode(waRes.whatsapp.providerMode);
      setWabaId(waRes.whatsapp.wabaId ?? '');
      setPhoneNumberId(waRes.whatsapp.phoneNumberId ?? '');

      setTemplates(tplRes.templates);
      if (tplRes.templates.length > 0 && !testTemplateId) {
        setTestTemplateId(tplRes.templates[0]!.id);
      }
    },
    [activeRestaurant, token, testTemplateId],
  );

  useEffect(() => {
    setError(null);
    loadSettings().catch((err) => {
      setError(err instanceof Error ? err.message : 'Failed to load workspace settings');
    });
  }, [loadSettings]);

  const canManage = details?.role === 'owner' || details?.role === 'manager';

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!details || !token) return;
    setError(null);
    setStatusMessage(null);
    try {
      await apiRequest(`/api/v1/restaurants/${details.id}`, {
        method: 'PATCH',
        token,
        body: {
          name,
          messagingCooldownHours: Number(cooldown),
          rfmConfig: {
            ...details.rfmConfig,
            inactivityWinbackDays: Number(winbackDays),
          },
        },
      });
      invalidateRestaurantCache(details.id);
      await Promise.all([loadSettings(true), refreshProfile(token)]);
      setStatusMessage('Workspace settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings');
    }
  }

  async function handleInviteMember(e: React.FormEvent) {
    e.preventDefault();
    if (!details || !token) return;
    setError(null);
    setStatusMessage(null);
    try {
      await apiRequest(`/api/v1/restaurants/${details.id}/members`, {
        method: 'POST',
        token,
        body: { email: inviteEmail, role: inviteRole },
      });
      setInviteEmail('');
      invalidateRestaurantCache(details.id);
      await loadSettings(true);
      setStatusMessage('Team member added to workspace.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add member');
    }
  }

  async function handleRemoveMember(memberId: string) {
    if (!details || !token) return;
    setError(null);
    setStatusMessage(null);
    try {
      await apiRequest(`/api/v1/restaurants/${details.id}/members/${memberId}`, {
        method: 'DELETE',
        token,
      });
      invalidateRestaurantCache(details.id);
      await loadSettings(true);
      setStatusMessage('Member removed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove member');
    }
  }

  async function handleRetentionCleanup() {
    if (!details || !token) return;
    setError(null);
    setStatusMessage(null);
    try {
      const res = await apiRequest<{ purgedRowCount: number }>(
        `/api/v1/restaurants/${details.id}/imports/cleanup-retention`,
        {
          method: 'POST',
          token,
          body: { retentionDays: 90 },
        },
      );
      setStatusMessage(
        `Retention cleanup completed: ${res.purgedRowCount} staged import rows older than 90 days purged.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retention cleanup failed');
    }
  }

  async function handleSaveWhatsApp(e: React.FormEvent) {
    e.preventDefault();
    if (!details || !token) return;
    setError(null);
    setStatusMessage(null);
    try {
      await apiRequest(`/api/v1/restaurants/${details.id}/whatsapp`, {
        method: 'PUT',
        token,
        body: {
          providerMode: waMode,
          wabaId: wabaId || null,
          phoneNumberId: phoneNumberId || null,
          ...(accessToken.trim() ? { accessToken: accessToken.trim() } : {}),
          ...(verifyToken.trim() ? { webhookVerifyToken: verifyToken.trim() } : {}),
        },
      });
      setAccessToken('');
      invalidateRestaurantCache(details.id);
      await loadSettings(true);
      setStatusMessage(
        waMode === 'mock'
          ? 'WhatsApp Sandbox connected and default approved templates seeded.'
          : 'Meta WhatsApp Cloud API verified and connected.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save WhatsApp setup');
    }
  }

  async function handleCreateTemplate(e: React.FormEvent) {
    e.preventDefault();
    if (!details || !token) return;
    setError(null);
    setStatusMessage(null);
    try {
      await apiRequest(`/api/v1/restaurants/${details.id}/whatsapp/templates`, {
        method: 'POST',
        token,
        body: {
          name: tplName,
          bodyText: tplBody,
          category: 'MARKETING',
        },
      });
      setTplName('');
      invalidateRestaurantCache(details.id);
      await loadSettings(true);
      setStatusMessage('WhatsApp template created.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create template');
    }
  }

  async function handleTestSend(e: React.FormEvent) {
    e.preventDefault();
    if (!details || !token || !testTemplateId) return;
    setError(null);
    setStatusMessage(null);
    try {
      const res = await apiRequest<{ providerMessageId: string; toPhoneE164: string }>(
        `/api/v1/restaurants/${details.id}/whatsapp/test-send`,
        {
          method: 'POST',
          token,
          body: {
            templateId: testTemplateId,
            phoneNumber: testPhone,
            variables: { '1': 'Guest', '2': details.name, '3': 'TEST20' },
          },
        },
      );
      setStatusMessage(`Test message accepted for ${res.toPhoneE164} (${res.providerMessageId}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Test send failed');
    }
  }

  if (!details) {
    return <PageSkeleton cards={2} rows={4} />;
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold text-[#241913]">Workspace Settings</h1>
          <p className="text-sm text-[#6D5B4C] mt-1">
            Configure cafe preferences, team roles, and WhatsApp Cloud API or Sandbox messaging.
          </p>
        </div>

        <div className="inline-flex rounded-xl bg-[#EFE6D8] p-1">
          <button
            type="button"
            onClick={() => setActiveTab('workspace')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold ${
              activeTab === 'workspace' ? 'bg-white text-[#241913] shadow-sm' : 'text-[#6D5B4C]'
            }`}
          >
            Cafe &amp; Team
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('whatsapp')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold flex items-center gap-1.5 ${
              activeTab === 'whatsapp' ? 'bg-white text-[#241913] shadow-sm' : 'text-[#6D5B4C]'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            WhatsApp &amp; Templates
          </button>
        </div>
      </div>

      {statusMessage && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {statusMessage}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      {activeTab === 'whatsapp' ? (
        <div className="grid lg:grid-cols-2 gap-6">
          <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">WhatsApp Connection</h2>
              <span className="rounded-full bg-[#F6EFE6] px-2.5 py-0.5 text-xs font-semibold capitalize">
                {waAccount.connectionStatus.replace('_', ' ')}
              </span>
            </div>

            <form onSubmit={(e) => void handleSaveWhatsApp(e)} className="space-y-3.5">
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setWaMode('mock')}
                  className={`rounded-xl border p-3 text-left text-xs ${
                    waMode === 'mock'
                      ? 'border-[#B45309] bg-[#FDF6ED] ring-1 ring-[#B45309]'
                      : 'border-[#E5DACB]'
                  }`}
                >
                  <div className="font-semibold">Sandbox (Mock)</div>
                  <div className="text-[#7B6859] mt-0.5">Instant local dev &amp; webhook simulation</div>
                </button>
                <button
                  type="button"
                  onClick={() => setWaMode('meta_cloud')}
                  className={`rounded-xl border p-3 text-left text-xs ${
                    waMode === 'meta_cloud'
                      ? 'border-[#B45309] bg-[#FDF6ED] ring-1 ring-[#B45309]'
                      : 'border-[#E5DACB]'
                  }`}
                >
                  <div className="font-semibold">Meta Cloud API</div>
                  <div className="text-[#7B6859] mt-0.5">Production WhatsApp Business Platform</div>
                </button>
              </div>

              {waMode === 'meta_cloud' && (
                <div className="space-y-3">
                  <input
                    type="text"
                    value={wabaId}
                    onChange={(e) => setWabaId(e.target.value)}
                    placeholder="WhatsApp Business Account ID (WABA ID)"
                    className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3.5 py-2 text-xs font-mono-code"
                  />
                  <input
                    type="text"
                    required
                    value={phoneNumberId}
                    onChange={(e) => setPhoneNumberId(e.target.value)}
                    placeholder="Phone Number ID"
                    className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3.5 py-2 text-xs font-mono-code"
                  />
                  <input
                    type="password"
                    required={!waAccount.hasAccessToken}
                    value={accessToken}
                    onChange={(e) => setAccessToken(e.target.value)}
                    placeholder={
                      waAccount.hasAccessToken
                        ? 'Permanent Access Token (stored encrypted — enter to rotate)'
                        : 'Permanent Meta System User Access Token'
                    }
                    className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3.5 py-2 text-xs font-mono-code"
                  />
                  <input
                    type="text"
                    value={verifyToken}
                    onChange={(e) => setVerifyToken(e.target.value)}
                    placeholder="Webhook Verify Token (for /api/v1/webhooks/whatsapp)"
                    className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3.5 py-2 text-xs font-mono-code"
                  />
                </div>
              )}

              {canManage && (
                <button
                  type="submit"
                  className="rounded-xl bg-[#2C1E16] px-4 py-2.5 text-sm font-semibold text-[#FAF7F2] hover:bg-[#3F2C21]"
                >
                  {waMode === 'mock' ? 'Connect Sandbox & Seed Templates' : 'Verify & Save Meta Account'}
                </button>
              )}
            </form>

            {waAccount.connectionStatus === 'connected' && templates.length > 0 && (
              <form onSubmit={(e) => void handleTestSend(e)} className="pt-4 border-t border-[#EFE7DB] space-y-2.5">
                <div className="text-xs font-semibold text-[#5C4B3E]">Quick Test Send</div>
                <div className="flex gap-2">
                  <select
                    value={testTemplateId}
                    onChange={(e) => setTestTemplateId(e.target.value)}
                    className="rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-2.5 py-2 text-xs"
                  >
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                    placeholder="9876543210"
                    className="flex-1 rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 text-xs font-mono-code"
                  />
                  <button
                    type="submit"
                    className="rounded-xl bg-[#B45309] px-3.5 py-2 text-xs font-semibold text-white"
                  >
                    Send Test
                  </button>
                </div>
              </form>
            )}
          </section>

          <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-4">
            <h2 className="font-display text-lg font-bold">Message Templates</h2>
            <div className="space-y-2.5 max-h-60 overflow-y-auto">
              {templates.map((tpl) => (
                <div
                  key={tpl.id}
                  className="rounded-xl border border-[#EFE7DB] bg-[#FAF7F2] p-3 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono-code font-bold">{tpl.name}</span>
                    <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold capitalize border border-[#DFD3C3]">
                      {tpl.status}
                    </span>
                  </div>
                  <div className="text-[#5C4B3E]">{tpl.bodyText}</div>
                </div>
              ))}
            </div>

            {canManage && (
              <form onSubmit={(e) => void handleCreateTemplate(e)} className="pt-3 border-t border-[#EFE7DB] space-y-2.5">
                <div className="text-xs font-semibold text-[#5C4B3E]">Add Template</div>
                <input
                  type="text"
                  required
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))}
                  placeholder="weekend_latte_offer"
                  className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 text-xs font-mono-code"
                />
                <textarea
                  rows={2}
                  required
                  value={tplBody}
                  onChange={(e) => setTplBody(e.target.value)}
                  className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-[#2C1E16] px-4 py-2 text-xs font-semibold text-[#FAF7F2]"
                >
                  Save Template
                </button>
              </form>
            )}
          </section>
        </div>
      ) : (
        <div className="grid lg:grid-cols-2 gap-6">
        <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6">
          <h2 className="font-display text-lg font-bold mb-4">Cafe Profile &amp; Thresholds</h2>
          <form onSubmit={(e) => void handleSaveSettings(e)} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-[#5C4B3E] mb-1.5">
                Cafe Name
              </label>
              <input
                type="text"
                disabled={!canManage}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3.5 py-2.5 text-sm disabled:opacity-60"
              />
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#5C4B3E] mb-1.5">
                  Promo Cooldown (hours)
                </label>
                <input
                  type="number"
                  min={1}
                  max={720}
                  disabled={!canManage}
                  value={cooldown}
                  onChange={(e) => setCooldown(Number(e.target.value))}
                  className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3.5 py-2.5 text-sm font-mono-code disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#5C4B3E] mb-1.5">
                  Win-Back Inactivity (days)
                </label>
                <input
                  type="number"
                  min={5}
                  max={365}
                  disabled={!canManage}
                  value={winbackDays}
                  onChange={(e) => setWinbackDays(Number(e.target.value))}
                  className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3.5 py-2.5 text-sm font-mono-code disabled:opacity-60"
                />
              </div>
            </div>

            {canManage ? (
              <button
                type="submit"
                className="rounded-xl bg-[#2C1E16] px-4 py-2.5 text-sm font-semibold text-[#FAF7F2] hover:bg-[#3F2C21] transition-colors"
              >
                Save Changes
              </button>
            ) : (
              <div className="flex items-center gap-2 text-xs text-[#7B6859]">
                <Shield className="h-3.5 w-3.5" />
                Only owners and managers can edit workspace configuration.
              </div>
            )}
          </form>

          {canManage && (
            <div className="mt-6 pt-5 border-t border-[#EFE7DB] flex items-center justify-between gap-3">
              <div className="text-xs text-[#6D5B4C]">
                <strong>Import Data Retention:</strong> Purge raw spreadsheet row payloads older
                than 90 days while keeping metrics.
              </div>
              <button
                type="button"
                onClick={() => void handleRetentionCleanup()}
                className="rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-1.5 text-xs font-semibold text-[#241913] hover:bg-[#EFE7DB] shrink-0"
              >
                Purge &gt;90d Rows
              </button>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-5">
          <div>
            <h2 className="font-display text-lg font-bold">Team Members</h2>
            <p className="text-xs text-[#7B6859] mt-0.5">
              Role-based access enforced by PostgreSQL Row Level Security.
            </p>
          </div>

          <div className="space-y-2.5">
            {members.map((member) => (
              <div
                key={member.id}
                className="flex items-center justify-between rounded-xl border border-[#EFE7DB] bg-[#FAF7F2] px-3.5 py-2.5"
              >
                <div>
                  <div className="text-sm font-semibold text-[#241913]">
                    {member.fullName || member.email}
                  </div>
                  <div className="text-xs text-[#7B6859]">{member.email}</div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-semibold capitalize border border-[#DFD3C3]">
                    {member.role}
                  </span>
                  {details.role === 'owner' && (
                    <button
                      type="button"
                      onClick={() => void handleRemoveMember(member.id)}
                      title="Remove member"
                      className="rounded-lg p-1.5 text-[#8C7766] hover:text-red-700 hover:bg-red-50 transition-colors"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {canManage && (
            <form onSubmit={(e) => void handleInviteMember(e)} className="pt-2 border-t border-[#EFE7DB] space-y-3">
              <div className="text-xs font-semibold text-[#5C4B3E] flex items-center gap-1.5">
                <UserPlus className="h-3.5 w-3.5" />
                Add Existing CafePulse User
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="manager@cafearoma.in"
                  className="flex-1 rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 text-sm"
                />
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as RestaurantRole)}
                  className="rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 text-sm capitalize"
                >
                  {RESTAURANT_ROLES.filter((r) => details.role === 'owner' || r !== 'owner').map(
                    (roleOption) => (
                      <option key={roleOption} value={roleOption}>
                        {roleOption}
                      </option>
                    ),
                  )}
                </select>
                <button
                  type="submit"
                  className="rounded-xl bg-[#B45309] px-4 py-2 text-sm font-semibold text-white hover:bg-[#92400E] transition-colors"
                >
                  Add
                </button>
              </div>
            </form>
          )}
        </section>
        </div>
      )}
    </div>
  );
}
