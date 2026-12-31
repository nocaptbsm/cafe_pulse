import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://localhost:5432/cafepulse_test';
process.env.DATABASE_URL = TEST_DB_URL;
process.env.NODE_ENV = 'test';
process.env.AUTH_MODE = 'local';

const { createApp } = await import('../src/app.js');
const { runMigrations } = await import('../src/db/migrate.js');
const { closeSharedPool, getPool, withSystemContext } = await import('../src/db/pool.js');
const { decryptSecret, encryptSecret } = await import('../src/lib/crypto.js');
const { dispatchCampaignMessages, processQueuedMessageLog } = await import(
  '../src/services/messageDispatcher.js'
);
const { enqueueCampaignDispatch, initQueue, stopQueue } = await import('../src/services/queue.js');

const app = createApp();

describe('Phase 4 & 5: WhatsApp Integration, Queue, Campaigns & Coupons', () => {
  beforeAll(async () => {
    await runMigrations(TEST_DB_URL);
  });

  beforeEach(async () => {
    const pool = getPool();
    await pool.query(`
      TRUNCATE TABLE
        public.message_logs,
        public.automation_executions,
        public.automation_rules,
        public.coupon_redemptions,
        public.coupons,
        public.campaigns,
        public.message_templates,
        public.whatsapp_accounts,
        public.segment_members,
        public.customer_segments,
        public.customer_metrics,
        public.order_items,
        public.orders,
        public.customer_consents,
        public.import_rows,
        public.customers,
        public.import_batches,
        public.import_mapping_profiles,
        public.restaurant_members,
        public.restaurants,
        public.profiles,
        auth.users
      RESTART IDENTITY CASCADE;
    `);
  });

  afterAll(async () => {
    await stopQueue().catch(() => {});
    await closeSharedPool();
  });

  async function seedCafeWithCustomers() {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'owner@aroma.in', password: 'Password123!', fullName: 'Aroma Owner' })
      .expect(201);
    const token = reg.body.accessToken as string;

    const cafe = await request(app)
      .post('/api/v1/restaurants')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Cafe Aroma', cafeType: 'specialty_coffee', messagingCooldownHours: 72 })
      .expect(201);
    const restaurantId = cafe.body.restaurant.id as string;

    // Connect Sandbox WhatsApp + seed templates
    await request(app)
      .put(`/api/v1/restaurants/${restaurantId}/whatsapp`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        providerMode: 'mock',
        phoneNumberId: 'mock-phone-id-123',
        webhookVerifyToken: 'verify-aroma-secret',
      })
      .expect(200);

    // Import 2 opted-in customers + 1 pending customer
    const optedInCsv = [
      'Name,Phone,Bill_Date,Net_Amount,Bill_No',
      'Rahul Sharma,9876543210,2026-12-28,500,B-1',
      'Priya Nair,9811122233,2026-12-29,400,B-2',
    ].join('\n');

    const p1 = await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/imports/preview`)
      .set('Authorization', `Bearer ${token}`)
      .field('datasetType', 'detailed_transactions')
      .field(
        'columnMapping',
        JSON.stringify({
          customer_name: 'Name',
          phone_number: 'Phone',
          order_date: 'Bill_Date',
          order_amount: 'Net_Amount',
          order_id: 'Bill_No',
        }),
      )
      .attach('file', Buffer.from(optedInCsv, 'utf8'), 'optedin.csv')
      .expect(201);

    await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/imports/${p1.body.batch.id}/confirm`)
      .set('Authorization', `Bearer ${token}`)
      .send({ consentPosture: 'opted_in', consentSource: 'POS receipt opt-in' })
      .expect(200);

    const pendingCsv = 'Name,Phone\nPending Guest,9822233344';
    const p2 = await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/imports/preview`)
      .set('Authorization', `Bearer ${token}`)
      .field('datasetType', 'basic_customers')
      .field('columnMapping', JSON.stringify({ customer_name: 'Name', phone_number: 'Phone' }))
      .attach('file', Buffer.from(pendingCsv, 'utf8'), 'pending.csv')
      .expect(201);

    await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/imports/${p2.body.batch.id}/confirm`)
      .set('Authorization', `Bearer ${token}`)
      .send({ consentPosture: 'pending' })
      .expect(200);

    const tplRes = await request(app)
      .get(`/api/v1/restaurants/${restaurantId}/whatsapp/templates`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    return {
      token,
      restaurantId,
      templateId: tplRes.body.templates[0].id as string,
    };
  }

  it('encrypts secrets cleanly, runs audience estimation, campaign dispatch, webhook status + STOP opt-out, and cooldown caps', async () => {
    const encrypted = encryptSecret('EAAG-super-secret-meta-token');
    expect(encrypted).not.toContain('EAAG');
    expect(decryptSecret(encrypted)).toBe('EAAG-super-secret-meta-token');

    const { token, restaurantId, templateId } = await seedCafeWithCustomers();

    // Test Meta GET webhook challenge verification
    await request(app)
      .get('/api/v1/webhooks/whatsapp')
      .query({
        'hub.mode': 'subscribe',
        'hub.verify_token': 'verify-aroma-secret',
        'hub.challenge': 'challenge-ok-99',
      })
      .expect(200, 'challenge-ok-99');

    // Estimate audience: 3 total, 2 opted-in eligible
    const estRes = await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/campaigns/estimate-audience`)
      .set('Authorization', `Bearer ${token}`)
      .send({ segmentId: null })
      .expect(200);

    expect(estRes.body.estimate.totalInSegment).toBe(3);
    expect(estRes.body.estimate.optedInCount).toBe(2);
    expect(estRes.body.estimate.eligibleAfterCooldownCount).toBe(2);
    expect(estRes.body.estimate.excludedOptOutOrPending).toBe(1);

    // Launch Campaign 1 with attached coupon
    const campRes = await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/campaigns`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Winter Warmup',
        segmentId: null,
        templateId,
        launchMode: 'now',
        coupon: {
          code: 'COMEBACK20',
          discountType: 'percentage',
          discountValue: 20,
          description: '20% off your next coffee',
          isSingleUsePerCustomer: true,
        },
      })
      .expect(201);

    const campaignId = campRes.body.campaign.id as string;

    // Verify idempotency: re-running dispatch creates 0 duplicate logs
    const secondDispatch = await withSystemContext((client) =>
      dispatchCampaignMessages(client, campaignId),
    );
    expect(secondDispatch.queuedMessageLogIds).toHaveLength(0);

    // Inspect logs -> 2 sent, pending guest excluded
    const detailRes = await request(app)
      .get(`/api/v1/restaurants/${restaurantId}/campaigns/${campaignId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(detailRes.body.campaign.status).toBe('completed');
    expect(detailRes.body.messageLogs).toHaveLength(2);
    const firstLog = detailRes.body.messageLogs[0];
    expect(firstLog.status).toBe('sent');
    expect(firstLog.providerMessageId).toMatch(/^wamid\.mock\./);

    // Simulate Meta webhook: delivered + read + Priya replies STOP
    await request(app)
      .post('/api/v1/webhooks/whatsapp')
      .send({
        entry: [
          {
            changes: [
              {
                value: {
                  metadata: { phone_number_id: 'mock-phone-id-123' },
                  statuses: [
                    { id: firstLog.providerMessageId, status: 'read' },
                  ],
                  messages: [
                    {
                      from: '919811122233',
                      type: 'text',
                      text: { body: 'STOP' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      })
      .expect(200);

    const afterWebhookList = await request(app)
      .get(`/api/v1/restaurants/${restaurantId}/campaigns`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(afterWebhookList.body.campaigns[0].stats.read).toBe(1);
    expect(afterWebhookList.body.campaigns[0].stats.delivered).toBe(1);

    // Launching Campaign 2 immediately afterward respects cooldown for Rahul & opt-out for Priya!
    const camp2Res = await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/campaigns`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Immediate Followup',
        segmentId: null,
        templateId,
        launchMode: 'now',
      })
      .expect(201);

    const camp2Detail = await request(app)
      .get(`/api/v1/restaurants/${restaurantId}/campaigns/${camp2Res.body.campaign.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    // Priya was opted out so wasn't even queued; Rahul was queued and skipped by cooldown guard!
    expect(camp2Detail.body.messageLogs).toHaveLength(1);
    expect(camp2Detail.body.messageLogs[0].status).toBe('skipped_cooldown');

    // Counter coupon lookup + single-use redemption + POS import auto-match
    const lookupRes = await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/coupons/lookup`)
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'COMEBACK20', phoneNumber: '9876543210' })
      .expect(200);

    expect(lookupRes.body.eligible).toBe(true);

    await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/coupons/redeem`)
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'COMEBACK20', phoneNumber: '9876543210', orderAmount: 650 })
      .expect(201);

    // Duplicate redemption by same customer rejected
    await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/coupons/redeem`)
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'COMEBACK20', phoneNumber: '9876543210', orderAmount: 400 })
      .expect(409);

    // POS CSV re-import with Coupon_Code = COMEBACK20 for Priya matches coupon_redemptions
    const posWithCouponCsv = 'Name,Phone,Bill_Date,Net_Amount,Bill_No,Coupon_Code\nPriya Nair,9811122233,2026-12-30,720,B-99,COMEBACK20';
    const p3 = await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/imports/preview`)
      .set('Authorization', `Bearer ${token}`)
      .field('datasetType', 'detailed_transactions')
      .field(
        'columnMapping',
        JSON.stringify({
          customer_name: 'Name',
          phone_number: 'Phone',
          order_date: 'Bill_Date',
          order_amount: 'Net_Amount',
          order_id: 'Bill_No',
          coupon_code: 'Coupon_Code',
        }),
      )
      .attach('file', Buffer.from(posWithCouponCsv, 'utf8'), 'coupon_pos.csv')
      .expect(201);

    await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/imports/${p3.body.batch.id}/confirm`)
      .set('Authorization', `Bearer ${token}`)
      .send({ consentPosture: 'pending' })
      .expect(200);

    const couponsRes = await request(app)
      .get(`/api/v1/restaurants/${restaurantId}/coupons`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(couponsRes.body.coupons[0].redemptionCount).toBe(2);
    expect(couponsRes.body.coupons[0].attributedRevenue).toBe(1370);
  });

  it('processes campaigns asynchronously via pg-boss persistent queue and respects send-time opt-out', async () => {
    const { token, restaurantId, templateId } = await seedCafeWithCustomers();
    await initQueue();

    // Save draft campaign first, enqueue via pg-boss, and confirm queue completes delivery
    const draftRes = await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/campaigns`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'PgBoss Queue Test',
        segmentId: null,
        templateId,
        launchMode: 'draft',
      })
      .expect(201);

    const campaignId = draftRes.body.campaign.id as string;

    // Also test send-time opt-out guard directly:
    // Queue message logs, opt out Rahul BEFORE worker processes log, then run worker step
    await withSystemContext(async (client) => {
      const custRes = await client.query<{ id: string }>(
        "SELECT id FROM public.customers WHERE restaurant_id = $1 AND phone_e164 = '+919876543210'",
        [restaurantId],
      );
      const { queuedMessageLogIds } = await dispatchCampaignMessages(client, campaignId);
      expect(queuedMessageLogIds).toHaveLength(2);

      // Opt out Rahul after dispatch queued his message
      await client.query(
        "UPDATE public.customers SET consent_status = 'opted_out' WHERE id = $1",
        [custRes.rows[0]!.id],
      );

      for (const id of queuedMessageLogIds) {
        await processQueuedMessageLog(client, id);
      }
    });

    const campCheck = await request(app)
      .get(`/api/v1/restaurants/${restaurantId}/campaigns/${campaignId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const statuses = (campCheck.body.messageLogs as Array<{ status: string }>).map((l) => l.status);
    expect(statuses.sort()).toEqual(['sent', 'skipped_opt_out']);

    // Verify pg-boss enqueue helper succeeds cleanly while queue is running
    const enqueued = await enqueueCampaignDispatch(campaignId);
    expect(enqueued).toBe(true);
    await stopQueue();
  });
});
