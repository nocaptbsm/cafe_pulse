import {
  AUTOMATION_TRIGGER_TYPES,
  type AutomationTriggerType,
} from '@cafepulse/shared/constants';
import { Play, Plus, Power, Workflow, X } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { PageSkeleton } from '../components/PageSkeleton';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  fetchWithCache,
  getCachedQueryData,
  invalidateRestaurantCache,
} from '../lib/cache';

interface AutomationRuleItem {
  id: string;
  name: string;
  triggerType: AutomationTriggerType;
  isActive: boolean;
  config: Record<string, unknown>;
  templateId: string | null;
  templateName: string | null;
  couponCode: string | null;
  stats: {
    sent: number;
    skippedCooldown: number;
    skippedConsent: number;
    failed: number;
  };
}

interface ExecutionItem {
  id: string;
  ruleName: string;
  triggerType: string;
  customerName: string | null;
  phoneE164: string;
  status: string;
  reason: string | null;
  executedAt: string;
}

interface TemplateOption {
  id: string;
  name: string;
}

const TRIGGER_LABELS: Record<AutomationTriggerType, { title: string; desc: string }> = {
  welcome: { title: 'Welcome Flow', desc: 'Greet newly added opted-in guests' },
  birthday: { title: 'Birthday Treat', desc: 'Send celebration perk on guest birthday' },
  second_visit: { title: 'Second Visit Nudge', desc: 'Encourage 1-time visitors to return' },
  win_back: { title: 'Win-Back Inactive', desc: 'Re-engage guests past inactivity window' },
  loyalty_milestone: { title: 'Loyalty Milestone', desc: 'Reward guests reaching N orders' },
  high_value: { title: 'High-Value VIP', desc: 'Celebrate guests crossing spend threshold' },
};

export function AutomationsPage() {
  const { activeRestaurant, token } = useAuth();
  const restaurantId = activeRestaurant?.id;
  const cachedAuto = restaurantId
    ? getCachedQueryData<{ rules: AutomationRuleItem[]; recentExecutions: ExecutionItem[] }>(
        `r:${restaurantId}:automations`,
      )?.data
    : undefined;
  const cachedTpls = restaurantId
    ? getCachedQueryData<{ templates: TemplateOption[] }>(
        `r:${restaurantId}:whatsapp-templates`,
      )?.data.templates
    : undefined;

  const [rules, setRules] = useState<AutomationRuleItem[]>(() => cachedAuto?.rules ?? []);
  const [executions, setExecutions] = useState<ExecutionItem[]>(
    () => cachedAuto?.recentExecutions ?? [],
  );
  const [templates, setTemplates] = useState<TemplateOption[]>(() => cachedTpls ?? []);
  const [loading, setLoading] = useState(() => !cachedAuto);
  const [running, setRunning] = useState(false);
  const [showCreate, setShowCreate] = useState(false);

  const [name, setName] = useState('');
  const [triggerType, setTriggerType] = useState<AutomationTriggerType>('win_back');
  const [templateId, setTemplateId] = useState('');
  const [thresholdValue, setThresholdValue] = useState(21);
  const [attachCoupon, setAttachCoupon] = useState(false);
  const [couponCode, setCouponCode] = useState('MISSYOU15');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(
    async (force = false) => {
      if (!activeRestaurant || !token) return;
      const rid = activeRestaurant.id;
      if (!getCachedQueryData(`r:${rid}:automations`)) setLoading(true);
      try {
        const [autoRes, tplRes] = await Promise.all([
          fetchWithCache(
            `r:${rid}:automations`,
            () =>
              apiRequest<{ rules: AutomationRuleItem[]; recentExecutions: ExecutionItem[] }>(
                `/api/v1/restaurants/${rid}/automations`,
                { token },
              ),
            { force, staleTimeMs: 30_000 },
          ),
          fetchWithCache(
            `r:${rid}:whatsapp-templates`,
            () =>
              apiRequest<{ templates: TemplateOption[] }>(
                `/api/v1/restaurants/${rid}/whatsapp/templates`,
                { token },
              ),
            { force, staleTimeMs: 60_000 },
          ),
        ]);
        setRules(autoRes.rules);
        setExecutions(autoRes.recentExecutions);
        setTemplates(tplRes.templates);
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

  async function handleCreateRule(e: React.FormEvent) {
    e.preventDefault();
    if (!activeRestaurant || !token) return;
    setError(null);

    const config: Record<string, number> = {};
    if (triggerType === 'win_back') config.inactivityDays = Number(thresholdValue);
    if (triggerType === 'loyalty_milestone') config.targetOrders = Number(thresholdValue);
    if (triggerType === 'high_value') config.targetSpend = Number(thresholdValue);
    if (triggerType === 'welcome') config.lookbackDays = Number(thresholdValue);
    if (triggerType === 'second_visit') config.minDaysAfterFirstOrder = Number(thresholdValue);

    try {
      await apiRequest(`/api/v1/restaurants/${activeRestaurant.id}/automations`, {
        method: 'POST',
        token,
        body: {
          name,
          triggerType,
          templateId,
          isActive: true,
          config,
          ...(attachCoupon
            ? {
                coupon: {
                  code: couponCode,
                  discountType: 'percentage',
                  discountValue: 15,
                  description: 'Automated retention offer',
                  isSingleUsePerCustomer: true,
                },
              }
            : {}),
        },
      });
      setShowCreate(false);
      setName('');
      setStatusMsg('Automation rule created.');
      invalidateRestaurantCache(activeRestaurant.id);
      await loadData(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create automation');
    }
  }

  async function handleToggleActive(rule: AutomationRuleItem) {
    if (!activeRestaurant || !token) return;
    await apiRequest(`/api/v1/restaurants/${activeRestaurant.id}/automations/${rule.id}`, {
      method: 'PATCH',
      token,
      body: { isActive: !rule.isActive },
    });
    invalidateRestaurantCache(activeRestaurant.id);
    await loadData(true);
  }

  async function handleRunNow() {
    if (!activeRestaurant || !token) return;
    setRunning(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{
        rulesEvaluated: number;
        triggeredCount: number;
        skippedCooldownCount: number;
      }>(`/api/v1/restaurants/${activeRestaurant.id}/automations/run`, {
        method: 'POST',
        token,
      });
      setStatusMsg(
        `Evaluated ${res.rulesEvaluated} active rules: ${res.triggeredCount} queued/sent, ${res.skippedCooldownCount} protected by cooldown cap.`,
      );
      invalidateRestaurantCache(activeRestaurant.id);
      await loadData(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to evaluate automations');
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold text-[#241913]">Automation Engine</h1>
          <p className="text-sm text-[#6D5B4C] mt-1">
            Always-on lifecycle triggers with idempotency keys, consent verification, and
            cross-rule cooldown protection.
          </p>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            disabled={running || rules.length === 0}
            onClick={() => void handleRunNow()}
            className="inline-flex items-center gap-2 rounded-xl border border-[#DFD3C3] bg-white px-4 py-2.5 text-sm font-semibold text-[#241913] hover:bg-[#FAF7F2] disabled:opacity-50"
          >
            <Play className="h-4 w-4 text-[#B45309]" />
            {running ? 'Running...' : 'Evaluate & Run Now'}
          </button>
          <button
            type="button"
            disabled={templates.length === 0}
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#2C1E16] px-4 py-2.5 text-sm font-semibold text-[#FAF7F2] hover:bg-[#3F2C21] disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            New Rule
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {statusMsg}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      {loading ? (
        <PageSkeleton cards={0} rows={4} />
      ) : rules.length === 0 ? (
        <div className="rounded-2xl border border-[#E8DFD3] bg-white p-10 text-center space-y-2">
          <Workflow className="h-8 w-8 text-[#B45309] mx-auto" />
          <div className="font-display text-lg font-bold">No automation rules configured</div>
          <p className="text-sm text-[#6D5B4C] max-w-md mx-auto">
            Create Welcome, Birthday, Win-Back, or Loyalty Milestone rules using your approved
            WhatsApp templates.
          </p>
        </div>
      ) : (
        <div className="grid md:grid-cols-2 gap-4">
          {rules.map((rule) => (
            <div
              key={rule.id}
              className="rounded-2xl border border-[#E8DFD3] bg-white p-5 space-y-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="rounded-full bg-[#EFE6D8] px-2.5 py-0.5 text-[10px] font-semibold uppercase text-[#7A5E48]">
                    {rule.triggerType.replace('_', ' ')}
                  </span>
                  <h2 className="font-display text-lg font-bold mt-1.5">{rule.name}</h2>
                  <div className="text-xs text-[#6D5B4C]">
                    Template: <span className="font-mono-code">{rule.templateName}</span>
                    {rule.couponCode ? ` · Coupon: ${rule.couponCode}` : ''}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void handleToggleActive(rule)}
                  className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold ${
                    rule.isActive
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-stone-100 text-stone-600'
                  }`}
                >
                  <Power className="h-3 w-3" />
                  {rule.isActive ? 'Active' : 'Paused'}
                </button>
              </div>

              <div className="grid grid-cols-4 gap-2 pt-2 border-t border-[#EFE7DB] text-center text-xs">
                <div>
                  <div className="font-mono-code font-bold">{rule.stats.sent}</div>
                  <div className="text-[10px] text-[#7B6859]">Sent</div>
                </div>
                <div>
                  <div className="font-mono-code font-bold">{rule.stats.skippedCooldown}</div>
                  <div className="text-[10px] text-[#7B6859]">Cooldown</div>
                </div>
                <div>
                  <div className="font-mono-code font-bold">{rule.stats.skippedConsent}</div>
                  <div className="text-[10px] text-[#7B6859]">Opted Out</div>
                </div>
                <div>
                  <div className="font-mono-code font-bold">{rule.stats.failed}</div>
                  <div className="text-[10px] text-[#7B6859]">Failed</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {executions.length > 0 && (
        <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-4">
          <h2 className="font-display text-lg font-bold">Recent Execution Audit Trail</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-[#7B6859] text-left border-b border-[#EFE7DB]">
                <tr>
                  <th className="py-2 pr-4">Rule</th>
                  <th className="py-2 pr-4">Guest</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">Note</th>
                  <th className="py-2">Executed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE7DB]">
                {executions.map((ex) => (
                  <tr key={ex.id}>
                    <td className="py-2.5 pr-4 font-semibold">{ex.ruleName}</td>
                    <td className="py-2.5 pr-4">
                      {ex.customerName || 'Guest'}{' '}
                      <span className="font-mono-code text-[#7B6859]">{ex.phoneE164}</span>
                    </td>
                    <td className="py-2.5 pr-4">
                      <span className="rounded-full bg-[#F6EFE6] px-2 py-0.5 font-semibold">
                        {ex.status}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4 text-[#6D5B4C]">{ex.reason ?? '—'}</td>
                    <td className="py-2.5 text-[#7B6859]">
                      {new Date(ex.executedAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleCreateRule(e)}
            className="w-full max-w-lg rounded-3xl border border-[#E8DFD3] bg-[#FFFDF9] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-bold">New Automation Rule</h2>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-lg p-1.5 text-[#7B6859] hover:bg-[#F3ECE2]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#5C4B3E] mb-1">Rule Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="21-Day Win-Back Coffee Offer"
                className="w-full rounded-xl border border-[#DFD3C3] bg-white px-3.5 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#5C4B3E] mb-1">Trigger</label>
              <select
                value={triggerType}
                onChange={(e) => {
                  const val = e.target.value as AutomationTriggerType;
                  setTriggerType(val);
                  if (val === 'win_back') setThresholdValue(21);
                  else if (val === 'loyalty_milestone') setThresholdValue(5);
                  else if (val === 'high_value') setThresholdValue(5000);
                  else if (val === 'welcome') setThresholdValue(7);
                  else if (val === 'second_visit') setThresholdValue(3);
                }}
                className="w-full rounded-xl border border-[#DFD3C3] bg-white px-3.5 py-2 text-sm"
              >
                {AUTOMATION_TRIGGER_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {TRIGGER_LABELS[t].title} — {TRIGGER_LABELS[t].desc}
                  </option>
                ))}
              </select>
            </div>

            {triggerType !== 'birthday' && (
              <div>
                <label className="block text-xs font-semibold text-[#5C4B3E] mb-1">
                  {triggerType === 'win_back'
                    ? 'Inactivity Days Threshold'
                    : triggerType === 'loyalty_milestone'
                      ? 'Minimum Orders Milestone'
                      : triggerType === 'high_value'
                        ? 'Minimum Total Spend'
                        : triggerType === 'welcome'
                          ? 'Lookback Window (days)'
                          : 'Days After First Order'}
                </label>
                <input
                  type="number"
                  min={1}
                  value={thresholdValue}
                  onChange={(e) => setThresholdValue(Number(e.target.value))}
                  className="w-full rounded-xl border border-[#DFD3C3] bg-white px-3.5 py-2 text-sm font-mono-code"
                />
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
                    {t.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={attachCoupon}
                  onChange={(e) => setAttachCoupon(e.target.checked)}
                />
                Attach Automated Offer Coupon
              </label>
              {attachCoupon && (
                <input
                  type="text"
                  required
                  value={couponCode}
                  onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                  placeholder="MISSYOU15"
                  className="w-full rounded-xl border border-[#DFD3C3] bg-white px-3.5 py-2 text-xs font-mono-code"
                />
              )}
            </div>

            <button
              type="submit"
              className="w-full rounded-xl bg-[#2C1E16] px-4 py-2.5 text-sm font-semibold text-[#FAF7F2] hover:bg-[#3F2C21]"
            >
              Save Automation Rule
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
