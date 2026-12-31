import { z } from 'zod';
import {
  AUTOMATION_TRIGGER_TYPES,
  CAFE_TYPES,
  CONSENT_STATUSES,
  DATASET_TYPES,
  DISCOUNT_TYPES,
  RESTAURANT_ROLES,
  STANDARD_IMPORT_FIELDS,
  SUBSCRIPTION_TIERS,
  TEMPLATE_VARIABLE_SOURCES,
  WHATSAPP_PROVIDER_MODES,
} from './constants.js';

export const registerSchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  fullName: z.string().trim().min(2, 'Full name is required').max(120),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(1, 'Password is required'),
});

export const rfmConfigSchema = z.object({
  recencyDays: z.tuple([
    z.number().positive(),
    z.number().positive(),
    z.number().positive(),
    z.number().positive(),
  ]),
  frequencyMin: z.tuple([
    z.number().positive(),
    z.number().positive(),
    z.number().positive(),
    z.number().positive(),
  ]),
  monetaryMin: z.tuple([
    z.number().positive(),
    z.number().positive(),
    z.number().positive(),
    z.number().positive(),
  ]),
  inactivityWinbackDays: z.number().int().min(5).max(365),
});

export const createRestaurantSchema = z.object({
  name: z.string().trim().min(2, 'Cafe name must be at least 2 characters').max(120),
  cafeType: z.enum(CAFE_TYPES).default('specialty_coffee'),
  defaultCountryCode: z
    .string()
    .trim()
    .regex(/^\+\d{1,4}$/, 'Use E.164 country prefix like +91')
    .default('+91'),
  currencyCode: z
    .string()
    .trim()
    .length(3, 'Use 3-letter ISO currency code')
    .transform((v) => v.toUpperCase())
    .default('INR'),
  timezone: z.string().trim().min(2).max(64).default('Asia/Kolkata'),
  messagingCooldownHours: z.number().int().min(1).max(720).default(72),
});

export const updateRestaurantSchema = createRestaurantSchema.partial().extend({
  rfmConfig: rfmConfigSchema.optional(),
});

export const addMemberSchema = z.object({
  email: z.string().trim().email(),
  role: z.enum(RESTAURANT_ROLES).default('staff'),
});

export const importColumnMappingSchema = z.record(
  z.enum(STANDARD_IMPORT_FIELDS),
  z.string().trim().min(1),
);

export const saveMappingProfileSchema = z.object({
  name: z.string().trim().min(2).max(80),
  datasetType: z.enum(DATASET_TYPES),
  columnMappings: importColumnMappingSchema,
  dateFormat: z.enum(['auto', 'DMY', 'MDY', 'YMD']).default('auto'),
});

export const confirmImportSchema = z.object({
  consentPosture: z.enum(['pending', 'opted_in']).default('pending'),
  consentSource: z.string().trim().max(200).optional(),
  saveMappingProfileName: z.string().trim().min(2).max(80).optional(),
});

export const recordConsentSchema = z.object({
  status: z.enum(['opted_in', 'opted_out']),
  source: z.string().trim().min(2).max(160),
  purpose: z.string().trim().min(2).max(160).default('whatsapp_promotional_campaigns'),
  evidenceNote: z.string().trim().max(300).optional(),
});

export const customerListQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  consentStatus: z.enum(CONSENT_STATUSES).optional(),
  segmentKey: z.string().trim().max(64).optional(),
  analyticsScope: z.enum(['basic_only', 'transactions']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const whatsappConfigSchema = z.object({
  providerMode: z.enum(WHATSAPP_PROVIDER_MODES),
  wabaId: z.string().trim().max(80).optional().nullable(),
  phoneNumberId: z.string().trim().max(80).optional().nullable(),
  displayPhoneNumber: z.string().trim().max(40).optional().nullable(),
  accessToken: z.string().trim().max(500).optional(),
  webhookVerifyToken: z.string().trim().max(120).optional(),
});

export const createTemplateSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2)
    .max(100)
    .regex(/^[a-z0-9_]+$/, 'Template name must use lowercase letters, digits, and underscores'),
  language: z.string().trim().min(2).max(12).default('en'),
  category: z.enum(['MARKETING', 'UTILITY']).default('MARKETING'),
  bodyText: z.string().trim().min(5).max(1024),
  status: z.enum(['draft', 'pending', 'approved', 'rejected']).optional(),
});

export const testSendSchema = z.object({
  templateId: z.string().uuid(),
  phoneNumber: z.string().trim().min(6).max(24),
  variables: z.record(z.string(), z.string()).default({}),
});

export const estimateAudienceSchema = z.object({
  segmentId: z.string().uuid().nullable().optional(),
});

export const templateVariableBindingSchema = z.object({
  source: z.enum(TEMPLATE_VARIABLE_SOURCES),
  staticValue: z.string().max(120).optional(),
});

export const attachedCouponInputSchema = z.object({
  code: z
    .string()
    .trim()
    .min(3)
    .max(32)
    .transform((v) => v.toUpperCase().replace(/[^A-Z0-9_-]/g, '')),
  discountType: z.enum(DISCOUNT_TYPES),
  discountValue: z.number().min(0).max(100000),
  description: z.string().trim().max(240).optional(),
  minOrderAmount: z.number().min(0).optional().nullable(),
  validUntil: z.string().datetime().optional().nullable(),
  maxRedemptions: z.number().int().positive().optional().nullable(),
  isSingleUsePerCustomer: z.boolean().default(true),
});

export const createCampaignSchema = z.object({
  name: z.string().trim().min(2).max(120),
  segmentId: z.string().uuid().nullable().optional(),
  templateId: z.string().uuid(),
  variableMapping: z.record(z.string(), templateVariableBindingSchema).default({}),
  launchMode: z.enum(['draft', 'now', 'schedule']).default('now'),
  scheduledAt: z.string().datetime().optional().nullable(),
  coupon: attachedCouponInputSchema.optional(),
});

export const lookupCouponSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .transform((v) => v.toUpperCase()),
  phoneNumber: z.string().trim().max(24).optional(),
});

export const redeemCouponSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .transform((v) => v.toUpperCase()),
  phoneNumber: z.string().trim().max(24).optional(),
  orderAmount: z.number().min(0).max(1000000).optional().nullable(),
  notes: z.string().trim().max(240).optional(),
});

export const simulateWebhookSchema = z.object({
  eventType: z.enum(['delivered', 'read', 'failed', 'stop_reply']),
  messageLogId: z.string().uuid().optional(),
  phoneE164: z.string().trim().optional(),
  errorMessage: z.string().trim().max(200).optional(),
});

export const automationConfigSchema = z.object({
  lookbackDays: z.number().int().min(1).max(90).optional(),
  daysBeforeBirthday: z.number().int().min(0).max(14).optional(),
  minDaysAfterFirstOrder: z.number().int().min(1).max(60).optional(),
  maxDaysAfterFirstOrder: z.number().int().min(2).max(180).optional(),
  inactivityDays: z.number().int().min(5).max(365).optional(),
  targetOrders: z.number().int().min(2).max(500).optional(),
  targetSpend: z.number().positive().max(10000000).optional(),
  variableMapping: z.record(z.string(), templateVariableBindingSchema).optional(),
});

export const createAutomationRuleSchema = z.object({
  name: z.string().trim().min(2).max(120),
  triggerType: z.enum(AUTOMATION_TRIGGER_TYPES),
  isActive: z.boolean().default(true),
  templateId: z.string().uuid(),
  couponId: z.string().uuid().nullable().optional(),
  coupon: attachedCouponInputSchema.optional(),
  config: automationConfigSchema.default({}),
});

export const updateAutomationRuleSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  isActive: z.boolean().optional(),
  templateId: z.string().uuid().optional(),
  couponId: z.string().uuid().nullable().optional(),
  config: automationConfigSchema.optional(),
});

export const dpdpEraseQuerySchema = z.object({
  mode: z.enum(['delete', 'anonymize']).default('delete'),
});

export const retentionCleanupSchema = z.object({
  retentionDays: z.number().int().min(7).max(3650).default(90),
});

export const updateSubscriptionTierSchema = z.object({
  subscriptionTier: z.enum(SUBSCRIPTION_TIERS),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type CreateRestaurantInput = z.infer<typeof createRestaurantSchema>;
export type UpdateRestaurantInput = z.infer<typeof updateRestaurantSchema>;
export type AddMemberInput = z.infer<typeof addMemberSchema>;
export type SaveMappingProfileInput = z.infer<typeof saveMappingProfileSchema>;
export type ConfirmImportInput = z.infer<typeof confirmImportSchema>;
export type RecordConsentInput = z.infer<typeof recordConsentSchema>;
export type WhatsAppConfigInput = z.infer<typeof whatsappConfigSchema>;
export type CreateCampaignInput = z.infer<typeof createCampaignSchema>;
