import { createHash, randomUUID } from 'node:crypto';
import {
  normalizePhoneNumber,
  parseCurrencyAmount,
  parseFlexibleDate,
  parseLineItems,
  suggestColumnMappings,
  type DatasetType,
  type StandardImportField,
} from '@cafepulse/shared';
import type { PoolClient } from 'pg';
import { AppError } from '../lib/errors.js';
import { parseSpreadsheetBuffer } from './importParser.js';
import { recomputeRestaurantIntelligence } from './intelligenceEngine.js';

export type DateFormatPreference = 'auto' | 'DMY' | 'MDY' | 'YMD';

export interface NormalizedImportRowPayload {
  phoneE164: string;
  rawPhone: string;
  customerName: string | null;
  externalCustomerId: string | null;
  email: string | null;
  birthday: string | null;
  externalOrderId: string | null;
  dedupeFingerprint: string | null;
  orderDateIso: string | null;
  orderAmount: number | null;
  couponCode: string | null;
  items: Array<{ itemName: string; quantity: number }>;
}

function getField(
  rawData: Record<string, unknown>,
  mapping: Partial<Record<StandardImportField, string>>,
  field: StandardImportField,
): unknown {
  const column = mapping[field];
  if (!column) return undefined;
  return rawData[column];
}

function cleanOptionalText(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  return s.length > 0 ? s : null;
}

export async function inspectSpreadsheet(buffer: Buffer, fileName: string) {
  const parsed = await parseSpreadsheetBuffer(buffer, fileName);
  const { mapping, detectedDatasetType } = suggestColumnMappings(parsed.headers);

  return {
    fileName,
    headers: parsed.headers,
    totalRows: parsed.rows.length,
    sampleRows: parsed.rows.slice(0, 5).map((r) => r.data),
    suggestedMapping: mapping,
    detectedDatasetType,
  };
}

export async function stageImportPreview(
  client: PoolClient,
  params: {
    restaurantId: string;
    userId: string;
    fileName: string;
    fileSizeBytes: number;
    buffer: Buffer;
    datasetType: DatasetType;
    columnMapping: Partial<Record<StandardImportField, string>>;
    dateFormat?: DateFormatPreference;
    mappingProfileId?: string | null;
  },
) {
  const {
    restaurantId,
    userId,
    fileName,
    fileSizeBytes,
    buffer,
    datasetType,
    columnMapping,
    dateFormat = 'auto',
    mappingProfileId = null,
  } = params;

  if (!columnMapping.phone_number) {
    throw new AppError(
      400,
      'MAPPING_INCOMPLETE',
      'phone_number column must be mapped before previewing',
    );
  }

  if (datasetType === 'detailed_transactions') {
    if (!columnMapping.order_date || !columnMapping.order_amount) {
      throw new AppError(
        400,
        'MAPPING_INCOMPLETE',
        'Detailed transaction imports require order_date and order_amount mappings',
      );
    }
  }

  const parsed = await parseSpreadsheetBuffer(buffer, fileName);

  const restRes = await client.query<{
    default_country_code: string;
    currency_code: string;
  }>(
    'SELECT default_country_code, currency_code FROM public.restaurants WHERE id = $1 LIMIT 1',
    [restaurantId],
  );
  const restaurant = restRes.rows[0];
  if (!restaurant) {
    throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Cafe workspace not found');
  }

  const existingPhonesRes = await client.query<{ phone_e164: string }>(
    'SELECT phone_e164 FROM public.customers WHERE restaurant_id = $1',
    [restaurantId],
  );
  const existingPhones = new Set(existingPhonesRes.rows.map((r) => r.phone_e164));

  const existingOrderIds = new Set<string>();
  const existingFingerprints = new Set<string>();

  if (datasetType === 'detailed_transactions') {
    const ordersRes = await client.query<{
      external_order_id: string | null;
      dedupe_fingerprint: string | null;
    }>(
      `
      SELECT external_order_id, dedupe_fingerprint
      FROM public.orders
      WHERE restaurant_id = $1
      `,
      [restaurantId],
    );
    for (const row of ordersRes.rows) {
      if (row.external_order_id) existingOrderIds.add(row.external_order_id);
      if (row.dedupe_fingerprint) existingFingerprints.add(row.dedupe_fingerprint);
    }
  }

  const seenOrderIdsInFile = new Set<string>();
  const fingerprintOccurrenceCounts = new Map<string, number>();
  const customerPhoneRowCounts = new Map<string, number>();

  let validRows = 0;
  let warningRows = 0;
  let errorRows = 0;
  let skippedDuplicateRows = 0;
  let existingCustomerMatches = 0;
  let newCustomerCandidates = 0;
  const seenNewPhonesInFile = new Set<string>();
  const seenExistingPhonesInFile = new Set<string>();

  interface StagedRow {
    rowNumber: number;
    status: 'valid' | 'warning' | 'error' | 'skipped_duplicate';
    rawData: Record<string, unknown>;
    normalizedData: NormalizedImportRowPayload | null;
    errorMessages: string[];
  }

  const stagedRows: StagedRow[] = [];

  for (const row of parsed.rows) {
    const rawData = row.data;
    const errors: string[] = [];
    const warnings: string[] = [];

    const rawPhoneVal = getField(rawData, columnMapping, 'phone_number');
    const phoneResult = normalizePhoneNumber(
      rawPhoneVal as string | number | null | undefined,
      restaurant.default_country_code,
    );

    if (!phoneResult.valid || !phoneResult.e164) {
      errors.push(phoneResult.reason ?? 'Invalid phone number');
    }

    const customerName = cleanOptionalText(getField(rawData, columnMapping, 'customer_name'));
    const externalCustomerId = cleanOptionalText(getField(rawData, columnMapping, 'customer_id'));

    let email = cleanOptionalText(getField(rawData, columnMapping, 'email'));
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      warnings.push(`Ignored invalid email "${email}"`);
      email = null;
    }

    let birthday: string | null = null;
    const rawBirthday = getField(rawData, columnMapping, 'birthday');
    if (rawBirthday !== undefined && rawBirthday !== null && String(rawBirthday).trim() !== '') {
      const bdayRes = parseFlexibleDate(rawBirthday, dateFormat);
      if (!bdayRes.valid || !bdayRes.dateOnly || !bdayRes.date) {
        warnings.push(`Ignored invalid birthday: ${bdayRes.reason ?? 'invalid format'}`);
      } else if (bdayRes.date.getTime() > Date.now()) {
        warnings.push('Ignored future birthday date');
      } else {
        birthday = bdayRes.dateOnly;
      }
    }

    let externalOrderId: string | null = null;
    let dedupeFingerprint: string | null = null;
    let orderDateIso: string | null = null;
    let orderAmount: number | null = null;
    let couponCode: string | null = null;
    let items: Array<{ itemName: string; quantity: number }> = [];
    let isDuplicateOrder = false;

    if (datasetType === 'detailed_transactions') {
      const rawOrderDate = getField(rawData, columnMapping, 'order_date');
      const dateRes = parseFlexibleDate(rawOrderDate, dateFormat);
      if (!dateRes.valid || !dateRes.iso) {
        errors.push(dateRes.reason ?? 'Invalid order date');
      } else {
        orderDateIso = dateRes.iso;
      }

      const rawAmount = getField(rawData, columnMapping, 'order_amount');
      const amtRes = parseCurrencyAmount(rawAmount);
      if (!amtRes.valid || amtRes.amount === null) {
        errors.push(amtRes.reason ?? 'Invalid order amount');
      } else {
        orderAmount = amtRes.amount;
      }

      externalOrderId = cleanOptionalText(getField(rawData, columnMapping, 'order_id'));
      couponCode = cleanOptionalText(getField(rawData, columnMapping, 'coupon_code'));
      if (couponCode) {
        couponCode = couponCode.toUpperCase();
      }

      const rawItems = getField(rawData, columnMapping, 'items');
      const rawQty = getField(rawData, columnMapping, 'quantity');
      items = parseLineItems(rawItems, rawQty);

      if (errors.length === 0 && phoneResult.e164 && orderDateIso && orderAmount !== null) {
        if (externalOrderId) {
          if (seenOrderIdsInFile.has(externalOrderId) || existingOrderIds.has(externalOrderId)) {
            isDuplicateOrder = true;
            warnings.push(`Duplicate order_id "${externalOrderId}" skipped`);
          } else {
            seenOrderIdsInFile.add(externalOrderId);
          }
        } else {
          const tupleKey = `${restaurantId}|${phoneResult.e164}|${orderDateIso}|${orderAmount.toFixed(2)}`;
          const occurrence = (fingerprintOccurrenceCounts.get(tupleKey) ?? 0) + 1;
          fingerprintOccurrenceCounts.set(tupleKey, occurrence);

          dedupeFingerprint = createHash('sha256')
            .update(`${tupleKey}|${occurrence}`)
            .digest('hex');

          if (existingFingerprints.has(dedupeFingerprint)) {
            isDuplicateOrder = true;
            warnings.push('Identical transaction already imported (skipped)');
          }
        }
      }
    }

    let status: StagedRow['status'];
    let normalizedData: NormalizedImportRowPayload | null = null;

    if (errors.length > 0) {
      status = 'error';
      errorRows++;
    } else if (isDuplicateOrder) {
      status = 'skipped_duplicate';
      skippedDuplicateRows++;
    } else {
      status = warnings.length > 0 ? 'warning' : 'valid';
      if (status === 'warning') warningRows++;
      else validRows++;

      const phone = phoneResult.e164!;
      customerPhoneRowCounts.set(phone, (customerPhoneRowCounts.get(phone) ?? 0) + 1);
      if (existingPhones.has(phone)) {
        if (!seenExistingPhonesInFile.has(phone)) {
          seenExistingPhonesInFile.add(phone);
          existingCustomerMatches++;
        }
      } else if (!seenNewPhonesInFile.has(phone)) {
        seenNewPhonesInFile.add(phone);
        newCustomerCandidates++;
      }

      normalizedData = {
        phoneE164: phone,
        rawPhone: String(rawPhoneVal ?? '').trim(),
        customerName,
        externalCustomerId,
        email,
        birthday,
        externalOrderId,
        dedupeFingerprint,
        orderDateIso,
        orderAmount,
        couponCode,
        items,
      };
    }

    stagedRows.push({
      rowNumber: row.rowNumber,
      status,
      rawData,
      normalizedData,
      errorMessages: [...errors, ...warnings],
    });
  }

  let multiTransactionCustomers = 0;
  for (const count of customerPhoneRowCounts.values()) {
    if (count > 1) multiTransactionCustomers++;
  }

  const summary = {
    totalRows: stagedRows.length,
    validRows,
    warningRows,
    errorRows,
    skippedDuplicateRows,
    uniqueCustomersInFile: customerPhoneRowCounts.size,
    newCustomerCandidates,
    existingCustomerMatches,
    multiTransactionCustomers,
    dateFormat,
  };

  const batchInsert = await client.query<{
    id: string;
    file_name: string;
    dataset_type: DatasetType;
    status: string;
    total_rows: number;
    valid_rows: number;
    warning_rows: number;
    error_rows: number;
    created_at: string;
  }>(
    `
    INSERT INTO public.import_batches (
      restaurant_id,
      uploaded_by,
      mapping_profile_id,
      file_name,
      file_size_bytes,
      dataset_type,
      status,
      total_rows,
      valid_rows,
      warning_rows,
      error_rows,
      column_mapping,
      summary
    )
    VALUES ($1, $2, $3, $4, $5, $6, 'validated', $7, $8, $9, $10, $11::jsonb, $12::jsonb)
    RETURNING
      id,
      file_name,
      dataset_type,
      status,
      total_rows,
      valid_rows,
      warning_rows,
      error_rows,
      created_at
    `,
    [
      restaurantId,
      userId,
      mappingProfileId,
      fileName,
      fileSizeBytes,
      datasetType,
      stagedRows.length,
      validRows,
      warningRows,
      errorRows,
      JSON.stringify(columnMapping),
      JSON.stringify(summary),
    ],
  );

  const batch = batchInsert.rows[0]!;

  // Persist staged rows in chunks of 400
  const CHUNK = 400;
  for (let i = 0; i < stagedRows.length; i += CHUNK) {
    const slice = stagedRows.slice(i, i + CHUNK);
    const values: unknown[] = [];
    const placeholders: string[] = [];

    slice.forEach((r, idx) => {
      const base = idx * 7;
      placeholders.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}::jsonb, $${base + 6}::jsonb, $${base + 7}::text[])`,
      );
      values.push(
        restaurantId,
        batch.id,
        r.rowNumber,
        r.status,
        JSON.stringify(r.rawData),
        r.normalizedData ? JSON.stringify(r.normalizedData) : null,
        r.errorMessages,
      );
    });

    await client.query(
      `
      INSERT INTO public.import_rows (
        restaurant_id,
        import_batch_id,
        row_number,
        status,
        raw_data,
        normalized_data,
        error_messages
      )
      VALUES ${placeholders.join(', ')}
      `,
      values,
    );
  }

  return {
    batch: {
      id: batch.id,
      fileName: batch.file_name,
      datasetType: batch.dataset_type,
      status: batch.status,
      totalRows: batch.total_rows,
      validRows: batch.valid_rows,
      warningRows: batch.warning_rows,
      errorRows: batch.error_rows,
      skippedDuplicateRows,
      createdAt: batch.created_at,
    },
    summary,
    previewRows: stagedRows.slice(0, 50).map((r) => ({
      rowNumber: r.rowNumber,
      status: r.status,
      errorMessages: r.errorMessages,
      rawData: r.rawData,
      normalizedData: r.normalizedData,
    })),
  };
}

export async function commitImportBatch(
  client: PoolClient,
  params: {
    restaurantId: string;
    userId: string;
    batchId: string;
    consentPosture: 'pending' | 'opted_in';
    consentSource?: string;
    saveMappingProfileName?: string;
  },
) {
  const { restaurantId, userId, batchId, consentPosture, consentSource, saveMappingProfileName } =
    params;

  if (consentPosture === 'opted_in' && (!consentSource || consentSource.trim().length < 2)) {
    throw new AppError(
      400,
      'CONSENT_SOURCE_REQUIRED',
      'Documented consent source is required when importing guests as opted-in',
    );
  }

  const batchRes = await client.query<{
    id: string;
    dataset_type: DatasetType;
    status: string;
    column_mapping: Record<string, string>;
    summary: Record<string, unknown>;
  }>(
    `
    SELECT id, dataset_type, status, column_mapping, summary
    FROM public.import_batches
    WHERE id = $1 AND restaurant_id = $2
    FOR UPDATE
    `,
    [batchId, restaurantId],
  );
  const batch = batchRes.rows[0];

  if (!batch) {
    throw new AppError(404, 'IMPORT_BATCH_NOT_FOUND', 'Import preview batch not found');
  }

  if (batch.status !== 'validated') {
    throw new AppError(
      409,
      'IMPORT_ALREADY_PROCESSED',
      `Import batch cannot be committed from status "${batch.status}"`,
    );
  }

  await client.query(
    `
    UPDATE public.import_batches
    SET
      status = 'processing',
      consent_attested = $3,
      consent_source = $4
    WHERE id = $1 AND restaurant_id = $2
    `,
    [batchId, restaurantId, consentPosture === 'opted_in', consentSource ?? null],
  );

  if (saveMappingProfileName) {
    const dateFormat =
      typeof batch.summary?.dateFormat === 'string' ? batch.summary.dateFormat : 'auto';
    await client.query(
      `
      INSERT INTO public.import_mapping_profiles (
        restaurant_id,
        name,
        dataset_type,
        column_mappings,
        date_format,
        created_by
      )
      VALUES ($1, $2, $3, $4::jsonb, $5, $6)
      ON CONFLICT (restaurant_id, name) DO UPDATE SET
        dataset_type = EXCLUDED.dataset_type,
        column_mappings = EXCLUDED.column_mappings,
        date_format = EXCLUDED.date_format
      `,
      [
        restaurantId,
        saveMappingProfileName.trim(),
        batch.dataset_type,
        JSON.stringify(batch.column_mapping),
        dateFormat,
        userId,
      ],
    );
  }

  const rowsRes = await client.query<{
    id: string;
    normalized_data: NormalizedImportRowPayload;
  }>(
    `
    SELECT id, normalized_data
    FROM public.import_rows
    WHERE import_batch_id = $1
      AND restaurant_id = $2
      AND status IN ('valid', 'warning')
      AND normalized_data IS NOT NULL
    ORDER BY row_number ASC
    `,
    [batchId, restaurantId],
  );

  const importableRows = rowsRes.rows;

  // Deduplicate unique customers inside this batch while merging non-empty profile fields
  const customerMap = new Map<
    string,
    {
      phoneE164: string;
      rawPhone: string;
      fullName: string | null;
      externalCustomerId: string | null;
      email: string | null;
      birthday: string | null;
    }
  >();

  for (const row of importableRows) {
    const n = row.normalized_data;
    const existing = customerMap.get(n.phoneE164);
    if (!existing) {
      customerMap.set(n.phoneE164, {
        phoneE164: n.phoneE164,
        rawPhone: n.rawPhone,
        fullName: n.customerName,
        externalCustomerId: n.externalCustomerId,
        email: n.email,
        birthday: n.birthday,
      });
    } else {
      existing.fullName = existing.fullName ?? n.customerName;
      existing.externalCustomerId = existing.externalCustomerId ?? n.externalCustomerId;
      existing.email = existing.email ?? n.email;
      existing.birthday = existing.birthday ?? n.birthday;
    }
  }

  const uniqueCustomers = Array.from(customerMap.values());
  const customerIdByPhone = new Map<string, string>();
  const customerScope = batch.dataset_type === 'detailed_transactions' ? 'transactions' : 'basic_only';
  const consentedCustomerIds: string[] = [];

  // Track pre-existing consent statuses before upsert so we only audit actual opt-in grants
  const preExistingConsent = new Map<string, string>();
  if (uniqueCustomers.length > 0) {
    const existingRes = await client.query<{
      phone_e164: string;
      consent_status: string;
    }>(
      `
      SELECT phone_e164, consent_status
      FROM public.customers
      WHERE restaurant_id = $1 AND phone_e164 = ANY($2::text[])
      `,
      [restaurantId, uniqueCustomers.map((c) => c.phoneE164)],
    );
    for (const r of existingRes.rows) {
      preExistingConsent.set(r.phone_e164, r.consent_status);
    }
  }

  const CUST_CHUNK = 400;
  for (let i = 0; i < uniqueCustomers.length; i += CUST_CHUNK) {
    const slice = uniqueCustomers.slice(i, i + CUST_CHUNK);
    const values: unknown[] = [];
    const placeholders: string[] = [];

    slice.forEach((c, idx) => {
      const base = idx * 10;
      placeholders.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}::date, $${base + 8}, $${base + 9}, $${base + 10})`,
      );
      values.push(
        restaurantId,
        c.externalCustomerId,
        c.fullName,
        c.phoneE164,
        c.rawPhone,
        c.email,
        c.birthday,
        customerScope,
        consentPosture,
        batchId,
      );
    });

    const upsertRes = await client.query<{
      id: string;
      phone_e164: string;
      consent_status: string;
    }>(
      `
      INSERT INTO public.customers (
        restaurant_id,
        external_customer_id,
        full_name,
        phone_e164,
        raw_phone,
        email,
        birthday,
        analytics_scope,
        consent_status,
        first_import_batch_id
      )
      VALUES ${placeholders.join(', ')}
      ON CONFLICT (restaurant_id, phone_e164) DO UPDATE SET
        external_customer_id = COALESCE(EXCLUDED.external_customer_id, public.customers.external_customer_id),
        full_name = COALESCE(EXCLUDED.full_name, public.customers.full_name),
        email = COALESCE(EXCLUDED.email, public.customers.email),
        birthday = COALESCE(EXCLUDED.birthday, public.customers.birthday),
        analytics_scope = CASE
          WHEN public.customers.analytics_scope = 'transactions' OR EXCLUDED.analytics_scope = 'transactions'
            THEN 'transactions'
          ELSE 'basic_only'
        END,
        consent_status = CASE
          WHEN public.customers.consent_status = 'opted_out' THEN 'opted_out'
          WHEN EXCLUDED.consent_status = 'opted_in' THEN 'opted_in'
          ELSE public.customers.consent_status
        END
      RETURNING id, phone_e164, consent_status
      `,
      values,
    );

    for (const row of upsertRes.rows) {
      customerIdByPhone.set(row.phone_e164, row.id);
      const prior = preExistingConsent.get(row.phone_e164);
      if (row.consent_status === 'opted_in' && prior !== 'opted_in') {
        consentedCustomerIds.push(row.id);
      }
    }
  }

  // Record immutable consent audit entries for newly opted-in customers
  if (consentedCustomerIds.length > 0 && consentPosture === 'opted_in') {
    await client.query(
      `
      INSERT INTO public.customer_consents (
        restaurant_id,
        customer_id,
        status,
        source,
        purpose,
        evidence_note,
        recorded_by
      )
      SELECT
        $1,
        unnest($2::uuid[]),
        'opted_in',
        $3,
        'whatsapp_promotional_campaigns',
        $4,
        $5
      `,
      [
        restaurantId,
        consentedCustomerIds,
        consentSource!.trim(),
        `Attested during import batch ${batchId}`,
        userId,
      ],
    );
  }

  let importedOrdersCount = 0;
  let importedItemsCount = 0;

  if (batch.dataset_type === 'detailed_transactions' && importableRows.length > 0) {
    const restCurrencyRes = await client.query<{ currency_code: string }>(
      'SELECT currency_code FROM public.restaurants WHERE id = $1 LIMIT 1',
      [restaurantId],
    );
    const currencyCode = restCurrencyRes.rows[0]?.currency_code.trim() || 'INR';

    const ORDER_CHUNK = 400;
    for (let i = 0; i < importableRows.length; i += ORDER_CHUNK) {
      const slice = importableRows.slice(i, i + ORDER_CHUNK);

      const orderCandidates: Array<{
        orderId: string;
        customerId: string;
        externalOrderId: string | null;
        dedupeFingerprint: string | null;
        orderDateIso: string;
        orderAmount: number;
        couponCode: string | null;
        items: Array<{ itemName: string; quantity: number }>;
      }> = [];

      for (const row of slice) {
        const n = row.normalized_data;
        const customerId = customerIdByPhone.get(n.phoneE164);
        if (!customerId || !n.orderDateIso || n.orderAmount === null) continue;
        orderCandidates.push({
          orderId: randomUUID(),
          customerId,
          externalOrderId: n.externalOrderId,
          dedupeFingerprint: n.dedupeFingerprint,
          orderDateIso: n.orderDateIso,
          orderAmount: n.orderAmount,
          couponCode: n.couponCode,
          items: n.items,
        });
      }

      if (orderCandidates.length === 0) continue;

      const orderValues: unknown[] = [];
      const orderPlaceholders: string[] = [];
      orderCandidates.forEach((o, idx) => {
        const base = idx * 10;
        orderPlaceholders.push(
          `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}::timestamptz, $${base + 8}, $${base + 9}, $${base + 10})`,
        );
        orderValues.push(
          o.orderId,
          restaurantId,
          o.customerId,
          batchId,
          o.externalOrderId,
          o.dedupeFingerprint,
          o.orderDateIso,
          o.orderAmount,
          currencyCode,
          o.couponCode,
        );
      });

      const orderRes = await client.query<{ id: string }>(
        `
        INSERT INTO public.orders (
          id,
          restaurant_id,
          customer_id,
          import_batch_id,
          external_order_id,
          dedupe_fingerprint,
          order_date,
          order_amount,
          currency_code,
          coupon_code_used
        )
        VALUES ${orderPlaceholders.join(', ')}
        ON CONFLICT DO NOTHING
        RETURNING id
        `,
        orderValues,
      );

      const insertedOrderIds = new Set(orderRes.rows.map((r) => r.id));
      importedOrdersCount += insertedOrderIds.size;

      const itemRows: Array<{ orderId: string; itemName: string; quantity: number }> = [];
      for (const candidate of orderCandidates) {
        if (!insertedOrderIds.has(candidate.orderId)) continue;
        for (const item of candidate.items) {
          itemRows.push({
            orderId: candidate.orderId,
            itemName: item.itemName,
            quantity: item.quantity,
          });
        }
      }

      if (itemRows.length > 0) {
        const ITEM_CHUNK = 500;
        for (let j = 0; j < itemRows.length; j += ITEM_CHUNK) {
          const itemSlice = itemRows.slice(j, j + ITEM_CHUNK);
          const itemValues: unknown[] = [];
          const itemPlaceholders: string[] = [];
          itemSlice.forEach((it, idx) => {
            const base = idx * 4;
            itemPlaceholders.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4})`);
            itemValues.push(restaurantId, it.orderId, it.itemName, it.quantity);
          });
          await client.query(
            `
            INSERT INTO public.order_items (restaurant_id, order_id, item_name, quantity)
            VALUES ${itemPlaceholders.join(', ')}
            `,
            itemValues,
          );
          importedItemsCount += itemSlice.length;
        }
      }
    }

    const nextRestScope = importedItemsCount > 0 ? 'full_items' : 'transactions';
    await client.query(
      `
      UPDATE public.restaurants
      SET analytics_scope = CASE
        WHEN analytics_scope = 'full_items' OR $2 = 'full_items' THEN 'full_items'
        ELSE 'transactions'
      END
      WHERE id = $1
      `,
      [restaurantId, nextRestScope],
    );

    // Match any imported coupon codes against known cafe coupons for automatic POS attribution
    await client.query(
      `
      INSERT INTO public.coupon_redemptions (
        restaurant_id,
        coupon_id,
        customer_id,
        order_id,
        redemption_source,
        order_amount,
        redeemed_at
      )
      SELECT
        o.restaurant_id,
        cp.id,
        o.customer_id,
        o.id,
        'pos_import_match',
        o.order_amount,
        o.order_date
      FROM public.orders o
      JOIN public.coupons cp
        ON cp.restaurant_id = o.restaurant_id
       AND upper(cp.code) = upper(o.coupon_code_used)
      WHERE o.restaurant_id = $1
        AND o.import_batch_id = $2
        AND o.coupon_code_used IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.coupon_redemptions cr
          WHERE cr.restaurant_id = o.restaurant_id AND cr.order_id = o.id AND cr.coupon_id = cp.id
        )
      `,
      [restaurantId, batchId],
    );
  } else if (importableRows.length > 0) {
    await client.query(
      `
      UPDATE public.restaurants
      SET analytics_scope = 'basic_only'
      WHERE id = $1 AND analytics_scope = 'none'
      `,
      [restaurantId],
    );
  }

  // Link staged import_rows to resolved customer IDs in a single bulk update
  await client.query(
    `
    UPDATE public.import_rows ir
    SET customer_id = c.id
    FROM public.customers c
    WHERE ir.import_batch_id = $1
      AND ir.restaurant_id = $2
      AND c.restaurant_id = $2
      AND ir.normalized_data IS NOT NULL
      AND ir.normalized_data->>'phoneE164' = c.phone_e164
    `,
    [batchId, restaurantId],
  );

  const intelligenceSummary = await recomputeRestaurantIntelligence(client, restaurantId);

  const nextSummary = {
    ...batch.summary,
    importedCustomersCount: uniqueCustomers.length,
    importedOrdersCount,
    importedItemsCount,
    intelligenceSummary,
  };

  await client.query(
    `
    UPDATE public.import_batches
    SET
      status = 'completed',
      imported_customers_count = $3,
      imported_orders_count = $4,
      summary = $5::jsonb,
      completed_at = now()
    WHERE id = $1 AND restaurant_id = $2
    `,
    [
      batchId,
      restaurantId,
      uniqueCustomers.length,
      importedOrdersCount,
      JSON.stringify(nextSummary),
    ],
  );

  return {
    batchId,
    status: 'completed',
    importedCustomersCount: uniqueCustomers.length,
    importedOrdersCount,
    importedItemsCount,
    intelligenceSummary,
  };
}
