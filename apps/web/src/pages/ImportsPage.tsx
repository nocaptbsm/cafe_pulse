import {
  STANDARD_IMPORT_FIELDS,
  type DatasetType,
  type StandardImportField,
} from '@cafepulse/shared/constants';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  History,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest, apiUpload, downloadAuthenticatedCsv } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  fetchWithCache,
  getCachedQueryData,
  invalidateRestaurantCache,
} from '../lib/cache';

interface MappingProfile {
  id: string;
  name: string;
  datasetType: DatasetType;
  columnMappings: Record<string, string>;
  dateFormat: 'auto' | 'DMY' | 'MDY' | 'YMD';
}

interface InspectResponse {
  fileName: string;
  headers: string[];
  totalRows: number;
  sampleRows: Array<Record<string, unknown>>;
  suggestedMapping: Partial<Record<StandardImportField, string>>;
  detectedDatasetType: DatasetType;
}

interface PreviewResponse {
  batch: {
    id: string;
    fileName: string;
    datasetType: DatasetType;
    status: string;
    totalRows: number;
    validRows: number;
    warningRows: number;
    errorRows: number;
    skippedDuplicateRows: number;
  };
  summary: {
    uniqueCustomersInFile: number;
    newCustomerCandidates: number;
    existingCustomerMatches: number;
    multiTransactionCustomers: number;
  };
  previewRows: Array<{
    rowNumber: number;
    status: 'valid' | 'warning' | 'error' | 'skipped_duplicate';
    errorMessages: string[];
    rawData: Record<string, unknown>;
    normalizedData: {
      phoneE164: string;
      customerName: string | null;
      orderDateIso: string | null;
      orderAmount: number | null;
    } | null;
  }>;
}

interface BatchItem {
  id: string;
  fileName: string;
  datasetType: string;
  status: string;
  consentAttested: boolean;
  consentSource: string | null;
  totalRows: number;
  validRows: number;
  warningRows: number;
  errorRows: number;
  importedCustomersCount: number;
  importedOrdersCount: number;
  createdAt: string;
}

const FIELD_LABELS: Record<StandardImportField, { label: string; hint: string }> = {
  phone_number: { label: 'Phone Number *', hint: 'Required for deduplication & WhatsApp' },
  customer_name: { label: 'Customer Name', hint: 'Used for search & template {{1}}' },
  order_date: { label: 'Order Date', hint: 'Required for transaction exports' },
  order_amount: { label: 'Order Amount', hint: 'Required for spend & AOV' },
  order_id: { label: 'Order / Bill ID', hint: 'Prevents duplicate order imports' },
  items: { label: 'Items Ordered', hint: 'Comma-separated or single dish' },
  quantity: { label: 'Quantity', hint: 'Optional item count' },
  birthday: { label: 'Birthday / DOB', hint: 'Unlocks birthday campaigns' },
  email: { label: 'Email', hint: 'Optional profile field' },
  customer_id: { label: 'External Customer ID', hint: 'POS reference ID' },
  coupon_code: { label: 'Coupon Code Used', hint: 'Matches campaign redemptions' },
};

function triggerSampleCsvDownload(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function ImportsPage() {
  const { activeRestaurant, token, refreshProfile } = useAuth();
  const restaurantId = activeRestaurant?.id;
  const [batches, setBatches] = useState<BatchItem[]>(
    () =>
      (restaurantId
        ? getCachedQueryData<{ batches: BatchItem[] }>(`r:${restaurantId}:imports`)?.data.batches
        : undefined) ?? [],
  );
  const [profiles, setProfiles] = useState<MappingProfile[]>(
    () =>
      (restaurantId
        ? getCachedQueryData<{ profiles: MappingProfile[] }>(
            `r:${restaurantId}:import-profiles`,
          )?.data.profiles
        : undefined) ?? [],
  );
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [inspection, setInspection] = useState<InspectResponse | null>(null);
  const [datasetType, setDatasetType] = useState<DatasetType>('detailed_transactions');
  const [columnMapping, setColumnMapping] = useState<Partial<Record<StandardImportField, string>>>(
    {},
  );
  const [dateFormat, setDateFormat] = useState<'auto' | 'DMY' | 'MDY' | 'YMD'>('auto');
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [preview, setPreview] = useState<PreviewResponse | null>(null);

  const [consentPosture, setConsentPosture] = useState<'pending' | 'opted_in'>('pending');
  const [consentSource, setConsentSource] = useState('');
  const [saveProfileName, setSaveProfileName] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadImportsData = useCallback(
    async (force = false) => {
      if (!activeRestaurant || !token) return;
      const [batchRes, profileRes] = await Promise.all([
        fetchWithCache(
          `r:${activeRestaurant.id}:imports`,
          () =>
            apiRequest<{ batches: BatchItem[] }>(
              `/api/v1/restaurants/${activeRestaurant.id}/imports`,
              { token },
            ),
          { force, staleTimeMs: 30_000 },
        ),
        fetchWithCache(
          `r:${activeRestaurant.id}:import-profiles`,
          () =>
            apiRequest<{ profiles: MappingProfile[] }>(
              `/api/v1/restaurants/${activeRestaurant.id}/imports/profiles`,
              { token },
            ),
          { force, staleTimeMs: 60_000 },
        ),
      ]);
      setBatches(batchRes.batches);
      setProfiles(profileRes.profiles);
    },
    [activeRestaurant, token],
  );

  useEffect(() => {
    loadImportsData().catch((err) => {
      setError(err instanceof Error ? err.message : 'Failed to load import history');
    });
  }, [loadImportsData]);

  async function handleInspectFile(file: File) {
    if (!activeRestaurant || !token) return;
    setSelectedFile(file);
    setPreview(null);
    setSuccessMsg(null);
    setError(null);
    setBusy(true);

    try {
      const form = new FormData();
      form.append('file', file);
      const res = await apiUpload<InspectResponse>(
        `/api/v1/restaurants/${activeRestaurant.id}/imports/inspect`,
        form,
        token,
      );
      setInspection(res);
      setDatasetType(res.detectedDatasetType);
      setColumnMapping(res.suggestedMapping);
      setSelectedProfileId('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to inspect spreadsheet');
      setInspection(null);
    } finally {
      setBusy(false);
    }
  }

  function applySavedProfile(profileId: string) {
    setSelectedProfileId(profileId);
    const prof = profiles.find((p) => p.id === profileId);
    if (!prof || !inspection) return;
    const headerSet = new Set(inspection.headers);
    const filtered: Partial<Record<StandardImportField, string>> = {};
    for (const [k, v] of Object.entries(prof.columnMappings)) {
      if (headerSet.has(v)) {
        filtered[k as StandardImportField] = v;
      }
    }
    setDatasetType(prof.datasetType);
    setDateFormat(prof.dateFormat);
    setColumnMapping(filtered);
  }

  async function handleRunPreview(e: React.FormEvent) {
    e.preventDefault();
    if (!activeRestaurant || !token || !selectedFile) return;
    setError(null);
    setBusy(true);

    try {
      const cleanedMapping: Record<string, string> = {};
      for (const [k, v] of Object.entries(columnMapping)) {
        if (v) cleanedMapping[k] = v;
      }
      const form = new FormData();
      form.append('file', selectedFile);
      form.append('datasetType', datasetType);
      form.append('columnMapping', JSON.stringify(cleanedMapping));
      form.append('dateFormat', dateFormat);
      if (selectedProfileId) {
        form.append('mappingProfileId', selectedProfileId);
      }

      const res = await apiUpload<PreviewResponse>(
        `/api/v1/restaurants/${activeRestaurant.id}/imports/preview`,
        form,
        token,
      );
      setPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Validation preview failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmImport() {
    if (!activeRestaurant || !token || !preview) return;
    setError(null);
    setBusy(true);

    try {
      const res = await apiRequest<{
        importedCustomersCount: number;
        importedOrdersCount: number;
      }>(`/api/v1/restaurants/${activeRestaurant.id}/imports/${preview.batch.id}/confirm`, {
        method: 'POST',
        token,
        body: {
          consentPosture,
          consentSource: consentPosture === 'opted_in' ? consentSource : undefined,
          saveMappingProfileName: saveProfileName.trim() || undefined,
        },
      });

      setSuccessMsg(
        `Import completed: ${res.importedCustomersCount} customers synced and ${res.importedOrdersCount} orders recorded. RFM segments refreshed.`,
      );
      setPreview(null);
      setInspection(null);
      setSelectedFile(null);
      setSaveProfileName('');
      invalidateRestaurantCache(activeRestaurant.id);
      await Promise.all([loadImportsData(true), refreshProfile(token)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import confirmation failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold text-[#241913]">Data Imports</h1>
          <p className="text-sm text-[#6D5B4C] mt-1">
            Upload customer lists or POS billing exports with validation preview and explicit
            consent tracking.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              void downloadAuthenticatedCsv(
                `/api/v1/restaurants/${activeRestaurant!.id}/imports/sample.xlsx?kind=transactions`,
                'cafepulse_pos_transactions_sample.xlsx',
                token,
              )
            }
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#2C1E16] px-3.5 py-2 text-xs font-semibold text-[#FAF7F2] hover:bg-[#3F2C21]"
          >
            <Download className="h-3.5 w-3.5" />
            Sample POS (.xlsx)
          </button>
          <button
            type="button"
            onClick={() =>
              void downloadAuthenticatedCsv(
                `/api/v1/restaurants/${activeRestaurant!.id}/imports/sample.xlsx?kind=basic`,
                'cafepulse_basic_customers_sample.xlsx',
                token,
              )
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#DFD3C3] bg-white px-3 py-2 text-xs font-semibold text-[#5C4B3E] hover:bg-[#FAF7F2]"
          >
            <Download className="h-3.5 w-3.5" />
            Sample Customers (.xlsx)
          </button>
          <button
            type="button"
            onClick={() =>
              triggerSampleCsvDownload(
                'sample_pos_transactions.csv',
                [
                  'Bill_No,Customer_Name,Mobile_Number,Bill_Date,Net_Amount,Items,DOB',
                  'INV-1001,Rahul Sharma,9876543210,2026-12-28,450,Cold Brew x1,1996-05-14',
                  'INV-1002,Rahul Sharma,9876543210,2026-12-30,620,"Cappuccino, Croissant",1996-05-14',
                  'INV-1003,Priya Nair,09811122334,15/11/2026,₹ 800,Matcha Latte,1998-09-21',
                  'INV-1004,Aman Verma,+919900112233,01/10/2026,350,Espresso,',
                ].join('\n'),
              )
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#DFD3C3] bg-white px-3 py-2 text-xs font-semibold text-[#5C4B3E] hover:bg-[#FAF7F2]"
          >
            <Download className="h-3.5 w-3.5" />
            Sample POS (.csv)
          </button>
        </div>
      </div>

      {successMsg && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-4 text-sm text-emerald-900 flex items-center gap-2.5">
          <CheckCircle2 className="h-5 w-5 text-emerald-700 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {error && (
        <div className="rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-800 flex items-center gap-2.5">
          <AlertTriangle className="h-5 w-5 text-red-700 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Step 1: File Picker */}
      <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Upload className="h-4 w-4 text-[#B45309]" />
          <h2 className="font-display text-lg font-bold">1. Upload CSV or Excel (.xlsx) Export</h2>
        </div>

        <label className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[#DFD3C3] bg-[#FAF7F2] px-6 py-8 cursor-pointer hover:border-[#B45309] transition-colors">
          <FileSpreadsheet className="h-8 w-8 text-[#B45309] mb-2" />
          <span className="text-sm font-semibold text-[#241913]">
            {selectedFile ? selectedFile.name : 'Choose a .csv or .xlsx POS / customer file'}
          </span>
          <span className="text-xs text-[#7B6859] mt-1">
            Files are validated in a preview step before any database changes occur.
          </span>
          <input
            type="file"
            accept=".csv,.xlsx,.xlsv,.tsv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleInspectFile(f);
            }}
          />
        </label>
      </section>

      {/* Step 2: Column Mapping */}
      {inspection && !preview && (
        <form
          onSubmit={(e) => void handleRunPreview(e)}
          className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold">
                2. Confirm Dataset Mode &amp; Column Mapping
              </h2>
              <p className="text-xs text-[#7B6859] mt-0.5">
                Detected {inspection.totalRows} non-empty rows and {inspection.headers.length}{' '}
                columns.
              </p>
            </div>
            {profiles.length > 0 && (
              <select
                value={selectedProfileId}
                onChange={(e) => applySavedProfile(e.target.value)}
                className="rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 text-xs font-semibold"
              >
                <option value="">Load saved mapping profile...</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.datasetType})
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setDatasetType('detailed_transactions')}
              className={`text-left rounded-xl border p-4 ${
                datasetType === 'detailed_transactions'
                  ? 'border-[#B45309] bg-[#FDF6ED] ring-1 ring-[#B45309]'
                  : 'border-[#E5DACB] bg-white'
              }`}
            >
              <div className="text-sm font-semibold">Detailed POS Transactions</div>
              <div className="text-xs text-[#7B6859] mt-1">
                Requires Phone, Order Date &amp; Order Amount. Unlocks spending, AOV, recency, and
                RFM segments.
              </div>
            </button>
            <button
              type="button"
              onClick={() => setDatasetType('basic_customers')}
              className={`text-left rounded-xl border p-4 ${
                datasetType === 'basic_customers'
                  ? 'border-[#B45309] bg-[#FDF6ED] ring-1 ring-[#B45309]'
                  : 'border-[#E5DACB] bg-white'
              }`}
            >
              <div className="text-sm font-semibold">Basic Customer Contact List</div>
              <div className="text-xs text-[#7B6859] mt-1">
                Requires Phone only. Populates directory &amp; birthdays without inventing spend or
                inactivity metrics.
              </div>
            </button>
          </div>

          <div className="flex items-center gap-3">
            <label className="text-xs font-semibold text-[#5C4B3E]">Date Format Hint:</label>
            <select
              value={dateFormat}
              onChange={(e) => setDateFormat(e.target.value as typeof dateFormat)}
              className="rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-1.5 text-xs font-medium"
            >
              <option value="auto">Auto (prefers DD/MM/YYYY + ISO)</option>
              <option value="DMY">DD/MM/YYYY</option>
              <option value="MDY">MM/DD/YYYY</option>
              <option value="YMD">YYYY-MM-DD</option>
            </select>
          </div>

          <div className="overflow-x-auto border border-[#EFE7DB] rounded-xl">
            <table className="w-full text-sm">
              <thead className="bg-[#FAF7F2] text-xs text-[#7B6859] text-left">
                <tr>
                  <th className="px-4 py-2.5">CafePulse Field</th>
                  <th className="px-4 py-2.5">Uploaded Column</th>
                  <th className="px-4 py-2.5">Sample Value (Row 1)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE7DB]">
                {STANDARD_IMPORT_FIELDS.filter(
                  (field) =>
                    datasetType === 'detailed_transactions' ||
                    ['phone_number', 'customer_name', 'email', 'birthday', 'customer_id'].includes(
                      field,
                    ),
                ).map((field) => {
                  const mappedHeader = columnMapping[field] ?? '';
                  const sampleVal = mappedHeader
                    ? inspection.sampleRows[0]?.[mappedHeader]
                    : undefined;
                  return (
                    <tr key={field}>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-[#241913]">{FIELD_LABELS[field].label}</div>
                        <div className="text-[11px] text-[#7B6859]">{FIELD_LABELS[field].hint}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <select
                          value={mappedHeader}
                          onChange={(e) =>
                            setColumnMapping((prev) => ({
                              ...prev,
                              [field]: e.target.value || undefined,
                            }))
                          }
                          className="w-full max-w-xs rounded-lg border border-[#DFD3C3] bg-[#FAF7F2] px-2.5 py-1.5 text-xs"
                        >
                          <option value="">— Not mapped —</option>
                          {inspection.headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-4 py-2.5 font-mono-code text-xs text-[#5C4B3E]">
                        {sampleVal !== undefined && sampleVal !== '' ? String(sampleVal) : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="rounded-xl bg-[#2C1E16] px-5 py-2.5 text-sm font-semibold text-[#FAF7F2] hover:bg-[#3F2C21] disabled:opacity-60"
          >
            {busy ? 'Validating rows...' : 'Validate & Preview Import'}
          </button>
        </form>
      )}

      {/* Step 3: Dry-run Preview & Consent Confirmation */}
      {preview && (
        <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold">
                3. Validation Preview &amp; Consent Attestation
              </h2>
              <p className="text-xs text-[#7B6859] mt-0.5">
                File: <span className="font-semibold">{preview.batch.fileName}</span> · Mode:{' '}
                {preview.batch.datasetType}
              </p>
            </div>
            {(preview.batch.errorRows > 0 ||
              preview.batch.warningRows > 0 ||
              preview.batch.skippedDuplicateRows > 0) && (
              <button
                type="button"
                onClick={() =>
                  void downloadAuthenticatedCsv(
                    `/api/v1/restaurants/${activeRestaurant!.id}/imports/${preview.batch.id}/errors.csv`,
                    `issues-${preview.batch.fileName}.csv`,
                    token,
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-1.5 text-xs font-semibold text-[#5C4B3E]"
              >
                <Download className="h-3.5 w-3.5" />
                Download Issues CSV
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3">
              <div className="text-[11px] font-semibold text-emerald-800">Valid Rows</div>
              <div className="text-xl font-bold font-mono-code text-emerald-900">
                {preview.batch.validRows}
              </div>
            </div>
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3">
              <div className="text-[11px] font-semibold text-amber-800">Warnings</div>
              <div className="text-xl font-bold font-mono-code text-amber-900">
                {preview.batch.warningRows}
              </div>
            </div>
            <div className="rounded-xl bg-red-50 border border-red-200 p-3">
              <div className="text-[11px] font-semibold text-red-800">Errors (Skipped)</div>
              <div className="text-xl font-bold font-mono-code text-red-900">
                {preview.batch.errorRows}
              </div>
            </div>
            <div className="rounded-xl bg-[#FAF7F2] border border-[#E5DACB] p-3">
              <div className="text-[11px] font-semibold text-[#7B6859]">Duplicate Orders</div>
              <div className="text-xl font-bold font-mono-code text-[#241913]">
                {preview.batch.skippedDuplicateRows}
              </div>
            </div>
            <div className="rounded-xl bg-[#FAF7F2] border border-[#E5DACB] p-3">
              <div className="text-[11px] font-semibold text-[#7B6859]">Unique Guests</div>
              <div className="text-xl font-bold font-mono-code text-[#241913]">
                {preview.summary.uniqueCustomersInFile}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto border border-[#EFE7DB] rounded-xl max-h-72 overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#FAF7F2] text-[#7B6859] text-left sticky top-0">
                <tr>
                  <th className="px-3 py-2">Row</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Normalized Phone</th>
                  <th className="px-3 py-2">Guest</th>
                  <th className="px-3 py-2">Amount</th>
                  <th className="px-3 py-2">Notes / Validation Issues</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE7DB]">
                {preview.previewRows.map((r) => (
                  <tr key={r.rowNumber}>
                    <td className="px-3 py-2 font-mono-code">{r.rowNumber}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          r.status === 'valid'
                            ? 'bg-emerald-100 text-emerald-800'
                            : r.status === 'warning' || r.status === 'skipped_duplicate'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono-code">
                      {r.normalizedData?.phoneE164 ?? '—'}
                    </td>
                    <td className="px-3 py-2">{r.normalizedData?.customerName ?? '—'}</td>
                    <td className="px-3 py-2 font-mono-code">
                      {r.normalizedData?.orderAmount !== null &&
                      r.normalizedData?.orderAmount !== undefined
                        ? r.normalizedData.orderAmount
                        : '—'}
                    </td>
                    <td className="px-3 py-2 text-[#5C4B3E]">
                      {r.errorMessages.length > 0 ? r.errorMessages.join('; ') : 'Ready'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="rounded-2xl border border-[#E5C9A8] bg-[#FDF6ED] p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#241913]">
              <ShieldCheck className="h-4 w-4 text-[#B45309]" />
              Marketing Consent Posture for Imported Guests
            </div>
            <div className="space-y-2 text-xs">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="radio"
                  name="consentPosture"
                  checked={consentPosture === 'pending'}
                  onChange={() => setConsentPosture('pending')}
                  className="mt-0.5"
                />
                <span>
                  <strong>Pending Consent (Safe Default):</strong> Import guests into analytics and
                  directory only. Exclude from promotional WhatsApp campaigns until opt-in is
                  explicitly recorded.
                </span>
              </label>
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="radio"
                  name="consentPosture"
                  checked={consentPosture === 'opted_in'}
                  onChange={() => setConsentPosture('opted_in')}
                  className="mt-0.5"
                />
                <span>
                  <strong>Documented Opt-In Attested:</strong> Guests in this file explicitly
                  consented to WhatsApp offers (existing opted-out guests remain blocked).
                </span>
              </label>
            </div>
            {consentPosture === 'opted_in' && (
              <input
                type="text"
                required
                value={consentSource}
                onChange={(e) => setConsentSource(e.target.value)}
                placeholder="Consent source (e.g., POS receipt opt-in checkbox or loyalty card)"
                className="w-full rounded-xl border border-[#DFD3C3] bg-white px-3.5 py-2 text-xs"
              />
            )}
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <input
              type="text"
              value={saveProfileName}
              onChange={(e) => setSaveProfileName(e.target.value)}
              placeholder="Optional: save mapping profile (e.g. Petpooja POS)"
              className="rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3.5 py-2 text-xs sm:w-72"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="rounded-xl border border-[#DFD3C3] bg-white px-4 py-2.5 text-sm font-semibold text-[#5C4B3E]"
              >
                Back to Mapping
              </button>
              <button
                type="button"
                disabled={busy || preview.batch.validRows + preview.batch.warningRows === 0}
                onClick={() => void handleConfirmImport()}
                className="rounded-xl bg-[#2C1E16] px-5 py-2.5 text-sm font-semibold text-[#FAF7F2] hover:bg-[#3F2C21] disabled:opacity-50"
              >
                {busy ? 'Importing...' : 'Confirm & Import Records'}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Import History */}
      <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-4">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-[#B45309]" />
          <h2 className="font-display text-lg font-bold">Import History</h2>
        </div>

        {batches.length === 0 ? (
          <div className="text-sm text-[#7B6859]">No datasets imported yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-[#7B6859] text-left border-b border-[#EFE7DB]">
                <tr>
                  <th className="py-2 pr-4">File</th>
                  <th className="py-2 pr-4">Type</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">Customers</th>
                  <th className="py-2 pr-4">Orders</th>
                  <th className="py-2 pr-4">Errors</th>
                  <th className="py-2">Issues</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE7DB]">
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td className="py-2.5 pr-4 font-medium">{b.fileName}</td>
                    <td className="py-2.5 pr-4 text-xs text-[#6D5B4C]">{b.datasetType}</td>
                    <td className="py-2.5 pr-4">
                      <span className="rounded-full bg-[#F6EFE6] px-2.5 py-0.5 text-xs font-semibold">
                        {b.status}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4 font-mono-code">{b.importedCustomersCount}</td>
                    <td className="py-2.5 pr-4 font-mono-code">{b.importedOrdersCount}</td>
                    <td className="py-2.5 pr-4 font-mono-code">{b.errorRows}</td>
                    <td className="py-2.5">
                      {b.errorRows > 0 || b.warningRows > 0 ? (
                        <button
                          type="button"
                          onClick={() =>
                            void downloadAuthenticatedCsv(
                              `/api/v1/restaurants/${activeRestaurant!.id}/imports/${b.id}/errors.csv`,
                              `issues-${b.fileName}.csv`,
                              token,
                            )
                          }
                          className="text-xs font-semibold text-[#9A4A17] hover:underline"
                        >
                          Download CSV
                        </button>
                      ) : (
                        <span className="text-xs text-[#8C7766]">Clean</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
