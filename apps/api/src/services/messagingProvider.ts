import { randomUUID } from 'node:crypto';
import type { TemplateVariableSource, WhatsAppProviderMode } from '@cafepulse/shared';
import { env } from '../config/env.js';
import { decryptSecret } from '../lib/crypto.js';

export interface WhatsAppAccountConfig {
  providerMode: WhatsAppProviderMode;
  wabaId: string | null;
  phoneNumberId: string | null;
  displayPhoneNumber: string | null;
  encryptedAccessToken: string | null;
}

export interface SendTemplateMessageInput {
  toPhoneE164: string;
  templateName: string;
  language: string;
  orderedVariables: string[];
  account: WhatsAppAccountConfig;
}

export interface SendTemplateMessageResult {
  providerMessageId: string;
  acceptedAt: Date;
}

export interface VerifyConnectionResult {
  valid: boolean;
  displayPhoneNumber?: string;
  error?: string;
}

export interface MessagingProvider {
  sendTemplateMessage(input: SendTemplateMessageInput): Promise<SendTemplateMessageResult>;
  verifyConnection(input: {
    phoneNumberId: string;
    accessToken: string;
  }): Promise<VerifyConnectionResult>;
}

class MockWhatsAppProvider implements MessagingProvider {
  async sendTemplateMessage(_input: SendTemplateMessageInput): Promise<SendTemplateMessageResult> {
    return {
      providerMessageId: `wamid.mock.${randomUUID()}`,
      acceptedAt: new Date(),
    };
  }

  async verifyConnection(_input: {
    phoneNumberId: string;
    accessToken: string;
  }): Promise<VerifyConnectionResult> {
    return {
      valid: true,
      displayPhoneNumber: '+91 90000 00000 (Sandbox)',
    };
  }
}

class MetaCloudWhatsAppProvider implements MessagingProvider {
  async sendTemplateMessage(input: SendTemplateMessageInput): Promise<SendTemplateMessageResult> {
    if (!input.account.phoneNumberId || !input.account.encryptedAccessToken) {
      throw new Error('Meta Cloud API phone_number_id or access token is missing');
    }

    const accessToken = decryptSecret(input.account.encryptedAccessToken);
    const url = `https://graph.facebook.com/${env.META_GRAPH_API_VERSION}/${input.account.phoneNumberId}/messages`;

    const components =
      input.orderedVariables.length > 0
        ? [
            {
              type: 'body',
              parameters: input.orderedVariables.map((val) => ({
                type: 'text',
                text: val,
              })),
            },
          ]
        : [];

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: input.toPhoneE164.replace(/^\+/, ''),
        type: 'template',
        template: {
          name: input.templateName,
          language: { code: input.language },
          ...(components.length > 0 ? { components } : {}),
        },
      }),
    });

    const data = (await response.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string; code?: number };
    };

    if (!response.ok || !data.messages?.[0]?.id) {
      throw new Error(data.error?.message ?? `Meta Graph API error (${response.status})`);
    }

    return {
      providerMessageId: data.messages[0].id,
      acceptedAt: new Date(),
    };
  }

  async verifyConnection(input: {
    phoneNumberId: string;
    accessToken: string;
  }): Promise<VerifyConnectionResult> {
    const url = `https://graph.facebook.com/${env.META_GRAPH_API_VERSION}/${input.phoneNumberId}?fields=display_phone_number,verified_name`;
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
      },
    });
    const data = (await response.json().catch(() => ({}))) as {
      display_phone_number?: string;
      error?: { message?: string };
    };

    if (!response.ok) {
      return {
        valid: false,
        error: data.error?.message ?? `Meta API returned ${response.status}`,
      };
    }

    return {
      valid: true,
      displayPhoneNumber: data.display_phone_number,
    };
  }
}

const mockProvider = new MockWhatsAppProvider();
const metaCloudProvider = new MetaCloudWhatsAppProvider();

export function getMessagingProvider(mode: WhatsAppProviderMode): MessagingProvider {
  return mode === 'meta_cloud' ? metaCloudProvider : mockProvider;
}

export function extractTemplatePlaceholderIndices(bodyText: string): string[] {
  const matches = new Set<string>();
  const regex = /\{\{(\d+)\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(bodyText)) !== null) {
    if (m[1]) matches.add(m[1]);
  }
  return Array.from(matches).sort((a, b) => Number(a) - Number(b));
}

export interface VariableResolutionContext {
  customerFullName: string | null;
  cafeName: string;
  couponCode: string | null;
  offerSummary: string | null;
}

export function resolveOrderedTemplateVariables(
  bodyText: string,
  mapping: Record<string, { source: TemplateVariableSource; staticValue?: string }>,
  ctx: VariableResolutionContext,
): string[] {
  const indices = extractTemplatePlaceholderIndices(bodyText);
  const firstName = ctx.customerFullName?.trim().split(/\s+/)[0] || 'there';

  return indices.map((index) => {
    const rule = mapping[index];
    if (!rule) {
      if (index === '1') return firstName;
      if (index === '2') return ctx.couponCode ?? ctx.offerSummary ?? ctx.cafeName;
      return ctx.cafeName;
    }

    switch (rule.source) {
      case 'customer_first_name':
        return firstName;
      case 'customer_full_name':
        return ctx.customerFullName?.trim() || 'Guest';
      case 'cafe_name':
        return ctx.cafeName;
      case 'coupon_code':
        return ctx.couponCode || 'CAFEPERK';
      case 'offer_summary':
        return ctx.offerSummary || 'a special treat';
      case 'static':
        return rule.staticValue?.trim() || '';
      default:
        return '';
    }
  });
}
