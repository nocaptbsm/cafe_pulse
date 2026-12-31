export const CAFE_TYPES = [
  'specialty_coffee',
  'bakery_cafe',
  'casual_dining',
  'quick_service',
  'roastery',
  'other',
] as const;

export type CafeType = (typeof CAFE_TYPES)[number];

export const RESTAURANT_ROLES = ['owner', 'manager', 'staff'] as const;
export type RestaurantRole = (typeof RESTAURANT_ROLES)[number];

export const DATASET_TYPES = ['basic_customers', 'detailed_transactions'] as const;
export type DatasetType = (typeof DATASET_TYPES)[number];

export const ANALYTICS_SCOPES = ['none', 'basic_only', 'transactions', 'full_items'] as const;
export type AnalyticsScope = (typeof ANALYTICS_SCOPES)[number];

export const CONSENT_STATUSES = ['opted_in', 'pending', 'opted_out'] as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

export const SUBSCRIPTION_TIERS = ['starter', 'growth', 'premium'] as const;
export type SubscriptionTier = (typeof SUBSCRIPTION_TIERS)[number];

export interface RfmThresholdConfig {
  recencyDays: [number, number, number, number];
  frequencyMin: [number, number, number, number];
  monetaryMin: [number, number, number, number];
  inactivityWinbackDays: number;
}

export const DEFAULT_RFM_CONFIG_BY_CAFE_TYPE: Record<CafeType, RfmThresholdConfig> = {
  specialty_coffee: {
    recencyDays: [7, 14, 30, 60],
    frequencyMin: [12, 6, 3, 2],
    monetaryMin: [5000, 2500, 1000, 400],
    inactivityWinbackDays: 21,
  },
  bakery_cafe: {
    recencyDays: [10, 21, 45, 75],
    frequencyMin: [10, 5, 3, 2],
    monetaryMin: [4500, 2000, 900, 350],
    inactivityWinbackDays: 30,
  },
  casual_dining: {
    recencyDays: [14, 30, 60, 90],
    frequencyMin: [8, 4, 2, 1],
    monetaryMin: [8000, 4000, 2000, 800],
    inactivityWinbackDays: 45,
  },
  quick_service: {
    recencyDays: [7, 14, 28, 56],
    frequencyMin: [14, 7, 4, 2],
    monetaryMin: [3500, 1800, 800, 300],
    inactivityWinbackDays: 21,
  },
  roastery: {
    recencyDays: [14, 30, 60, 120],
    frequencyMin: [6, 4, 2, 1],
    monetaryMin: [6000, 3000, 1500, 700],
    inactivityWinbackDays: 45,
  },
  other: {
    recencyDays: [10, 21, 45, 90],
    frequencyMin: [10, 5, 3, 2],
    monetaryMin: [5000, 2500, 1000, 400],
    inactivityWinbackDays: 30,
  },
};

export const SYSTEM_SEGMENT_PRESETS = [
  {
    key: 'champions',
    name: 'Champions',
    description: 'Recent visits, high frequency, and strong spending.',
    suggestedStrategy: 'Exclusive perks, early tasting invites, and VIP appreciation.',
  },
  {
    key: 'potential_loyalists',
    name: 'Potential Loyalists',
    description: 'Promising repeat visitors who are building a habit.',
    suggestedStrategy: 'Encourage their next visit with a light combo or loyalty nudge.',
  },
  {
    key: 'at_risk',
    name: 'At-Risk Customers',
    description: 'Previously active guests whose visit cadence is slipping.',
    suggestedStrategy: 'Personalised comeback offer before they churn completely.',
  },
  {
    key: 'one_time',
    name: 'One-Time Visitors',
    description: 'Guests with a single recorded purchase.',
    suggestedStrategy: 'Second-visit bounce-back incentive within 7–14 days.',
  },
  {
    key: 'lost_dormant',
    name: 'Lost or Dormant',
    description: 'Long gap since last recorded visit.',
    suggestedStrategy: 'Carefully targeted win-back campaign with clear opt-out.',
  },
] as const;

export const STANDARD_IMPORT_FIELDS = [
  'customer_id',
  'customer_name',
  'phone_number',
  'email',
  'birthday',
  'order_id',
  'order_date',
  'order_amount',
  'items',
  'quantity',
  'coupon_code',
] as const;

export type StandardImportField = (typeof STANDARD_IMPORT_FIELDS)[number];

export const WHATSAPP_PROVIDER_MODES = ['mock', 'meta_cloud'] as const;
export type WhatsAppProviderMode = (typeof WHATSAPP_PROVIDER_MODES)[number];

export const DISCOUNT_TYPES = ['percentage', 'fixed_amount', 'free_item'] as const;
export type DiscountType = (typeof DISCOUNT_TYPES)[number];

export const TEMPLATE_VARIABLE_SOURCES = [
  'customer_first_name',
  'customer_full_name',
  'cafe_name',
  'coupon_code',
  'offer_summary',
  'static',
] as const;
export type TemplateVariableSource = (typeof TEMPLATE_VARIABLE_SOURCES)[number];

export const AUTOMATION_TRIGGER_TYPES = [
  'welcome',
  'birthday',
  'second_visit',
  'win_back',
  'loyalty_milestone',
  'high_value',
] as const;
export type AutomationTriggerType = (typeof AUTOMATION_TRIGGER_TYPES)[number];
