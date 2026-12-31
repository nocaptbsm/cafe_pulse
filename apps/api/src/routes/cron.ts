import { Router } from 'express';
import { env } from '../config/env.js';
import { withSystemContext } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { evaluateAutomationsForRestaurant } from '../services/automationEngine.js';
import { dispatchCampaignMessages, processQueuedMessageLog } from '../services/messageDispatcher.js';

export const cronRouter = Router();

async function runScheduledTick() {
  const dueCampaignIds = await withSystemContext(async (client) => {
    const res = await client.query<{ id: string }>(
      `
      SELECT id
      FROM public.campaigns
      WHERE status = 'scheduled'
        AND scheduled_at IS NOT NULL
        AND scheduled_at <= now()
      `,
    );
    return res.rows.map((r) => r.id);
  });

  let campaignsDispatched = 0;
  let campaignMessagesProcessed = 0;

  for (const campaignId of dueCampaignIds) {
    const dispatchRes = await withSystemContext((client) =>
      dispatchCampaignMessages(client, campaignId),
    );
    campaignsDispatched++;
    for (const messageLogId of dispatchRes.queuedMessageLogIds) {
      await withSystemContext((client) => processQueuedMessageLog(client, messageLogId));
      campaignMessagesProcessed++;
    }
  }

  const activeRestaurants = await withSystemContext(async (client) => {
    const r = await client.query<{ restaurant_id: string }>(
      'SELECT DISTINCT restaurant_id FROM public.automation_rules WHERE is_active = true',
    );
    return r.rows.map((row) => row.restaurant_id);
  });

  let automationMessagesProcessed = 0;
  for (const restaurantId of activeRestaurants) {
    const evalRes = await withSystemContext((client) =>
      evaluateAutomationsForRestaurant(client, restaurantId),
    );
    for (const messageLogId of evalRes.queuedMessageLogIds) {
      await withSystemContext((client) => processQueuedMessageLog(client, messageLogId));
      automationMessagesProcessed++;
    }
  }

  return {
    campaignsDispatched,
    campaignMessagesProcessed,
    automationRestaurantsEvaluated: activeRestaurants.length,
    automationMessagesProcessed,
    timestamp: new Date().toISOString(),
  };
}

const handler = asyncHandler(async (req, res) => {
  if (env.CRON_SECRET) {
    const authHeader = req.headers.authorization;
    if (authHeader !== `Bearer ${env.CRON_SECRET}`) {
      throw new AppError(401, 'UNAUTHORIZED_CRON', 'Invalid cron authorization token');
    }
  } else if (env.NODE_ENV === 'production') {
    throw new AppError(500, 'CRON_SECRET_MISSING', 'CRON_SECRET must be set in production');
  }

  const result = await runScheduledTick();
  res.json(result);
});

cronRouter.get('/tick', handler);
cronRouter.post('/tick', handler);
