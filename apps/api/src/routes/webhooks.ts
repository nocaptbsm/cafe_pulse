import { Router, type Request } from 'express';
import { env } from '../config/env.js';
import { withSystemContext } from '../db/pool.js';
import { hashToken, verifyMetaWebhookSignature } from '../lib/crypto.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { applyMetaWebhookPayload, type MetaWebhookBody } from '../services/messageDispatcher.js';

export const webhooksRouter = Router();

webhooksRouter.get(
  '/whatsapp',
  asyncHandler(async (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode !== 'subscribe' || typeof token !== 'string' || typeof challenge !== 'string') {
      throw new AppError(403, 'WEBHOOK_VERIFICATION_FAILED', 'Invalid Meta verification challenge');
    }

    const tokenHash = hashToken(token);
    const matched = await withSystemContext(async (client) => {
      const r = await client.query<{ id: string }>(
        'SELECT id FROM public.whatsapp_accounts WHERE webhook_verify_token_hash = $1 LIMIT 1',
        [tokenHash],
      );
      return r.rows.length > 0;
    });

    if (!matched) {
      throw new AppError(403, 'WEBHOOK_TOKEN_MISMATCH', 'Verify token does not match any cafe');
    }

    res.status(200).send(challenge);
  }),
);

webhooksRouter.post(
  '/whatsapp',
  asyncHandler(async (req: Request & { rawBody?: Buffer }, res) => {
    if (
      env.META_APP_SECRET &&
      !verifyMetaWebhookSignature(
        req.rawBody,
        req.header('x-hub-signature-256'),
        env.META_APP_SECRET,
      )
    ) {
      throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Invalid X-Hub-Signature-256 header');
    }

    const summary = await withSystemContext(async (client) => {
      return applyMetaWebhookPayload(client, (req.body ?? {}) as MetaWebhookBody);
    });

    res.status(200).json({ received: true, ...summary });
  }),
);
