import path from 'node:path';
import { parse as parseCsvSync } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import { AppError } from '../lib/errors.js';

export interface ParsedSpreadsheet {
  headers: string[];
  rows: Array<{ rowNumber: number; data: Record<string, unknown> }>;
}

function unwrapExcelCellValue(value: ExcelJS.CellValue): unknown {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    if ('result' in value) {
      return value.result ?? '';
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
    if ('text' in value) {
      return value.text ?? '';
    }
    if ('hyperlink' in value) {
      return value.hyperlink;
    }
  }
  return value;
}

function isRowEmpty(record: Record<string, unknown>): boolean {
  return Object.values(record).every(
    (v) => v === null || v === undefined || String(v).trim() === '',
  );
}

export async function parseSpreadsheetBuffer(
  buffer: Buffer,
  fileName: string,
): Promise<ParsedSpreadsheet> {
  const ext = path.extname(fileName).toLowerCase();

  if (ext === '.csv' || ext === '.tsv' || ext === '.txt') {
    const delimiter = ext === '.tsv' ? '\t' : ',';
    const rawRecords = parseCsvSync(buffer, {
      bom: true,
      columns: (headerRow: string[]) => headerRow.map((h, idx) => h.trim() || `Column_${idx + 1}`),
      delimiter,
      relax_column_count: true,
      skip_empty_lines: true,
      trim: true,
    }) as Array<Record<string, unknown>>;

    if (rawRecords.length === 0) {
      throw new AppError(400, 'EMPTY_FILE', 'The uploaded CSV file contains no data rows');
    }

    const headers = Object.keys(rawRecords[0]!);
    const rows = rawRecords
      .map((data, index) => ({ rowNumber: index + 2, data }))
      .filter((entry) => !isRowEmpty(entry.data));

    if (rows.length === 0) {
      throw new AppError(400, 'EMPTY_FILE', 'The uploaded CSV file contains only empty rows');
    }

    return { headers, rows };
  }

  const isZipOoxml = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;

  if (ext === '.xlsx' || (ext === '.xlsv' && isZipOoxml)) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.worksheets[0];
    if (!sheet || sheet.rowCount < 2) {
      throw new AppError(400, 'EMPTY_FILE', 'The uploaded Excel worksheet contains no data rows');
    }

    const headerRow = sheet.getRow(1);
    const headers: string[] = [];
    const colIndices: number[] = [];

    headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const text = String(unwrapExcelCellValue(cell.value) ?? '').trim();
      if (text) {
        headers.push(text);
        colIndices.push(colNumber);
      }
    });

    if (headers.length === 0) {
      throw new AppError(400, 'MISSING_HEADERS', 'Could not detect column headers in row 1');
    }

    const rows: Array<{ rowNumber: number; data: Record<string, unknown> }> = [];
    for (let r = 2; r <= sheet.rowCount; r++) {
      const row = sheet.getRow(r);
      const data: Record<string, unknown> = {};
      colIndices.forEach((colNumber, idx) => {
        const header = headers[idx]!;
        data[header] = unwrapExcelCellValue(row.getCell(colNumber).value);
      });
      if (!isRowEmpty(data)) {
        rows.push({ rowNumber: r, data });
      }
    }

    if (rows.length === 0) {
      throw new AppError(400, 'EMPTY_FILE', 'The uploaded Excel worksheet contains only empty rows');
    }

    return { headers, rows };
  }

  if (ext === '.xls') {
    throw new AppError(
      400,
      'LEGACY_XLS_UNSUPPORTED',
      'Legacy binary .xls files are not supported. Please save or export as .xlsx or .csv.',
    );
  }

  throw new AppError(
    400,
    'UNSUPPORTED_FILE_TYPE',
    'Unsupported file format. Please upload a .csv or .xlsx file.',
  );
}
