import ExcelJS from 'exceljs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://localhost:5432/cafepulse_test';
process.env.DATABASE_URL = TEST_DB_URL;
process.env.NODE_ENV = 'test';
process.env.AUTH_MODE = 'local';

const { createApp } = await import('../src/app.js');
const { runMigrations } = await import('../src/db/migrate.js');
const { closeSharedPool, getPool } = await import('../src/db/pool.js');

const app = createApp();

describe('Phase 2 & 3: Smart Imports, Consent Safeguards & Customer Intelligence', () => {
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
    await closeSharedPool();
  });

  async function registerCafeOwner(email: string, cafeName: string) {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send({ email, password: 'Password123!', fullName: 'Cafe Owner' })
      .expect(201);

    const token = reg.body.accessToken as string;
    const cafe = await request(app)
      .post('/api/v1/restaurants')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: cafeName, cafeType: 'specialty_coffee' })
      .expect(201);

    return {
      token,
      restaurantId: cafe.body.restaurant.id as string,
    };
  }

  it('imports messy POS CSV, detects errors/duplicates, computes RFM & items, and deduplicates re-uploads', async () => {
    const owner = await registerCafeOwner('aroma@cafe.in', 'Cafe Aroma');

    const todayIso = new Date().toISOString().slice(0, 10);
    const oldIso = new Date(Date.now() - 95 * 86_400_000).toISOString().slice(0, 10);

    const csvPayload = [
      'Bill_No,Customer_Name,Mobile_Number,Bill_Date,Net_Amount,Items,DOB',
      `INV-1,Rahul Sharma,9876543210,${todayIso},"₹ 2,600.50","Cappuccino x2, Croissant (1)",1995-05-14`,
      `INV-2,Rahul Sharma,098765-43210,${todayIso},Rs. 2500,Cold Brew,1995-05-14`,
      `INV-3,Aman Verma,+919900112233,${oldIso},350,Espresso,`,
      `INV-4,Bad Phone User,12345,${todayIso},300,Tea,`,
      `INV-5,Negative Amount,9811122233,${todayIso},-50,Latte,`,
    ].join('\n');

    const inspectRes = await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/inspect`)
      .set('Authorization', `Bearer ${owner.token}`)
      .attach('file', Buffer.from(csvPayload, 'utf8'), 'pos_export.csv')
      .expect(200);

    expect(inspectRes.body.detectedDatasetType).toBe('detailed_transactions');
    expect(inspectRes.body.totalRows).toBe(5);
    expect(inspectRes.body.suggestedMapping.phone_number).toBe('Mobile_Number');

    const previewRes = await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/preview`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('datasetType', 'detailed_transactions')
      .field('columnMapping', JSON.stringify(inspectRes.body.suggestedMapping))
      .field('dateFormat', 'auto')
      .attach('file', Buffer.from(csvPayload, 'utf8'), 'pos_export.csv')
      .expect(201);

    expect(previewRes.body.batch.validRows).toBe(3);
    expect(previewRes.body.batch.errorRows).toBe(2);
    expect(previewRes.body.summary.uniqueCustomersInFile).toBe(2);
    expect(previewRes.body.summary.multiTransactionCustomers).toBe(1);

    const batchId = previewRes.body.batch.id as string;

    // Require consent source if opting in
    await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/${batchId}/confirm`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ consentPosture: 'opted_in' })
      .expect(400);

    const confirmRes = await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/${batchId}/confirm`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        consentPosture: 'opted_in',
        consentSource: 'POS receipt opt-in checkbox',
        saveMappingProfileName: 'Petpooja Standard',
      })
      .expect(200);

    expect(confirmRes.body.importedCustomersCount).toBe(2);
    expect(confirmRes.body.importedOrdersCount).toBe(3);
    expect(confirmRes.body.importedItemsCount).toBe(4);

    // Downloadable issues CSV contains the 2 invalid rows
    const errCsvRes = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/imports/${batchId}/errors.csv`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(errCsvRes.text).toContain('Bad Phone User');
    expect(errCsvRes.text).toContain('Negative Amount');

    // Saved mapping profile exists
    const profilesRes = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/imports/profiles`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(profilesRes.body.profiles).toHaveLength(1);
    expect(profilesRes.body.profiles[0].name).toBe('Petpooja Standard');

    // Check customer intelligence & segments
    const customersRes = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/customers`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    expect(customersRes.body.total).toBe(2);
    const rahul = (customersRes.body.customers as Array<any>).find(
      (c) => c.phoneE164 === '+919876543210',
    );
    const aman = (customersRes.body.customers as Array<any>).find(
      (c) => c.phoneE164 === '+919900112233',
    );

    expect(rahul.metrics.orderCount).toBe(2);
    expect(rahul.metrics.totalSpent).toBe(5100.5);
    expect(rahul.metrics.segmentKey).toBe('potential_loyalists');
    expect(aman.metrics.segmentKey).toBe('lost_dormant');

    // Re-uploading the exact same file skips all duplicate orders without inflating spend
    const secondPreview = await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/preview`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('datasetType', 'detailed_transactions')
      .field('columnMapping', JSON.stringify(inspectRes.body.suggestedMapping))
      .attach('file', Buffer.from(csvPayload, 'utf8'), 'pos_export.csv')
      .expect(201);

    expect(secondPreview.body.batch.skippedDuplicateRows).toBe(3);
    expect(secondPreview.body.batch.validRows).toBe(0);
  });

  it('supports XLSX basic customer lists without inventing metrics and preserves opt-outs', async () => {
    const owner = await registerCafeOwner('bakery@cafe.in', 'Crumb Bakery');
    const otherOwner = await registerCafeOwner('rival@cafe.in', 'Rival Cafe');

    // Seed an opted-out guest first via basic CSV
    const initialCsv = 'Name,Phone\nNeha Gupta,9820011223';
    const p1 = await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/preview`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('datasetType', 'basic_customers')
      .field('columnMapping', JSON.stringify({ customer_name: 'Name', phone_number: 'Phone' }))
      .attach('file', Buffer.from(initialCsv, 'utf8'), 'seed.csv')
      .expect(201);

    await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/${p1.body.batch.id}/confirm`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ consentPosture: 'pending' })
      .expect(200);

    const custList = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/customers`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    const nehaId = custList.body.customers[0].id as string;

    // Record explicit opt-out for Neha
    await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/customers/${nehaId}/consent`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ status: 'opted_out', source: 'Guest replied STOP at counter' })
      .expect(201);

    // Build real .xlsx workbook containing Neha + Meera
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Guests');
    sheet.addRow(['Guest Name', 'Mobile', 'Birthday']);
    sheet.addRow(['Neha Gupta', '9820011223', '1994-03-12']);
    sheet.addRow(['Meera Kapoor', '9833112233', '1996-11-20']);
    const xlsxBuffer = Buffer.from(await wb.xlsx.writeBuffer());

    const inspectXlsx = await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/inspect`)
      .set('Authorization', `Bearer ${owner.token}`)
      .attach('file', xlsxBuffer, 'guests.xlsx')
      .expect(200);

    expect(inspectXlsx.body.detectedDatasetType).toBe('basic_customers');

    const xlsxPreview = await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/preview`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('datasetType', 'basic_customers')
      .field('columnMapping', JSON.stringify(inspectXlsx.body.suggestedMapping))
      .attach('file', xlsxBuffer, 'guests.xlsx')
      .expect(201);

    // Even if owner attests opted_in for this bulk list, Neha MUST stay opted_out!
    await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/${xlsxPreview.body.batch.id}/confirm`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ consentPosture: 'opted_in', consentSource: 'In-store register' })
      .expect(200);

    const updatedCustomers = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/customers`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    const neha = (updatedCustomers.body.customers as Array<any>).find(
      (c) => c.phoneE164 === '+919820011223',
    );
    const meera = (updatedCustomers.body.customers as Array<any>).find(
      (c) => c.phoneE164 === '+919833112233',
    );

    expect(neha.consentStatus).toBe('opted_out');
    expect(meera.consentStatus).toBe('opted_in');
    expect(meera.analyticsScope).toBe('basic_only');
    expect(meera.metrics).toBeNull();

    // Rival cafe cannot access Crumb Bakery's imports or customers
    await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/customers`)
      .set('Authorization', `Bearer ${otherOwner.token}`)
      .expect(403);

    await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/imports/${xlsxPreview.body.batch.id}`)
      .set('Authorization', `Bearer ${otherOwner.token}`)
      .expect(403);
  });

  it('generates downloadable sample POS and basic XLSX workbooks with validation preview cases', async () => {
    const owner = await registerCafeOwner('samples@cafe.in', 'Sample Brews');

    const posRes = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/imports/sample.xlsx?kind=transactions`)
      .set('Authorization', `Bearer ${owner.token}`)
      .responseType('arraybuffer')
      .expect(200);

    const posBuffer = Buffer.from(posRes.body);
    expect(posBuffer.subarray(0, 2).toString()).toBe('PK');

    // Verify sample POS workbook works under .xlsx and .xlsv extension alike
    const inspectPos = await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/inspect`)
      .set('Authorization', `Bearer ${owner.token}`)
      .attach('file', posBuffer, 'cafepulse_pos_transactions_sample.xlsv')
      .expect(200);

    expect(inspectPos.body.detectedDatasetType).toBe('detailed_transactions');
    expect(inspectPos.body.totalRows).toBe(11);

    const prevPos = await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/preview`)
      .set('Authorization', `Bearer ${owner.token}`)
      .field('datasetType', 'detailed_transactions')
      .field('columnMapping', JSON.stringify(inspectPos.body.suggestedMapping))
      .attach('file', posBuffer, 'cafepulse_pos_transactions_sample.xlsx')
      .expect(201);

    expect(prevPos.body.batch.validRows).toBe(7);
    expect(prevPos.body.batch.warningRows).toBe(1);
    expect(prevPos.body.batch.errorRows).toBe(2);
    expect(prevPos.body.batch.skippedDuplicateRows).toBe(1);

    const confirmPos = await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/${prevPos.body.batch.id}/confirm`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        consentPosture: 'opted_in',
        consentSource: 'Sample POS billing opt-in checkbox',
      })
      .expect(200);

    expect(confirmPos.body.importedCustomersCount).toBe(5);
    expect(confirmPos.body.importedOrdersCount).toBe(8);

    const basicRes = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/imports/sample.xlsx?kind=basic`)
      .set('Authorization', `Bearer ${owner.token}`)
      .responseType('arraybuffer')
      .expect(200);

    const basicInspect = await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/inspect`)
      .set('Authorization', `Bearer ${owner.token}`)
      .attach('file', Buffer.from(basicRes.body), 'cafepulse_basic_customers_sample.xlsx')
      .expect(200);

    expect(basicInspect.body.detectedDatasetType).toBe('basic_customers');
    expect(basicInspect.body.totalRows).toBe(6);
  });
});
