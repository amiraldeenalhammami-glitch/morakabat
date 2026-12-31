import ExcelJS from 'exceljs';

export type ExcelTheme = 'navy' | 'emerald' | 'amber' | 'rose' | 'indigo' | 'purple';

export interface ExcelColumnDef {
  header: string;
  key: string;
  align?: 'right' | 'center' | 'left';
  minWidth?: number;
  maxWidth?: number;
  numFmt?: string;
  isStatus?: boolean;
  wrapText?: boolean;
}

export type ExcelRowInput =
  | { kind: 'section'; label: string }
  | { kind: 'data'; values: Record<string, string | number | null | undefined>; statusOverride?: 'green' | 'amber' | 'rose' | 'blue' | 'purple' }
  | { kind: 'total'; values: Record<string, string | number | null | undefined> };

export interface ExcelExportOptions {
  fileName: string; // Base name without .xlsx (date suffix will be appended automatically)
  sheetName: string;
  title: string;
  summaryText?: string;
  theme?: ExcelTheme;
  columns: ExcelColumnDef[];
  rows: ExcelRowInput[];
  includeDateInFileName?: boolean;
}

interface ThemePalette {
  titleBg: string;
  headerBg: string;
  summaryBg: string;
  summaryText: string;
  sectionBg: string;
  sectionText: string;
  accentBorder: string;
}

const NAVY_HEADER = 'FF1E3A5F';
const FONT_FAMILY = 'Tahoma';

const THEME_PALETTES: Record<ExcelTheme, ThemePalette> = {
  navy: {
    titleBg: 'FF0F172A',
    headerBg: NAVY_HEADER,
    summaryBg: 'FFEFF6FF',
    summaryText: 'FF1E3A5F',
    sectionBg: 'FFDBEAFE',
    sectionText: 'FF1E3A8A',
    accentBorder: 'FF3B82F6',
  },
  emerald: {
    titleBg: 'FF0F172A',
    headerBg: NAVY_HEADER,
    summaryBg: 'FFECFDF5',
    summaryText: 'FF065F46',
    sectionBg: 'FFD1FAE5',
    sectionText: 'FF065F46',
    accentBorder: 'FF10B981',
  },
  amber: {
    titleBg: 'FF0F172A',
    headerBg: NAVY_HEADER,
    summaryBg: 'FFFFFBEB',
    summaryText: 'FF92400E',
    sectionBg: 'FFFEF3C7',
    sectionText: 'FF92400E',
    accentBorder: 'FFF59E0B',
  },
  rose: {
    titleBg: 'FF0F172A',
    headerBg: NAVY_HEADER,
    summaryBg: 'FFFFF1F2',
    summaryText: 'FF9F1239',
    sectionBg: 'FFFFE4E6',
    sectionText: 'FF9F1239',
    accentBorder: 'FFF43F5E',
  },
  indigo: {
    titleBg: 'FF0F172A',
    headerBg: NAVY_HEADER,
    summaryBg: 'FFEEF2FF',
    summaryText: 'FF3730A3',
    sectionBg: 'FFE0E7FF',
    sectionText: 'FF3730A3',
    accentBorder: 'FF6366F1',
  },
  purple: {
    titleBg: 'FF0F172A',
    headerBg: NAVY_HEADER,
    summaryBg: 'FFFAF5FF',
    summaryText: 'FF6B21A8',
    sectionBg: 'FFF3E8FF',
    sectionText: 'FF6B21A8',
    accentBorder: 'FFA855F7',
  },
};

const BADGE_STYLES = {
  green: { bg: 'FFE6F4EA', fg: 'FF137333' },
  amber: { bg: 'FFFEF7E0', fg: 'FFB06000' },
  rose: { bg: 'FFFCE8E6', fg: 'FFC5221F' },
  blue: { bg: 'FFE8F0FE', fg: 'FF1967D2' },
  purple: { bg: 'FFF3E8FD', fg: 'FF7627BB' },
} as const;

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
};

const HEADER_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'medium', color: { argb: 'FF0F172A' } },
  left: { style: 'thin', color: { argb: 'FF475569' } },
  bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
  right: { style: 'thin', color: { argb: 'FF475569' } },
};

export function getExportDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getExportDateTimeDisplay(date: Date = new Date()): string {
  try {
    return date.toLocaleString('ar-SY', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return getExportDateString(date);
  }
}

function sanitizeSheetName(name: string): string {
  const cleaned = name.replace(/[:\\/?*[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  return (cleaned || 'تقرير').slice(0, 31);
}

function sanitizeFileName(name: string): string {
  return name
    .replace(/\.xlsx$/i, '')
    .replace(/\.csv$/i, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

function estimateVisualWidth(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const text = String(value);
  if (!text) return 0;
  const lines = text.split(/\r?\n/);
  let maxLen = 0;
  for (const line of lines) {
    let score = 0;
    for (const ch of line) {
      // Arabic characters and wide symbols generally render slightly wider than ASCII in Tahoma
      if (/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(ch)) {
        score += 1.25;
      } else if (/[A-Z@WM]/.test(ch)) {
        score += 1.15;
      } else {
        score += 0.95;
      }
    }
    if (score > maxLen) maxLen = score;
  }
  return maxLen;
}

function resolveStatusBadge(
  rawValue: unknown
): (typeof BADGE_STYLES)[keyof typeof BADGE_STYLES] | null {
  if (rawValue === null || rawValue === undefined) return null;
  const text = String(rawValue).trim();
  if (!text) return null;

  // Percentage matching (e.g. "100%", "65%", "0%")
  const pctMatch = /^(\d{1,3}(?:\.\d+)?)\s*%$/.exec(text);
  if (pctMatch) {
    const pct = parseFloat(pctMatch[1]);
    if (pct >= 100) return BADGE_STYLES.green;
    if (pct > 0) return BADGE_STYLES.amber;
    return BADGE_STYLES.rose;
  }

  if (
    text.includes('حاضر') ||
    text === 'مكتمل' ||
    text.includes('مكتمل') && !text.includes('غير') ||
    text === 'نشط'
  ) {
    return BADGE_STYLES.green;
  }
  if (
    text.includes('غائب') ||
    text.includes('غير نشط')
  ) {
    return BADGE_STYLES.rose;
  }
  if (
    text.includes('غير مكتمل') ||
    text.includes('قيد الانتظار') ||
    text.includes('لم يُحجز') ||
    text.includes('لا يوجد مراقبون')
  ) {
    return BADGE_STYLES.amber;
  }
  if (text.includes('مشرف قاعات') || text.includes('هيئة تدريسية')) {
    return BADGE_STYLES.blue;
  }
  if (text.includes('أمين قاعة') || text.includes('هيئة فنية')) {
    return BADGE_STYLES.purple;
  }

  return null;
}

function estimateRowHeight(
  values: Record<string, unknown>,
  columns: ExcelColumnDef[],
  colWidths: number[]
): number {
  let maxLines = 1;
  columns.forEach((col, idx) => {
    const raw = values[col.key];
    if (raw === null || raw === undefined) return;
    const text = String(raw);
    if (!text) return;
    const usableWidth = Math.max(8, colWidths[idx] - 3);
    const segments = text.split(/\r?\n/);
    let totalLines = 0;
    for (const seg of segments) {
      const segWidth = estimateVisualWidth(seg);
      totalLines += Math.max(1, Math.ceil(segWidth / usableWidth));
    }
    if (totalLines > maxLines) maxLines = totalLines;
  });
  return Math.max(24, Math.min(96, 10 + maxLines * 15));
}

export async function exportToExcel(options: ExcelExportOptions): Promise<void> {
  const {
    fileName,
    sheetName,
    title,
    summaryText,
    theme = 'navy',
    columns,
    rows,
    includeDateInFileName = true,
  } = options;

  const palette = THEME_PALETTES[theme];
  const colCount = Math.max(1, columns.length);
  const now = new Date();
  const dateDisplay = getExportDateTimeDisplay(now);
  const dateFileSuffix = getExportDateString(now);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'نظام إدارة المراقبات والامتحانات';
  workbook.lastModifiedBy = 'نظام إدارة المراقبات والامتحانات';
  workbook.created = now;
  workbook.modified = now;

  const worksheet = workbook.addWorksheet(sanitizeSheetName(sheetName), {
    views: [
      {
        rightToLeft: true,
        state: 'frozen',
        ySplit: summaryText ? 3 : 2,
        showGridLines: true,
      },
    ],
  });

  // Set column keys first (without triggering ExcelJS auto-headers row 1)
  worksheet.columns = columns.map((col) => ({
    key: col.key,
    width: Math.max(12, col.minWidth ?? 12),
  }));

  // ── Row 1: Main Title Banner ─────────────────────────────────────────────
  const titleRow = worksheet.addRow([`${title}   |   تاريخ التصدير: ${dateDisplay}`]);
  worksheet.mergeCells(1, 1, 1, colCount);
  titleRow.height = 38;
  const titleCell = worksheet.getCell(1, 1);
  titleCell.font = {
    name: FONT_FAMILY,
    size: 14,
    bold: true,
    color: { argb: 'FFFFFFFF' },
  };
  titleCell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: palette.titleBg },
  };
  titleCell.alignment = {
    horizontal: 'center',
    vertical: 'middle',
    readingOrder: 'rtl',
    wrapText: true,
  };
  for (let c = 1; c <= colCount; c++) {
    worksheet.getCell(1, c).border = {
      top: { style: 'medium', color: { argb: palette.titleBg } },
      bottom: { style: 'medium', color: { argb: palette.accentBorder } },
      left: { style: 'thin', color: { argb: palette.titleBg } },
      right: { style: 'thin', color: { argb: palette.titleBg } },
    };
  }

  // ── Row 2 (Optional): Summary / KPI Strip ────────────────────────────────
  let headerRowNumber = 2;
  if (summaryText) {
    headerRowNumber = 3;
    const summaryRow = worksheet.addRow([summaryText]);
    worksheet.mergeCells(2, 1, 2, colCount);
    summaryRow.height = 26;
    const summaryCell = worksheet.getCell(2, 1);
    summaryCell.font = {
      name: FONT_FAMILY,
      size: 10.5,
      bold: true,
      color: { argb: palette.summaryText },
    };
    summaryCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: palette.summaryBg },
    };
    summaryCell.alignment = {
      horizontal: 'center',
      vertical: 'middle',
      readingOrder: 'rtl',
      wrapText: true,
    };
    for (let c = 1; c <= colCount; c++) {
      worksheet.getCell(2, c).border = {
        top: { style: 'thin', color: { argb: palette.accentBorder } },
        bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      };
    }
  }

  // ── Header Row ───────────────────────────────────────────────────────────
  const headerRow = worksheet.addRow(columns.map((c) => c.header));
  headerRow.height = 30;
  for (let c = 1; c <= colCount; c++) {
    const cell = worksheet.getCell(headerRowNumber, c);
    cell.font = {
      name: FONT_FAMILY,
      size: 11,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: palette.headerBg },
    };
    cell.alignment = {
      horizontal: 'center',
      vertical: 'middle',
      readingOrder: 'rtl',
      wrapText: true,
    };
    cell.border = HEADER_BORDER;
  }

  // Pre-compute column widths before rendering rows so row heights match wrapped text accurately
  const colWidths = columns.map((col) => {
    let maxVisual = estimateVisualWidth(col.header) + 3;
    for (const r of rows) {
      if (r.kind === 'section') continue;
      const v = r.values[col.key];
      const w = estimateVisualWidth(v);
      if (w > maxVisual) maxVisual = w;
    }
    const minW = col.minWidth ?? 13;
    const maxW = col.maxWidth ?? 52;
    return Math.min(maxW, Math.max(minW, Math.ceil(maxVisual + 5)));
  });

  colWidths.forEach((width, idx) => {
    worksheet.getColumn(idx + 1).width = width;
  });

  // ── Data, Section & Total Rows ───────────────────────────────────────────
  let dataIndex = 0;
  for (const rowInput of rows) {
    if (rowInput.kind === 'section') {
      const secRow = worksheet.addRow([rowInput.label]);
      const rNum = secRow.number;
      worksheet.mergeCells(rNum, 1, rNum, colCount);
      secRow.height = 26;
      const secCell = worksheet.getCell(rNum, 1);
      secCell.font = {
        name: FONT_FAMILY,
        size: 10.5,
        bold: true,
        color: { argb: palette.sectionText },
      };
      secCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: palette.sectionBg },
      };
      secCell.alignment = {
        horizontal: 'right',
        vertical: 'middle',
        readingOrder: 'rtl',
        indent: 1,
      };
      for (let c = 1; c <= colCount; c++) {
        worksheet.getCell(rNum, c).border = {
          top: { style: 'thin', color: { argb: palette.accentBorder } },
          bottom: { style: 'thin', color: { argb: palette.accentBorder } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        };
      }
      dataIndex = 0; // Reset zebra striping inside each section
      continue;
    }

    const rowValues = columns.map((col) => {
      const val = rowInput.values[col.key];
      return val === undefined || val === null ? '' : val;
    });

    const addedRow = worksheet.addRow(rowValues);
    const rNum = addedRow.number;

    if (rowInput.kind === 'total') {
      addedRow.height = 28;
      for (let c = 1; c <= colCount; c++) {
        const col = columns[c - 1];
        const cell = worksheet.getCell(rNum, c);
        cell.font = {
          name: FONT_FAMILY,
          size: 10.5,
          bold: true,
          color: { argb: palette.summaryText },
        };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: palette.summaryBg },
        };
        cell.alignment = {
          horizontal: col.align ?? 'center',
          vertical: 'middle',
          readingOrder: 'rtl',
          wrapText: true,
        };
        cell.border = {
          top: { style: 'medium', color: { argb: palette.accentBorder } },
          bottom: { style: 'medium', color: { argb: palette.accentBorder } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        };
        if (col.numFmt && typeof cell.value === 'number') {
          cell.numFmt = col.numFmt;
        }
      }
      continue;
    }

    // Standard data row with Zebra Striping
    const isAlt = dataIndex % 2 === 1;
    const baseBg = isAlt ? 'FFF8FAFC' : 'FFFFFFFF';
    addedRow.height = estimateRowHeight(rowInput.values, columns, colWidths);

    for (let c = 1; c <= colCount; c++) {
      const col = columns[c - 1];
      const cell = worksheet.getCell(rNum, c);
      const badge = col.isStatus
        ? rowInput.statusOverride
          ? BADGE_STYLES[rowInput.statusOverride]
          : resolveStatusBadge(cell.value)
        : null;

      cell.font = {
        name: FONT_FAMILY,
        size: 10,
        bold: Boolean(badge),
        color: { argb: badge ? badge.fg : 'FF0F172A' },
      };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: badge ? badge.bg : baseBg },
      };
      cell.alignment = {
        horizontal: col.align ?? (typeof cell.value === 'number' ? 'center' : 'right'),
        vertical: 'middle',
        readingOrder: col.align === 'left' ? 'ltr' : 'rtl',
        wrapText: col.wrapText !== false,
      };
      cell.border = THIN_BORDER;

      if (col.numFmt && typeof cell.value === 'number') {
        cell.numFmt = col.numFmt;
      }
    }

    dataIndex += 1;
  }

  // Empty state row if no rows provided
  if (rows.length === 0) {
    const emptyRow = worksheet.addRow(['لا توجد بيانات متاحة للتصدير حالياً.']);
    worksheet.mergeCells(emptyRow.number, 1, emptyRow.number, colCount);
    emptyRow.height = 30;
    const emptyCell = worksheet.getCell(emptyRow.number, 1);
    emptyCell.font = {
      name: FONT_FAMILY,
      size: 10,
      italic: true,
      color: { argb: 'FF64748B' },
    };
    emptyCell.alignment = {
      horizontal: 'center',
      vertical: 'middle',
      readingOrder: 'rtl',
    };
    for (let c = 1; c <= colCount; c++) {
      worksheet.getCell(emptyRow.number, c).border = THIN_BORDER;
    }
  }

  // ── AutoFilter on Header Row ─────────────────────────────────────────────
  const lastRowNum = Math.max(headerRowNumber, worksheet.rowCount);
  worksheet.autoFilter = {
    from: { row: headerRowNumber, column: 1 },
    to: { row: lastRowNum, column: colCount },
  };

  // ── Print Setup (A4 Landscape, fit to 1 page wide, repeat header row) ───
  worksheet.pageSetup = {
    paperSize: 9, // A4
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: {
      left: 0.35,
      right: 0.35,
      top: 0.45,
      bottom: 0.45,
      header: 0.2,
      footer: 0.2,
    },
    printTitlesRow: `${headerRowNumber}:${headerRowNumber}`,
  };

  worksheet.headerFooter = {
    oddFooter: `&L&"Tahoma"&8${dateDisplay}&R&"Tahoma"&8صفحة &P من &N`,
  };

  // ── Generate Buffer & Trigger Browser Download ───────────────────────────
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeBase = sanitizeFileName(fileName) || 'report';
  const finalFileName = includeDateInFileName
    ? `${safeBase}_${dateFileSuffix}.xlsx`
    : `${safeBase}.xlsx`;

  link.href = url;
  link.setAttribute('download', finalFileName);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  // Release object URL after browser initiates download
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
