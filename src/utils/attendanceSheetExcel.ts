import ExcelJS from 'exceljs';
import { ExamSlot, Booking, AppSettings } from '../types';
import {
  getSlotRooms,
  buildSupervisorRoomGroups,
  getSlotDistributionAssignments,
} from './roomUtils';
import {
  getEffectiveRoomsPerSupervisor,
  getObserverTypeDisplayLabel,
  isFacultyObserver,
  isTechnicalObserver,
} from './observerRanks';

const FONT_FAMILY = 'Tahoma';
const NAVY_HEADER = 'FF1E3A5F';

export async function exportAttendanceSheetToExcel(
  slot: ExamSlot,
  allBookings: Booking[],
  settings?: AppSettings | null
): Promise<void> {
  const slotBookings = allBookings.filter((b) => b.slot_id === slot.id);
  const sortedBookings = [...slotBookings].sort((a, b) => {
    const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (timeA !== timeB) return timeA - timeB;
    return a.id.localeCompare(b.id);
  });

  const maxN = getEffectiveRoomsPerSupervisor(settings);
  const assignments = getSlotDistributionAssignments(slot, sortedBookings, maxN);
  const supervisorGroups = buildSupervisorRoomGroups(slot, maxN);
  const facultyBookings = sortedBookings.filter((b) => isFacultyObserver(b.observer_type));
  const regularBookings = sortedBookings.filter((b) => !isFacultyObserver(b.observer_type));

  const rooms = getSlotRooms(slot);
  const roomsList = rooms.length > 0 ? rooms : ['القاعة العامة'];

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'نظام إدارة المراقبات والامتحانات';
  const worksheet = workbook.addWorksheet('كشف التفقد اليدوي', {
    views: [{ rightToLeft: true, state: 'frozen', ySplit: 3, showGridLines: true }],
  });

  const colCount = 7;

  // Row 1: Title Banner
  const titleRow = worksheet.addRow([`كشف تفقد ومراقبة قاعات الامتحان — ${slot.course_name}`]);
  worksheet.mergeCells(1, 1, 1, colCount);
  titleRow.height = 36;
  const tCell = worksheet.getCell(1, 1);
  tCell.font = { name: FONT_FAMILY, size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  tCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  tCell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'rtl' };

  // Row 2: Sub-info / Exam date and times
  const yearNames = ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'ماجستير أكاديمي', 'ماجستير تأهيل وتخصص'];
  const yearStr = slot.academic_year ? yearNames[slot.academic_year - 1] : '';
  const subInfo = `التاريخ: ${slot.exam_date}   |   التوقيت: ${slot.start_time} - ${slot.end_time || '-'}   |   السنة الدراسية: ${yearStr}   |   عدد القاعات: ${roomsList.length}`;
  const subRow = worksheet.addRow([subInfo]);
  worksheet.mergeCells(2, 1, 2, colCount);
  subRow.height = 24;
  const sCell = worksheet.getCell(2, 1);
  sCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF1E3A5F' } };
  sCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
  sCell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'rtl' };

  // Row 3: Column Headers
  const headers = [
    'القاعة الامتحانية',
    'الدور',
    'اسم المكلف (المراقب/المشرف)',
    'الصفة / الرتبة',
    'حالة التكليف',
    'التوقيع اليدوي',
    'الملاحظات الميدانية',
  ];
  const hRow = worksheet.addRow(headers);
  hRow.height = 28;
  for (let c = 1; c <= colCount; c++) {
    const cell = worksheet.getCell(3, c);
    cell.font = { name: FONT_FAMILY, size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY_HEADER } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'rtl' };
    cell.border = {
      top: { style: 'medium', color: { argb: 'FF0F172A' } },
      bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
      left: { style: 'thin', color: { argb: 'FF475569' } },
      right: { style: 'thin', color: { argb: 'FF475569' } },
    };
  }

  const thinBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  };

  const addDataRow = (
    room: string,
    role: string,
    name: string,
    typeRank: string,
    isSwapped: boolean,
    swappedWith?: string
  ) => {
    let statusLabel = 'تكليف أصلي';
    if (isSwapped) {
      statusLabel = swappedWith ? `مبادلة (بديل عن: ${swappedWith})` : 'مبادلة';
    }

    const row = worksheet.addRow([room, role, name, typeRank, statusLabel, '', '']);
    row.height = 34; // Generous height for manual handwritten pen signatures

    const rNum = row.number;
    const isAlt = rNum % 2 === 1;
    const baseBg = isAlt ? 'FFF8FAFC' : 'FFFFFFFF';

    for (let c = 1; c <= colCount; c++) {
      const cell = worksheet.getCell(rNum, c);
      cell.border = thinBorder;
      cell.font = { name: FONT_FAMILY, size: 10, color: { argb: 'FF0F172A' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: baseBg } };
      cell.alignment = {
        horizontal: c === 1 || c === 2 || c === 5 ? 'center' : 'right',
        vertical: 'middle',
        readingOrder: 'rtl',
      };
    }

    // Highlight swapped rows with soft rose/red background and text
    if (isSwapped) {
      const statusCell = worksheet.getCell(rNum, 5);
      statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE4E6' } };
      statusCell.font = { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: 'FF9F1239' } };
      const nameCell = worksheet.getCell(rNum, 3);
      nameCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF9F1239' } };
    }
  };

  // Section 1: Faculty Supervisors
  if (supervisorGroups.length > 0) {
    const secRow = worksheet.addRow(['--- مشرفو القاعات (أعضاء الهيئة التدريسية) ---']);
    worksheet.mergeCells(secRow.number, 1, secRow.number, colCount);
    secRow.height = 24;
    secRow.getCell(1).font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF1E3A8A' } };
    secRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDBEAFE' } };
    secRow.getCell(1).alignment = { horizontal: 'right', vertical: 'middle', readingOrder: 'rtl' };

    supervisorGroups.forEach((grp, idx) => {
      const assignedSup = facultyBookings[idx];
      const roomsText = `${grp.primaryRoom} (رئيسية) + ${grp.rooms.join('، ')}`;
      if (!assignedSup) {
        addDataRow(roomsText, 'مشرف قاعات', 'لم يُحجز بعد', 'عضو هيئة تدريسية', false);
      } else {
        const typeStr = `${getObserverTypeDisplayLabel(assignedSup.observer_type)}${
          assignedSup.observer_rank ? ` (${assignedSup.observer_rank})` : ''
        }`;
        addDataRow(
          roomsText,
          'مشرف قاعات',
          assignedSup.student_name,
          typeStr,
          Boolean(assignedSup.is_swapped),
          assignedSup.swapped_with
        );
      }
    });
  }

  // Section 2: Room by room (Hall secretaries + observers)
  const sec2Row = worksheet.addRow(['--- المراقبون وأمناء القاعات (القاعة والمكلفين) ---']);
  worksheet.mergeCells(sec2Row.number, 1, sec2Row.number, colCount);
  sec2Row.height = 24;
  sec2Row.getCell(1).font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF065F46' } };
  sec2Row.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
  sec2Row.getCell(1).alignment = { horizontal: 'right', vertical: 'middle', readingOrder: 'rtl' };

  roomsList.forEach((roomName) => {
    const observersInRoom = regularBookings.filter((b) =>
      rooms.length > 0 ? assignments[b.id]?.roomName === roomName : true
    );

    if (observersInRoom.length === 0) {
      addDataRow(roomName, 'مراقب', 'لا يوجد مراقبون مخصصون بعد', '-', false);
    } else {
      observersInRoom.forEach((b) => {
        const roleStr = isTechnicalObserver(b.observer_type) ? 'عضو هيئة فنية (أمين قاعة)' : 'مراقب';
        const typeStr = `${getObserverTypeDisplayLabel(b.observer_type)}${
          b.observer_rank ? ` (${b.observer_rank})` : ''
        }`;
        addDataRow(roomName, roleStr, b.student_name, typeStr, Boolean(b.is_swapped), b.swapped_with);
      });
    }
  });

  // Column Widths
  const widths = [22, 24, 28, 26, 24, 24, 26];
  widths.forEach((w, i) => {
    worksheet.getColumn(i + 1).width = w;
  });

  // Print Setup: A4 Landscape, repeat header row
  worksheet.pageSetup = {
    paperSize: 9, // A4
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 },
    printTitlesRow: '3:3',
  };

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeCourse = (slot.course_name || 'كشف_تفقد').replace(/[\\/:*?"<>|]/g, '_');
  link.href = url;
  link.setAttribute('download', `كشف_تفقد_${safeCourse}_${slot.exam_date}.xlsx`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
