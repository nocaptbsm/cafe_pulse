import {
  createTemplateSchema,
  normalizePhoneNumber,
  simulateWebhookSchema,
  testSendSchema,
  whatsappConfigSchema,
  type RestaurantRole,
} from '@cafepulse/shared';
import { Router } from 'express';
import { withRlsContext } from '../db/pool.js';
import { encryptSecret, hashToken } from '../lib/crypto.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import {
  assertTenantRole,
  parseTenantRestaurantId,
  requireRestaurantMember,
} from '../middleware/tenant.js';
import {
  applyMetaWebhookPayload,
  recordCustomerOptOut,
  seedDefaultSandboxTemplates,
} from '../services/messageDispatcher.js';
import {
  extractTemplatePlaceholderIndices,
  getMessagingProvider,
} from '../services/messagingProvider.js';

export const whatsappRouter = Router({ mergeParams: true });

whatsappRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const restaurantId = parseTenantRestaurantId(req);
    const userId = req.authUser!.id;

    const payload = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        member_role: RestaurantRole | null;
        wa: {
          id: string;
          provider_mode: string;
          waba_id: string | null;
          phone_number_id: string | null;
          display_phone_number: string | null;
          has_access_token: boolean;
          has_webhook_verify_token: boolean;
          connection_status: string;
          last_verified_at: string | null;
        } | null;
      }>(
        `
        SELECT
          (
            SELECT role
            FROM public.restaurant_members
            WHERE restaurant_id = $1 AND user_id = $2
            LIMIT 1
          ) AS member_role,
          (
            SELECT json_build_object(
              'id', id,
              'provider_mode', provider_mode,
              'waba_id', waba_id,
              'phone_number_id', phone_number_id,
              'display_phone_number', display_phone_number,
              'has_access_token', (encrypted_access_token IS NOT NULL),
              'has_webhook_verify_token', (webhook_verify_token_hash IS NOT NULL),
              'connection_status', connection_status,
              'last_verified_at', last_verified_at
            )
            FROM public.whatsapp_accounts
            WHERE restaurant_id = $1
            LIMIT 1
          ) AS wa
        `,
        [restaurantId, userId],
      );

      const row = result.rows[0];
      assertTenantRole(row?.member_role);
      const account = row?.wa;
      return {
        whatsapp: account
          ? {
              id: account.id,
              providerMode: account.provider_mode,
              wabaId: account.waba_id,
              phoneNumberId: account.phone_number_id,
              displayPhoneNumber: account.display_phone_number,
              hasAccessToken: account.has_access_token,
              hasWebhookVerifyToken: account.has_webhook_verify_token,
              connectionStatus: account.connection_status,
              lastVerifiedAt: account.last_verified_at,
            }
          : {
              providerMode: 'mock',
              connectionStatus: 'not_configured',
              hasAccessToken: false,
              hasWebhookVerifyToken: false,
            },
      };
    });

    res.json(payload);
  }),
);

whatsappRouter.put(
  '/',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const input = whatsappConfigSchema.parse(req.body);

    let connectionStatus: 'connected' | 'error' = 'connected';
    let verifiedDisplayNumber = input.displayPhoneNumber ?? null;

    if (input.providerMode === 'meta_cloud') {
      if (!input.phoneNumberId || !input.accessToken) {
        throw new AppError(
          400,
          'META_CREDENTIALS_REQUIRED',
          'Meta Cloud mode requires phoneNumberId and accessToken',
        );
      }
      const provider = getMessagingProvider('meta_cloud');
      const check = await provider.verifyConnection({
        phoneNumberId: input.phoneNumberId,
        accessToken: input.accessToken,
      });
      if (!check.valid) {
        throw new AppError(
          400,
          'META_VERIFICATION_FAILED',
          check.error ?? 'Could not verify Meta WhatsApp credentials',
        );
      }
      verifiedDisplayNumber = check.displayPhoneNumber ?? verifiedDisplayNumber;
    } else {
      verifiedDisplayNumber = verifiedDisplayNumber ?? '+91 90000 00000 (Sandbox)';
    }

    const encryptedToken = input.accessToken ? encryptSecret(input.accessToken) : null;
    const verifyTokenHash = input.webhookVerifyToken ? hashToken(input.webhookVerifyToken) : null;

    const updated = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        id: string;
        provider_mode: string;
        waba_id: string | null;
        phone_number_id: string | null;
        display_phone_number: string | null;
        connection_status: string;
        last_verified_at: string | null;
      }>(
        `
        INSERT INTO public.whatsapp_accounts (
          restaurant_id,
          provider_mode,
          waba_id,
          phone_number_id,
          display_phone_number,
          encrypted_access_token,
          webhook_verify_token_hash,
          connection_status,
          last_verified_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
        ON CONFLICT (restaurant_id) DO UPDATE SET
          provider_mode = EXCLUDED.provider_mode,
          waba_id = COALESCE(EXCLUDED.waba_id, public.whatsapp_accounts.waba_id),
          phone_number_id = COALESCE(EXCLUDED.phone_number_id, public.whatsapp_accounts.phone_number_id),
          display_phone_number = COALESCE(EXCLUDED.display_phone_number, public.whatsapp_accounts.display_phone_number),
          encrypted_access_token = COALESCE(EXCLUDED.encrypted_access_token, public.whatsapp_accounts.encrypted_access_token),
          webhook_verify_token_hash = COALESCE(EXCLUDED.webhook_verify_token_hash, public.whatsapp_accounts.webhook_verify_token_hash),
          connection_status = EXCLUDED.connection_status,
          last_verified_at = now()
        RETURNING
          id,
          provider_mode,
          waba_id,
          phone_number_id,
          display_phone_number,
          connection_status,
          last_verified_at
        `,
        [
          restaurantId,
          input.providerMode,
          input.wabaId ?? null,
          input.phoneNumberId ?? null,
          verifiedDisplayNumber,
          encryptedToken,
          verifyTokenHash,
          connectionStatus,
        ],
      );

      if (input.providerMode === 'mock') {
        await seedDefaultSandboxTemplates(client, restaurantId);
      }

      return result.rows[0]!;
    });

    res.json({
      whatsapp: {
        id: updated.id,
        providerMode: updated.provider_mode,
        wabaId: updated.waba_id,
        phoneNumberId: updated.phone_number_id,
        displayPhoneNumber: updated.display_phone_number,
        connectionStatus: updated.connection_status,
        lastVerifiedAt: updated.last_verified_at,
      },
    });
  }),
);

whatsappRouter.get(
  '/templates',
  requireAuth,
  asyncHandler(async (req, res) => {
    const restaurantId = parseTenantRestaurantId(req);
    const userId = req.authUser!.id;

    const payload = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        member_role: RestaurantRole | null;
        templates: Array<{
          id: string;
          name: string;
          language: string;
          category: string;
          status: string;
          bodyText: string;
          variablesSchema: string[];
          createdAt: string;
        }>;
      }>(
        `
        SELECT
          (
            SELECT role
            FROM public.restaurant_members
            WHERE restaurant_id = $1 AND user_id = $2
            LIMIT 1
          ) AS member_role,
          coalesce(
            (
              SELECT json_agg(
                json_build_object(
                  'id', sub.id,
                  'name', sub.name,
                  'language', sub.language,
                  'category', sub.category,
                  'status', sub.status,
                  'bodyText', sub.body_text,
                  'variablesSchema', sub.variables_schema,
                  'createdAt', sub.created_at
                )
                ORDER BY sub.created_at DESC
              )
              FROM public.message_templates sub
              WHERE sub.restaurant_id = $1
            ),
            '[]'::json
          ) AS templates
        `,
        [restaurantId, userId],
      );

      const row = result.rows[0];
      assertTenantRole(row?.member_role);
      return { templates: row?.templates ?? [] };
    });

    res.json(payload);
  }),
);

whatsappRouter.post(
  '/templates',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const input = createTemplateSchema.parse(req.body);
    const variableIndices = extractTemplatePlaceholderIndices(input.bodyText);

    const template = await withRlsContext(userId, async (client) => {
      const waRes = await client.query<{ provider_mode: string }>(
        'SELECT provider_mode FROM public.whatsapp_accounts WHERE restaurant_id = $1 LIMIT 1',
        [restaurantId],
      );
      const isMock = (waRes.rows[0]?.provider_mode ?? 'mock') === 'mock';
      const initialStatus = input.status ?? (isMock ? 'approved' : 'draft');

      const result = await client.query<{
        id: string;
        name: string;
        language: string;
        category: string;
        status: string;
        body_text: string;
        variables_schema: string[];
        created_at: string;
      }>(
        `
        INSERT INTO public.message_templates (
          restaurant_id,
          name,
          language,
          category,
          status,
          body_text,
          variables_schema
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
        RETURNING id, name, language, category, status, body_text, variables_schema, created_at
        `,
        [
          restaurantId,
          input.name,
          input.language,
          input.category,
          initialStatus,
          input.bodyText,
          JSON.stringify(variableIndices),
        ],
      );
      return result.rows[0]!;
    });

    res.status(201).json({
      template: {
        id: template.id,
        name: template.name,
        language: template.language,
        category: template.category,
        status: template.status,
        bodyText: template.body_text,
        variablesSchema: template.variables_schema,
        createdAt: template.created_at,
      },
    });
  }),
);

whatsappRouter.post(
  '/test-send',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const input = testSendSchema.parse(req.body);

    const result = await withRlsContext(userId, async (client) => {
      const restRes = await client.query<{ default_country_code: string }>(
        'SELECT default_country_code FROM public.restaurants WHERE id = $1 LIMIT 1',
        [restaurantId],
      );
      const cc = restRes.rows[0]?.default_country_code ?? '+91';
      const phone = normalizePhoneNumber(input.phoneNumber, cc);
      if (!phone.valid || !phone.e164) {
        throw new AppError(400, 'INVALID_PHONE', phone.reason ?? 'Invalid test phone number');
      }

      const waRes = await client.query<{
        provider_mode: 'mock' | 'meta_cloud';
        waba_id: string | null;
        phone_number_id: string | null;
        display_phone_number: string | null;
        encrypted_access_token: string | null;
        connection_status: string;
      }>(
        `
        SELECT provider_mode, waba_id, phone_number_id, display_phone_number, encrypted_access_token, connection_status
        FROM public.whatsapp_accounts
        WHERE restaurant_id = $1
        LIMIT 1
        `,
        [restaurantId],
      );
      const wa = waRes.rows[0];
      if (!wa || wa.connection_status !== 'connected') {
        throw new AppError(400, 'WA_NOT_CONNECTED', 'Connect WhatsApp Sandbox or Meta Cloud first');
      }

      const tplRes = await client.query<{
        id: string;
        name: string;
        language: string;
        body_text: string;
        status: string;
      }>(
        `
        SELECT id, name, language, body_text, status
        FROM public.message_templates
        WHERE id = $1 AND restaurant_id = $2
        LIMIT 1
        `,
        [input.templateId, restaurantId],
      );
      const tpl = tplRes.rows[0];
      if (!tpl) {
        throw new AppError(404, 'TEMPLATE_NOT_FOUND', 'Message template not found');
      }

      const indices = extractTemplatePlaceholderIndices(tpl.body_text);
      const orderedVariables = indices.map((idx) => input.variables[idx] ?? `Sample_${idx}`);

      const provider = getMessagingProvider(wa.provider_mode);
      const sendRes = await provider.sendTemplateMessage({
        toPhoneE164: phone.e164,
        templateName: tpl.name,
        language: tpl.language,
        orderedVariables,
        account: {
          providerMode: wa.provider_mode,
          wabaId: wa.waba_id,
          phoneNumberId: wa.phone_number_id,
          displayPhoneNumber: wa.display_phone_number,
          encryptedAccessToken: wa.encrypted_access_token,
        },
      });

      return {
        toPhoneE164: phone.e164,
        providerMode: wa.provider_mode,
        providerMessageId: sendRes.providerMessageId,
        acceptedAt: sendRes.acceptedAt.toISOString(),
      };
    });

    res.json(result);
  }),
);

whatsappRouter.post(
  '/simulate-webhook',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const input = simulateWebhookSchema.parse(req.body);

    const outcome = await withRlsContext(userId, async (client) => {
      const waRes = await client.query<{ provider_mode: string }>(
        'SELECT provider_mode FROM public.whatsapp_accounts WHERE restaurant_id = $1 LIMIT 1',
        [restaurantId],
      );
      if (waRes.rows[0]?.provider_mode !== 'mock') {
        throw new AppError(
          400,
          'SANDBOX_ONLY',
          'Simulated webhook events are only available in mock sandbox mode',
        );
      }

      if (input.eventType === 'stop_reply') {
        if (!input.phoneE164) {
          throw new AppError(400, 'PHONE_REQUIRED', 'phoneE164 is required for stop_reply simulation');
        }
        const custRes = await client.query<{ id: string }>(
          'SELECT id FROM public.customers WHERE restaurant_id = $1 AND phone_e164 = $2 LIMIT 1',
          [restaurantId, input.phoneE164],
        );
        const cust = custRes.rows[0];
        if (!cust) {
          throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'No customer matches that phone number');
        }
        await recordCustomerOptOut(client, restaurantId, cust.id, 'Simulated WhatsApp STOP reply');
        return { updatedStatuses: 0, recordedOptOuts: 1 };
      }

      if (!input.messageLogId) {
        throw new AppError(400, 'LOG_ID_REQUIRED', 'messageLogId is required for status simulation');
      }

      const logRes = await client.query<{ provider_message_id: string | null }>(
        `
        SELECT provider_message_id
        FROM public.message_logs
        WHERE id = $1 AND restaurant_id = $2
        LIMIT 1
        `,
        [input.messageLogId, restaurantId],
      );
      const providerId = logRes.rows[0]?.provider_message_id;
      if (!providerId) {
        throw new AppError(404, 'MESSAGE_LOG_NOT_FOUND', 'Sent message log not found');
      }

      return applyMetaWebhookPayload(client, {
        entry: [
          {
            changes: [
              {
                value: {
                  statuses: [
                    {
                      id: providerId,
                      status: input.eventType,
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      ...(input.eventType === 'failed'
                        ? { errors: [{ code: 131026, title: input.errorMessage ?? 'Simulated failure' }] }
                        : {}),
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
    });

    res.json(outcome);
  }),
);
