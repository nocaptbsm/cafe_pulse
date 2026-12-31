import { PgBoss } from 'pg-boss';
import { env } from '../config/env.js';
import { getPgSslConfig, withSystemContext } from '../db/pool.js';
import { evaluateAutomationsForRestaurant } from './automationEngine.js';
import { dispatchCampaignMessages, processQueuedMessageLog } from './messageDispatcher.js';

export const QUEUE_CAMPAIGN_DISPATCH = 'campaign-dispatch';
export const QUEUE_SEND_WHATSAPP_MESSAGE = 'send-whatsapp-message';
export const QUEUE_AUTOMATION_SWEEP = 'automation-sweep';

let bossInstance: PgBoss | null = null;

export async function initQueue(): Promise<PgBoss> {
  if (bossInstance) return bossInstance;

  const boss = new PgBoss({
    connectionString: env.DATABASE_URL,
    ssl: getPgSslConfig(env.DATABASE_URL),
    max: 2,
  });

  boss.on('error', (err) => {
    console.error('[pg-boss] Queue error:', err);
  });

  await boss.start();

  await boss.createQueue(QUEUE_CAMPAIGN_DISPATCH, {
    retryLimit: 3,
    retryBackoff: true,
  });
  await boss.createQueue(QUEUE_SEND_WHATSAPP_MESSAGE, {
    retryLimit: 3,
    retryBackoff: true,
  });
  await boss.createQueue(QUEUE_AUTOMATION_SWEEP, {
    retryLimit: 1,
  });

  await boss.work<{ campaignId: string }>(QUEUE_CAMPAIGN_DISPATCH, async (jobs) => {
    for (const job of jobs) {
      const result = await withSystemContext(async (client) => {
        return dispatchCampaignMessages(client, job.data.campaignId);
      });
      for (const messageLogId of result.queuedMessageLogIds) {
        await enqueueMessageSend(messageLogId);
      }
    }
  });

  await boss.work<{ messageLogId: string }>(
    QUEUE_SEND_WHATSAPP_MESSAGE,
    { batchSize: 10 },
    async (jobs) => {
      for (const job of jobs) {
        await withSystemContext(async (client) => {
          return processQueuedMessageLog(client, job.data.messageLogId);
        });
      }
    },
  );

  await boss.work(QUEUE_AUTOMATION_SWEEP, async () => {
    const restaurantIds = await withSystemContext(async (client) => {
      const r = await client.query<{ restaurant_id: string }>(
        'SELECT DISTINCT restaurant_id FROM public.automation_rules WHERE is_active = true',
      );
      return r.rows.map((row) => row.restaurant_id);
    });

    for (const restaurantId of restaurantIds) {
      const evalRes = await withSystemContext(async (client) => {
        return evaluateAutomationsForRestaurant(client, restaurantId);
      });
      for (const messageLogId of evalRes.queuedMessageLogIds) {
        await enqueueMessageSend(messageLogId);
      }
    }
  });

  // Hourly sweep across active lifecycle automations (skipped cleanly in test runs if desired)
  if (env.NODE_ENV !== 'test') {
    await boss.schedule(QUEUE_AUTOMATION_SWEEP, '0 * * * *');
  }

  bossInstance = boss;
  return boss;
}

export async function stopQueue(): Promise<void> {
  if (bossInstance) {
    await bossInstance.stop();
    bossInstance = null;
  }
}

export async function enqueueCampaignDispatch(
  campaignId: string,
  scheduledAt?: Date | null,
): Promise<boolean> {
  if (!bossInstance) return false;

  if (scheduledAt && scheduledAt.getTime() > Date.now()) {
    await bossInstance.sendAfter(
      QUEUE_CAMPAIGN_DISPATCH,
      { campaignId },
      { singletonKey: `campaign-dispatch:${campaignId}` },
      scheduledAt,
    );
  } else {
    await bossInstance.send(
      QUEUE_CAMPAIGN_DISPATCH,
      { campaignId },
      { singletonKey: `campaign-dispatch:${campaignId}` },
    );
  }
  return true;
}

export async function enqueueMessageSend(messageLogId: string): Promise<boolean> {
  if (!bossInstance) return false;
  await bossInstance.send(
    QUEUE_SEND_WHATSAPP_MESSAGE,
    { messageLogId },
    { singletonKey: `message-log:${messageLogId}` },
  );
  return true;
}
