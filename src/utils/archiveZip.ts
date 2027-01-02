import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { ArchiveCycle, ExamSlot, Booking, UserProfile } from '../types';
import { getEffectiveRequiredHours, getObserverTypeDisplayLabel } from './observerRanks';

const FONT_FAMILY = 'Tahoma';
const NAVY_HEADER = 'FF1E3A5F';

function applyBaseWorksheetStyle(ws: ExcelJS.Worksheet, colCount: number, title: string, summary?: string) {
  ws.views = [{ rightToLeft: true, state: 'frozen', ySplit: summary ? 3 : 2, showGridLines: true }];

  // Row 1: Title
  const titleRow = ws.addRow([title]);
  ws.mergeCells(1, 1, 1, colCount);
  titleRow.height = 36;
  const titleCell = ws.getCell(1, 1);
  titleCell.font = { name: FONT_FAMILY, size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'rtl' };

  let headerRowIdx = 2;
  if (summary) {
    headerRowIdx = 3;
    const sumRow = ws.addRow([summary]);
    ws.mergeCells(2, 1, 2, colCount);
    sumRow.height = 24;
    const sumCell = ws.getCell(2, 1);
    sumCell.font = { name: FONT_FAMILY, size: 10.5, bold: true, color: { argb: 'FF1E3A5F' } };
    sumCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
    sumCell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'rtl' };
  }

  return headerRowIdx;
}

function styleHeaderRow(ws: ExcelJS.Worksheet, rowIdx: number, colCount: number) {
  const row = ws.getRow(rowIdx);
  row.height = 28;
  for (let c = 1; c <= colCount; c++) {
    const cell = ws.getCell(rowIdx, c);
    cell.font = { name: FONT_FAMILY, size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY_HEADER } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'rtl' };
  }
}

async function buildSlotsWorkbook(slots: ExamSlot[]): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('البرنامج الامتحاني');
  const yearNames = ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'ماجستير أكاديمي', 'ماجستير تأهيل وتخصص'];
  const years = [1, 2, 3, 4, 5, 6, 7];

  const colCount = 6;
  const hIdx = applyBaseWorksheetStyle(ws, colCount, 'النسخة المؤرشفة من البرنامج الامتحاني', `إجمالي المواد: ${slots.length}`);
  ws.addRow(['اسم المادة', 'السنة الدراسية', 'تاريخ المادة', 'وقت البدء', 'وقت الانتهاء', 'الساعات المحسوبة']);
  styleHeaderRow(ws, hIdx, colCount);

  years.forEach((yr) => {
    const yrSlots = slots.filter((s) => s.academic_year === yr).sort((a, b) => (a.exam_date || '').localeCompare(b.exam_date || ''));
    if (yrSlots.length > 0) {
      const secRow = ws.addRow([`--- مواد السنة ${yearNames[yr - 1]} (${yrSlots.length} مادة) ---`]);
      ws.mergeCells(secRow.number, 1, secRow.number, colCount);
      secRow.getCell(1).font = { name: FONT_FAMILY, bold: true, color: { argb: 'FF1E3A8A' } };
      secRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDBEAFE' } };

      yrSlots.forEach((s) => {
        ws.addRow([
          s.course_name,
          yearNames[yr - 1],
          s.exam_date,
          s.start_time,
          s.end_time || '-',
          s.duration_hours || 2,
        ]);
      });
    }
  });

  [30, 20, 16, 14, 14, 18].forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });

  return await wb.xlsx.writeBuffer();
}

async function buildAttendanceReportWorkbook(students: UserProfile[], bookings: Booking[], settings: any): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('تقرير المراقبات');
  const colCount = 9;
  const hIdx = applyBaseWorksheetStyle(ws, colCount, 'تقرير المراقبات والحضور الفعلي (مؤرشف)', `إجمالي المراقبين: ${students.length}`);
  ws.addRow([
    'اسم المراقب',
    'الصفة',
    'الرتبة',
    'القسم',
    'البريد الإلكتروني',
    'الهاتف',
    'الساعات المطلوبة',
    'الساعات المحجوزة',
    'نسبة الإنجاز',
  ]);
  styleHeaderRow(ws, hIdx, colCount);

  students.forEach((s) => {
    const uBookings = bookings.filter((b) => b.student_id === s.uid);
    const bookedHours = uBookings.reduce((sum, b) => sum + Math.abs(Number(b.booked_hours || 0)), 0);
    const required = getEffectiveRequiredHours(s, settings);
    const rate = required > 0 ? `${Math.round((bookedHours / required) * 100)}%` : '0%';
    ws.addRow([
      s.name,
      getObserverTypeDisplayLabel(s.observer_type),
      s.observer_rank || '-',
      s.department || '-',
      s.email,
      s.phone || '-',
      required,
      bookedHours,
      rate,
    ]);
  });

  [26, 22, 18, 18, 26, 16, 16, 16, 14].forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });

  return await wb.xlsx.writeBuffer();
}

async function buildComprehensiveStudentsWorkbook(students: UserProfile[], bookings: Booking[], settings: any): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('البيانات الشاملة');
  const colCount = 9;
  const hIdx = applyBaseWorksheetStyle(ws, colCount, 'البيانات الشاملة للمراقبين (مؤرشفة)', `عدد المراقبين: ${students.length}`);
  ws.addRow(['الاسم', 'الرقم الجامعي', 'القسم', 'الصفة', 'الرتبة', 'البريد', 'الهاتف', 'الساعات المنجزة', 'الساعات المطلوبة']);
  styleHeaderRow(ws, hIdx, colCount);

  students.forEach((s) => {
    const uBookings = bookings.filter((b) => b.student_id === s.uid);
    const hours = uBookings.reduce((sum, b) => sum + Math.abs(Number(b.booked_hours || 0)), 0);
    ws.addRow([
      s.name,
      s.university_id || '-',
      s.department || '-',
      getObserverTypeDisplayLabel(s.observer_type),
      s.observer_rank || '-',
      s.email,
      s.phone || '-',
      hours,
      getEffectiveRequiredHours(s, settings),
    ]);
  });

  [26, 16, 18, 22, 18, 26, 16, 16, 16].forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });

  return await wb.xlsx.writeBuffer();
}

async function buildStatusWorkbook(
  title: string,
  type: 'completed' | 'partial' | 'inactive',
  students: UserProfile[],
  bookings: Booking[],
  slots: ExamSlot[],
  settings: any
): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(title);

  if (type === 'completed') {
    const colCount = 7;
    const completedList = students.filter((s) => {
      const uBookings = bookings.filter((b) => b.student_id === s.uid);
      const booked = uBookings.reduce((sum, b) => sum + Math.abs(Number(b.booked_hours || 0)), 0);
      const req = getEffectiveRequiredHours(s, settings);
      return req > 0 && booked >= req;
    });

    const hIdx = applyBaseWorksheetStyle(ws, colCount, title, `عدد المراقبين المكتملين: ${completedList.length}`);
    ws.addRow(['اسم المراقب', 'البريد', 'الهاتف', 'المادة المحجوزة', 'تاريخ المادة', 'الساعات', 'الحالة']);
    styleHeaderRow(ws, hIdx, colCount);

    completedList.forEach((s) => {
      const uBookings = bookings.filter((b) => b.student_id === s.uid);
      if (uBookings.length === 0) {
        ws.addRow([s.name, s.email, s.phone || '-', 'لا يوجد', '-', 0, 'مكتمل']);
      } else {
        uBookings.forEach((b) => {
          ws.addRow([s.name, s.email, s.phone || '-', b.course_name, b.exam_date, b.booked_hours, 'مكتمل']);
        });
      }
    });
    [26, 26, 16, 28, 16, 14, 14].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  } else if (type === 'partial') {
    const colCount = 7;
    const partialList = students.filter((s) => {
      const uBookings = bookings.filter((b) => b.student_id === s.uid);
      const booked = uBookings.reduce((sum, b) => sum + Math.abs(Number(b.booked_hours || 0)), 0);
      const req = getEffectiveRequiredHours(s, settings);
      return booked > 0 && booked < req;
    });

    const hIdx = applyBaseWorksheetStyle(ws, colCount, title, `عدد المراقبين غير المكتملين: ${partialList.length}`);
    ws.addRow(['اسم المراقب', 'البريد', 'الهاتف', 'الساعات المطلوبة', 'الساعات المحجوزة', 'الساعات المتبقية', 'الحالة']);
    styleHeaderRow(ws, hIdx, colCount);

    partialList.forEach((s) => {
      const uBookings = bookings.filter((b) => b.student_id === s.uid);
      const booked = uBookings.reduce((sum, b) => sum + Math.abs(Number(b.booked_hours || 0)), 0);
      const req = getEffectiveRequiredHours(s, settings);
      ws.addRow([s.name, s.email, s.phone || '-', req, booked, Math.max(0, req - booked), 'غير مكتمل']);
    });
    [26, 26, 16, 16, 16, 16, 14].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  } else {
    // inactive
    const colCount = 6;
    const inactiveList = students.filter((s) => {
      const uBookings = bookings.filter((b) => b.student_id === s.uid);
      return uBookings.length === 0;
    });

    const hIdx = applyBaseWorksheetStyle(ws, colCount, title, `عدد المراقبين غير النشطين: ${inactiveList.length}`);
    ws.addRow(['اسم المراقب', 'البريد الإلكتروني', 'رقم الهاتف', 'القسم/التخصص', 'الرقم الجامعي', 'الحالة']);
    styleHeaderRow(ws, hIdx, colCount);

    inactiveList.forEach((s) => {
      ws.addRow([s.name, s.email, s.phone || '-', s.department || '-', s.university_id || '-', 'غير نشط']);
    });
    [26, 26, 16, 20, 16, 14].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  }

  return await wb.xlsx.writeBuffer();
}

export async function downloadArchiveZip(archive: ArchiveCycle): Promise<void> {
  const zip = new JSZip();

  const slots = archive.slots_snapshot || [];
  const bookings = archive.bookings_snapshot || [];
  const students = archive.students_snapshot || [];
  const settings = archive.settings_snapshot || {};

  const [
    slotsBuf,
    attendanceBuf,
    compBuf,
    completedBuf,
    partialBuf,
    inactiveBuf,
  ] = await Promise.all([
    buildSlotsWorkbook(slots),
    buildAttendanceReportWorkbook(students, bookings, settings),
    buildComprehensiveStudentsWorkbook(students, bookings, settings),
    buildStatusWorkbook('المراقبون المكتملون', 'completed', students, bookings, slots, settings),
    buildStatusWorkbook('المراقبون غير المكتملين', 'partial', students, bookings, slots, settings),
    buildStatusWorkbook('المراقبون غير النشطين', 'inactive', students, bookings, slots, settings),
  ]);

  zip.file('1_البرنامج_الامتحاني.xlsx', slotsBuf);
  zip.file('2_تقرير_المراقبات_والحضور.xlsx', attendanceBuf);
  zip.file('3_البيانات_الشاملة_للمراقبين.xlsx', compBuf);
  zip.file('4_المراقبون_المكتملون.xlsx', completedBuf);
  zip.file('5_المراقبون_غير_المكتملين.xlsx', partialBuf);
  zip.file('6_المراقبون_غير_النشطين.xlsx', inactiveBuf);

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(zipBlob);
  const link = document.createElement('a');
  const safeTitle = (archive.cycle_title || 'ارشيف_الدورة').replace(/[/\\:*?"<>|]/g, '_');
  link.href = url;
  link.setAttribute('download', `${safeTitle}.zip`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
