import React, { useEffect, useState } from 'react';
import { collection, onSnapshot, addDoc, deleteDoc, doc, updateDoc, getDoc, query, where, getDocs, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { ExamSlot, Booking, AppSettings, UserProfile, RoomRange, SlotRoomsConfig, ArchiveCycle } from '../types';
import { handleFirestoreError, OperationType } from '../utils/errorHandlers';
import { logAuditEvent } from '../utils/auditLogger';
import { Plus, Trash2, Edit2, X, Check, Calendar, Clock, MapPin, Users, Loader2, User, Download, Shield, AlertCircle, Sparkles, Upload, ChevronDown, HelpCircle, RefreshCw, FileText } from 'lucide-react';
import SecurityConfirmModal from '../components/SecurityConfirmModal';
import { exportAttendanceSheetToExcel } from '../utils/attendanceSheetExcel';
import {
  getSlotRooms,
  buildSupervisorRoomGroups,
  getRequiredSupervisorsCount,
  getSlotDistributionAssignments,
} from '../utils/roomUtils';
import {
  getEffectiveRequiredHours,
  getEffectiveRoomsPerSupervisor,
  getObserverTypeDisplayLabel,
  isFacultyObserver,
  isSuperAdminUser,
  isTechnicalObserver,
} from '../utils/observerRanks';
import { parseCSVToSlots } from '../utils/csvParser';
import { parseCSVToStudentDistribution } from '../utils/studentDistributionParser';
import { parseCSVToStudentResults } from '../utils/studentResultsParser';
import { compileAndPublishSchedule } from '../utils/publicSchedule';
import {
  extractRoomConfig,
  getEffectiveTzOffset,
  mergeSlotWithRooms,
  stripRoomConfigFields,
  syncSlotSecurityData,
  toExamStartTimestamp,
} from '../utils/observerRoomSecurity';
import { exportToExcel, ExcelRowInput } from '../utils/excelExport';

export default function AdminSlots() {
  const { user, profile } = useAuth();
  const [rawSlots, setRawSlots] = useState<ExamSlot[]>([]);
  const [roomConfigs, setRoomConfigs] = useState<Record<string, SlotRoomsConfig>>({});
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [students, setStudents] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [syncingSlotId, setSyncingSlotId] = useState<string | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingSlot, setEditingSlot] = useState<ExamSlot | null>(null);

  const slots = React.useMemo(
    () => rawSlots.map(s => mergeSlotWithRooms(s, roomConfigs[s.id])),
    [rawSlots, roomConfigs]
  );
  const [expandedYear, setExpandedYear] = useState<number | null>(1);
  const [globalSettings, setGlobalSettings] = useState<AppSettings | null>(null);
  const [expandedSlotRooms, setExpandedSlotRooms] = useState<string | null>(null);
  const [completionResult, setCompletionResult] = useState<{
    totalSlotHours: number;
    totalObserverHours: number;
    activeObserversCount: number;
    averageHours: number;
  } | null>(null);

  // CSV Upload States
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [instructionModalOpen, setInstructionModalOpen] = useState(false);
  const [instructionType, setInstructionType] = useState<'distribution' | 'results'>('distribution');
  const [instructionSlotId, setInstructionSlotId] = useState<string | null>(null);
  const [parsedSlots, setParsedSlots] = useState<any[]>([]);
  const [importLoading, setImportLoading] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);

  // Preview / Analysis states for distribution & results
  const [parsedDistribution, setParsedDistribution] = useState<{ exam_number?: string; student_name: string; room: string }[]>([]);
  const [parsedResults, setParsedResults] = useState<any[]>([]);
  const [previewFileName, setPreviewFileName] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewSuccess, setPreviewSuccess] = useState<string | null>(null);

  // Security confirmation states
  const [securityModalOpen, setSecurityModalOpen] = useState(false);
  const [securityAction, setSecurityAction] = useState<{
    onConfirm: () => void;
    title: string;
    description: string;
  } | null>(null);

  const requestSecurityConfirm = (onConfirm: () => void, title: string, description: string) => {
    setSecurityAction({ onConfirm, title, description });
    setSecurityModalOpen(true);
  };
  const [formData, setFormData] = useState({
    course_name: '',
    exam_date: '',
    start_time: '',
    end_time: '',
    session_type: 'morning' as 'morning' | 'evening',
    required_invigilators: 2,
    location: '',
    academic_year: 1 as 1 | 2 | 3 | 4 | 5 | 6 | 7,
    duration_hours: 2,
    observers_per_room: 3,
    has_studios: false,
    studios_from: 1,
    studios_to: 8,
    has_lobbies: false,
    lobbies_from: 1,
    lobbies_to: 3,
    has_basements: false,
    basements_from: 1,
    basements_to: 3,
    has_halls: false,
    halls_from: 1,
    halls_to: 2,
    has_expansions: false,
    expansions_from: 1,
    expansions_to: 6,
    room_ranges: [] as RoomRange[],
  });

  useEffect(() => {
    if (!user?.uid) return;

    const unsubscribeSlots = onSnapshot(collection(db, 'exam_slots'), (snapshot) => {
      setRawSlots(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as ExamSlot)));
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'exam_slots');
    });

    const unsubscribeRoomConfigs = onSnapshot(collection(db, 'slot_rooms'), (snapshot) => {
      const map: Record<string, SlotRoomsConfig> = {};
      snapshot.docs.forEach(d => {
        map[d.id] = d.data() as SlotRoomsConfig;
      });
      setRoomConfigs(map);
    }, (error) => {
      console.warn('Could not load slot_rooms:', error);
    });

    const unsubscribeBookings = onSnapshot(collection(db, 'bookings'), (snapshot) => {
      setBookings(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Booking)));
      setLoading(false);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'bookings');
    });

    const unsubscribeUsers = onSnapshot(collection(db, 'users'), (snapshot) => {
      setStudents(snapshot.docs
        .map(doc => ({ uid: doc.id, ...doc.data() } as UserProfile))
        .filter(u => u.role === 'student' && !isSuperAdminUser(u))
      );
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'users');
    });

    return () => {
      unsubscribeSlots();
      unsubscribeRoomConfigs();
      unsubscribeBookings();
      unsubscribeUsers();
    };
  }, [user?.uid]);

  useEffect(() => {
    const fetchSettings = async () => {
      try {
        const docSnap = await getDoc(doc(db, 'settings', 'global'));
        if (docSnap.exists()) {
          setGlobalSettings(docSnap.data() as AppSettings);
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, 'settings/global');
      }
    };
    fetchSettings();
  }, []);

  const handleDownloadCSV = async () => {
    const yearNames = ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'ماجستير أكاديمي', 'ماجستير تأهيل وتخصص'];
    const years = [1, 2, 3, 4, 5, 6, 7];
    const rows: ExcelRowInput[] = [];
    let totalCourses = 0;
    let totalHours = 0;

    years.forEach((yr) => {
      const yearSlots = slots
        .filter((s) => s.academic_year === yr && !s.isDeleted)
        .sort((a, b) => a.exam_date.localeCompare(b.exam_date));

      if (yearSlots.length > 0) {
        const yearLabel =
          yr === 6
            ? 'مواد ماجستير أكاديمي'
            : yr === 7
            ? 'مواد ماجستير تأهيل وتخصص'
            : `مواد السنة ${yearNames[yr - 1]}`;
        rows.push({ kind: 'section', label: `${yearLabel} (${yearSlots.length} مادة)` });

        yearSlots.forEach((s) => {
          let duration = s.duration_hours || 2;
          if (!s.duration_hours && s.start_time && s.end_time) {
            try {
              const start = s.start_time.split(':');
              const end = s.end_time.split(':');
              const startMin = parseInt(start[0]) * 60 + parseInt(start[1]);
              const endMin = parseInt(end[0]) * 60 + parseInt(end[1]);
              duration = Math.max(1, Math.round((endMin - startMin) / 60));
            } catch {
              duration = 2;
            }
          }

          totalCourses += 1;
          totalHours += duration;

          rows.push({
            kind: 'data',
            values: {
              course_name: s.course_name,
              academic_year: yearNames[yr - 1],
              exam_date: s.exam_date,
              start_time: s.start_time || '-',
              end_time: s.end_time || '-',
              duration,
            },
          });
        });
      }
    });

    if (totalCourses > 0) {
      rows.push({
        kind: 'total',
        values: {
          course_name: `الإجمالي (${totalCourses} مادة)`,
          academic_year: '',
          exam_date: '',
          start_time: '',
          end_time: '',
          duration: totalHours,
        },
      });
    }

    await exportToExcel({
      fileName: 'النسخة_النهائية_من_البرنامج_الامتحاني',
      sheetName: 'البرنامج الامتحاني',
      title: 'النسخة النهائية من البرنامج الامتحاني',
      summaryText: `إجمالي المواد: ${totalCourses} مادة   |   إجمالي ساعات المراقبة المحسوبة: ${totalHours} ساعة`,
      theme: 'navy',
      columns: [
        { header: 'اسم المادة', key: 'course_name', align: 'right', minWidth: 28, maxWidth: 46 },
        { header: 'السنة الدراسية', key: 'academic_year', align: 'center', minWidth: 20 },
        { header: 'تاريخ المادة', key: 'exam_date', align: 'center', minWidth: 16 },
        { header: 'وقت البدء', key: 'start_time', align: 'center', minWidth: 14 },
        { header: 'وقت الانتهاء', key: 'end_time', align: 'center', minWidth: 14 },
        { header: 'الساعات المحسوبة كمراقبة', key: 'duration', align: 'center', minWidth: 22, numFmt: '0" ساعة"' },
      ],
      rows,
    });
  };

  const getRoomsCount = (data: typeof formData) => {
    if (data.room_ranges && data.room_ranges.length > 0) {
      return data.room_ranges.reduce((acc, range) => {
        if (range.to >= range.from) {
          return acc + (range.to - range.from + 1);
        }
        return acc;
      }, 0);
    }

    let count = 0;
    if (data.has_studios && data.studios_to >= data.studios_from) {
      count += (data.studios_to - data.studios_from + 1);
    }
    if (data.has_lobbies && data.lobbies_to >= data.lobbies_from) {
      count += (data.lobbies_to - data.lobbies_from + 1);
    }
    if (data.has_basements && data.basements_to >= data.basements_from) {
      count += (data.basements_to - data.basements_from + 1);
    }
    if (data.has_halls && data.halls_to >= data.halls_from) {
      count += (data.halls_to - data.halls_from + 1);
    }
    if (data.has_expansions && data.expansions_to >= data.expansions_from) {
      count += (data.expansions_to - data.expansions_from + 1);
    }
    return count;
  };

  const resetForm = () => {
    setFormData({
      course_name: '',
      exam_date: '',
      start_time: '',
      end_time: '',
      session_type: 'morning',
      required_invigilators: 2,
      location: '',
      academic_year: 1,
      duration_hours: 2,
      observers_per_room: 3,
      has_studios: false,
      studios_from: 1,
      studios_to: 8,
      has_lobbies: false,
      lobbies_from: 1,
      lobbies_to: 3,
      has_basements: false,
      basements_from: 1,
      basements_to: 3,
      has_halls: false,
      halls_from: 1,
      halls_to: 2,
      has_expansions: false,
      expansions_from: 1,
      expansions_to: 6,
      room_ranges: [] as RoomRange[],
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    setIsSaving(true);
    try {
      const roomsCount = getRoomsCount(formData);
      const reqInvigilators = roomsCount > 0 
        ? (roomsCount * formData.observers_per_room) 
        : formData.required_invigilators;

      const has_studios = formData.room_ranges.some(r => r.type === 'المرسم');
      const studios_range = formData.room_ranges.find(r => r.type === 'المرسم');
      const studios_from = studios_range ? studios_range.from : (formData.has_studios ? formData.studios_from : 1);
      const studios_to = studios_range ? studios_range.to : (formData.has_studios ? formData.studios_to : 8);

      const has_lobbies = formData.room_ranges.some(r => r.type === 'البهو');
      const lobbies_range = formData.room_ranges.find(r => r.type === 'البهو');
      const lobbies_from = lobbies_range ? lobbies_range.from : (formData.has_lobbies ? formData.lobbies_from : 1);
      const lobbies_to = lobbies_range ? lobbies_range.to : (formData.has_lobbies ? formData.lobbies_to : 3);

      const has_basements = formData.room_ranges.some(r => r.type === 'القبو');
      const basements_range = formData.room_ranges.find(r => r.type === 'القبو');
      const basements_from = basements_range ? basements_range.from : (formData.has_basements ? formData.basements_from : 1);
      const basements_to = basements_range ? basements_range.to : (formData.has_basements ? formData.basements_to : 3);

      const has_halls = formData.room_ranges.some(r => r.type === 'القاعات');
      const halls_range = formData.room_ranges.find(r => r.type === 'القاعات');
      const halls_from = halls_range ? halls_range.from : (formData.has_halls ? formData.halls_from : 1);
      const halls_to = halls_range ? halls_range.to : (formData.has_halls ? formData.halls_to : 2);

      const has_expansions = formData.room_ranges.some(r => r.type === 'التوسع');
      const expansions_range = formData.room_ranges.find(r => r.type === 'التوسع');
      const expansions_from = expansions_range ? expansions_range.from : (formData.has_expansions ? formData.expansions_from : 1);
      const expansions_to = expansions_range ? expansions_range.to : (formData.has_expansions ? formData.expansions_to : 6);

      const data = {
        ...formData,
        has_studios,
        studios_from,
        studios_to,
        has_lobbies,
        lobbies_from,
        lobbies_to,
        has_basements,
        basements_from,
        basements_to,
        has_halls,
        halls_from,
        halls_to,
        has_expansions,
        expansions_from,
        expansions_to,
        required_invigilators: reqInvigilators,
        current_invigilators: editingSlot?.current_invigilators || 0
      };
      const roomConfig = extractRoomConfig(data);
      const publicSlotData = stripRoomConfigFields(data);
      const examStartTs = toExamStartTimestamp(
        data.exam_date,
        data.start_time,
        getEffectiveTzOffset(globalSettings)
      );
      if (examStartTs) {
        (publicSlotData as any).exam_start_at = examStartTs;
      }

      let targetSlotId = '';
      let targetSlotBookings: Booking[] = [];

      if (editingSlot) {
        targetSlotId = editingSlot.id;
        targetSlotBookings = bookings.filter(b => b.slot_id === editingSlot.id);
        await updateDoc(doc(db, 'exam_slots', editingSlot.id), publicSlotData);
      } else {
        // Check if there is an existing deleted slot with the same course_name and academic_year
        const existingDeletedSlot = slots.find(s => 
          s.isDeleted && 
          s.course_name.trim() === formData.course_name.trim() && 
          s.academic_year === formData.academic_year
        );

        if (existingDeletedSlot) {
          targetSlotId = existingDeletedSlot.id;
          // Found a deleted slot! Let's restore it.
          // But first, process its bookings to ensure conditional auto-remapping based on quota
          const slotBookingsToProcess = bookings.filter(b => b.slot_id === existingDeletedSlot.id);
          const remainingBookings: Booking[] = [];
          
          for (const booking of slotBookingsToProcess) {
            const student = students.find(u => u.uid === booking.student_id);
            const requiredHours = getEffectiveRequiredHours(student, globalSettings);
            
            // Calculate other active hours (excluding the current slot)
            const studentOtherBookings = bookings.filter(b => b.student_id === booking.student_id && b.slot_id !== existingDeletedSlot.id);
            const otherActiveHours = studentOtherBookings.reduce((sum, b) => {
              const otherSlot = slots.find(s => s.id === b.slot_id);
              if (otherSlot && !otherSlot.isDeleted) {
                return sum + Math.abs(Number(b.booked_hours || 0));
              }
              return sum;
            }, 0);
            
            const newSlotHours = Number(formData.duration_hours) || 2;
            
            if (otherActiveHours + newSlotHours > requiredHours) {
              // Student quota is full, delete/cancel this booking
              await deleteDoc(doc(db, 'bookings', booking.id));
            } else {
              // Quota is safe, keep the booking active and update booked_hours if changed
              if (booking.booked_hours !== newSlotHours) {
                await updateDoc(doc(db, 'bookings', booking.id), { booked_hours: newSlotHours });
              }
              remainingBookings.push({ ...booking, booked_hours: newSlotHours });
            }
          }
          targetSlotBookings = remainingBookings;

          // Now update the slot document to restore it
          await updateDoc(doc(db, 'exam_slots', existingDeletedSlot.id), {
            ...publicSlotData,
            isDeleted: false
          });
        } else {
          // Add as a new slot document (without leaking room configs)
          const createdRef = await addDoc(collection(db, 'exam_slots'), {
            ...publicSlotData,
            current_invigilators: 0,
            isDeleted: false
          });
          targetSlotId = createdRef.id;
          targetSlotBookings = [];
        }
      }

      // Immediately sync admin-only slot_rooms, exam_start_at, slot_stats, and server-gated observer_assignments
      try {
        await syncSlotSecurityData({
          slotId: targetSlotId,
          slot: { ...(publicSlotData as any), id: targetSlotId } as ExamSlot,
          roomConfig,
          slotBookings: targetSlotBookings,
          settings: globalSettings,
          stripLegacyFromExamSlot: true,
        });
      } catch (syncErr) {
        console.error('Failed to sync slot security data:', syncErr);
      }

      try {
        await compileAndPublishSchedule();
      } catch (compileErr) {
        console.error("Failed to auto-compile schedule:", compileErr);
      }
      setIsModalOpen(false);
      setEditingSlot(null);
      resetForm();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'exam_slots');
    } finally {
      setIsSaving(false);
    }
  };

  const toggleAttendance = async (bookingId: string, newStatus: 'present' | 'absent' | 'pending') => {
    try {
      await updateDoc(doc(db, 'bookings', bookingId), {
        attendance_status: newStatus
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'bookings');
    }
  };

  const handleDownloadSlotCSV = async (slot: ExamSlot) => {
    const slotBookings = bookings.filter((b) => b.slot_id === slot.id);
    const sortedBookings = [...slotBookings].sort((a, b) => {
      const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      if (timeA !== timeB) return timeA - timeB;
      return a.id.localeCompare(b.id);
    });

    const maxN = getEffectiveRoomsPerSupervisor(globalSettings);
    const assignments = getSlotDistributionAssignments(slot, sortedBookings, maxN);
    const supervisorGroups = buildSupervisorRoomGroups(slot, maxN);
    const facultyBookings = sortedBookings.filter((b) => isFacultyObserver(b.observer_type));
    const regularBookings = sortedBookings.filter((b) => !isFacultyObserver(b.observer_type));

    const rooms = getSlotRooms(slot);
    const roomsList = rooms.length > 0 ? rooms : ['القاعة العامة'];

    const rows: ExcelRowInput[] = [];
    let presentCount = 0;
    let absentCount = 0;
    let pendingCount = 0;

    if (supervisorGroups.length > 0) {
      rows.push({ kind: 'section', label: `أعضاء الهيئة التدريسية (مشرفو القاعات - ${supervisorGroups.length})` });
      supervisorGroups.forEach((grp, idx) => {
        const assignedSup = facultyBookings[idx];
        const roomsText = `${grp.primaryRoom} (رئيسية) | ${grp.rooms.join('، ')}`;
        if (!assignedSup) {
          rows.push({
            kind: 'data',
            values: {
              role: 'مشرف قاعات',
              location: roomsText,
              name: 'لم يُحجز بعد',
              type: 'عضو هيئة تدريسية (مشرف قاعة)',
              status: 'لم يُحجز بعد',
            },
          });
        } else {
          let statusStr = 'قيد الانتظار';
          if (assignedSup.attendance_status === 'present') {
            statusStr = '✓ حاضر';
            presentCount += 1;
          } else if (assignedSup.attendance_status === 'absent') {
            statusStr = '✗ غائب';
            absentCount += 1;
          } else {
            pendingCount += 1;
          }
          rows.push({
            kind: 'data',
            values: {
              role: 'مشرف قاعات',
              location: roomsText,
              name: assignedSup.student_name,
              type: getObserverTypeDisplayLabel(assignedSup.observer_type),
              status: statusStr,
            },
          });
        }
      });
    }

    rows.push({ kind: 'section', label: `توزيع المراقبين وأمناء القاعات (${roomsList.length} قاعة)` });
    roomsList.forEach((roomName) => {
      const observersInRoom = regularBookings.filter((b) =>
        rooms.length > 0 ? assignments[b.id]?.roomName === roomName : true
      );

      if (observersInRoom.length === 0) {
        rows.push({
          kind: 'data',
          values: {
            role: 'مراقب',
            location: roomName,
            name: 'لا يوجد مراقبون مخصصون بعد',
            type: '-',
            status: 'قيد الانتظار',
          },
        });
      } else {
        observersInRoom.forEach((b) => {
          let statusStr = 'قيد الانتظار';
          if (b.attendance_status === 'present') {
            statusStr = '✓ حاضر';
            presentCount += 1;
          } else if (b.attendance_status === 'absent') {
            statusStr = '✗ غائب';
            absentCount += 1;
          } else {
            pendingCount += 1;
          }

          rows.push({
            kind: 'data',
            values: {
              role: isTechnicalObserver(b.observer_type) ? 'عضو هيئة فنية (أمين قاعة)' : 'مراقب',
              location: roomName,
              name: b.student_name,
              type: getObserverTypeDisplayLabel(b.observer_type),
              status: statusStr,
            },
          });
        });
      }
    });

    await exportToExcel({
      fileName: `${slot.course_name}_حضور_وتوزيع`,
      sheetName: 'حضور وتوزيع القاعات',
      title: `كشف حضور وتوزيع القاعات — ${slot.course_name}`,
      summaryText: `التاريخ: ${slot.exam_date}   |   الوقت: ${slot.start_time}   |   إجمالي الحجوزات: ${sortedBookings.length}   |   حاضر: ${presentCount}   |   غائب: ${absentCount}   |   قيد الانتظار: ${pendingCount}`,
      theme: 'indigo',
      columns: [
        { header: 'الدور', key: 'role', align: 'center', minWidth: 24, isStatus: true },
        { header: 'مكان المراقبة / الإشراف', key: 'location', align: 'right', minWidth: 24, maxWidth: 48 },
        { header: 'اسم المراقب / المشرف', key: 'name', align: 'right', minWidth: 24, maxWidth: 40 },
        { header: 'الصفة', key: 'type', align: 'center', minWidth: 26, isStatus: true },
        { header: 'حالة الحضور', key: 'status', align: 'center', minWidth: 16, isStatus: true },
      ],
      rows,
    });
  };

  const readCSVFile = (file: File, callback: (text: string) => void) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const arrayBuffer = event.target?.result as ArrayBuffer;
        if (!arrayBuffer) {
          setPreviewError('فشل في قراءة محتوى الملف.');
          return;
        }
        let text = '';
        try {
          const decoder = new TextDecoder('utf-8', { fatal: true });
          text = decoder.decode(arrayBuffer);
        } catch (utf8Error) {
          try {
            const decoder = new TextDecoder('windows-1256');
            text = decoder.decode(arrayBuffer);
          } catch (winError) {
            const decoder = new TextDecoder('utf-8');
            text = decoder.decode(arrayBuffer);
          }
        }
        callback(text);
      } catch (err) {
        console.error(err);
        setPreviewError('حدث خطأ أثناء معالجة الملف.');
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleCancelPreview = () => {
    setParsedDistribution([]);
    setParsedResults([]);
    setPreviewFileName(null);
    setPreviewSuccess(null);
    setPreviewError(null);
  };

  const handlePreviewStudentDistribution = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setPreviewFileName(file.name);
    setPreviewError(null);
    setPreviewSuccess(null);
    setParsedDistribution([]);

    readCSVFile(file, (text) => {
      if (!text.trim()) {
        setPreviewError('الملف فارغ أو غير صالح.');
        return;
      }
      const list = parseCSVToStudentDistribution(text);
      if (list.length === 0) {
        setPreviewError('لم يتم العثور على بيانات توزيع الطلاب صالحة في ملف CSV. يرجى التأكد من أن الملف بصيغة CSV ويحتوي على الأعمدة المطلوبة.');
      } else {
        setParsedDistribution(list);
        setPreviewSuccess(`تم قراءة وتحليل ${list.length} سجل لتوزيع الطلاب بنجاح! جاهز للحفظ والتحليل.`);
      }
    });
    e.target.value = '';
  };

  const handleSaveStudentDistribution = async () => {
    if (!instructionSlotId || parsedDistribution.length === 0) return;
    setImportLoading(true);
    try {
      await updateDoc(doc(db, 'exam_slots', instructionSlotId), {
        student_distribution: parsedDistribution
      });
      try {
        await compileAndPublishSchedule();
      } catch (compileErr) {
        console.error("Failed to auto-compile schedule after distribution save:", compileErr);
      }
      alert(`تم رفع وحفظ توزيع قاعات الطلاب لـ ${parsedDistribution.length} طالب بنجاح!`);
      setInstructionModalOpen(false);
      setParsedDistribution([]);
      setPreviewFileName(null);
      setPreviewSuccess(null);
    } catch (err: any) {
      alert('حدث خطأ أثناء حفظ توزيع الطلاب: ' + err.message);
    } finally {
      setImportLoading(false);
    }
  };

  const handleClearStudentDistribution = async (slotId: string) => {
    requestSecurityConfirm(
      async () => {
        try {
          await updateDoc(doc(db, 'exam_slots', slotId), {
            student_distribution: []
          });
          try {
            await compileAndPublishSchedule();
          } catch (compileErr) {
            console.error("Failed to auto-compile schedule after distribution clear:", compileErr);
          }
          alert('تم حذف توزيع الطلاب لهذه المادة بنجاح.');
        } catch (err: any) {
          alert('فشل في حذف توزيع الطلاب: ' + err.message);
        }
      },
      'حذف توزيع قاعات الطلاب',
      'يرجى إدخال كلمة المرور الموحدة المعتمدة من السوبر أدمن لتأكيد حذف جدول توزيع الطلاب.'
    );
  };

  const handlePreviewStudentResults = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setPreviewFileName(file.name);
    setPreviewError(null);
    setPreviewSuccess(null);
    setParsedResults([]);

    readCSVFile(file, (text) => {
      if (!text.trim()) {
        setPreviewError('الملف فارغ أو غير صالح.');
        return;
      }
      const list = parseCSVToStudentResults(text);
      if (list.length === 0) {
        setPreviewError('لم يتم العثور على بيانات نتائج طلاب صالحة في ملف CSV. يرجى التحقق من الأعمدة المطلوبة.');
      } else {
        setParsedResults(list);
        setPreviewSuccess(`تم قراءة وتحليل ${list.length} سجل للعلامات والنتائج بنجاح! جاهز للترفيع والتحليل.`);
      }
    });
    e.target.value = '';
  };

  const handleSaveStudentResults = async () => {
    if (!instructionSlotId || parsedResults.length === 0) return;
    setImportLoading(true);
    try {
      await updateDoc(doc(db, 'exam_slots', instructionSlotId), {
        exam_results: parsedResults
      });
      try {
        await compileAndPublishSchedule();
      } catch (compileErr) {
        console.error("Failed to auto-compile schedule after results save:", compileErr);
      }
      alert(`تم ترفيع وحفظ نتائج ${parsedResults.length} طالب بنجاح!`);
      setInstructionModalOpen(false);
      setParsedResults([]);
      setPreviewFileName(null);
      setPreviewSuccess(null);
    } catch (err: any) {
      alert('حدث خطأ أثناء حفظ النتائج: ' + err.message);
    } finally {
      setImportLoading(false);
    }
  };

  const handleClearStudentResults = async (slotId: string) => {
    requestSecurityConfirm(
      async () => {
        try {
          await updateDoc(doc(db, 'exam_slots', slotId), {
            exam_results: []
          });
          try {
            await compileAndPublishSchedule();
          } catch (compileErr) {
            console.error("Failed to auto-compile schedule after results clear:", compileErr);
          }
          alert('تم حذف نتائج الطلاب لهذه المادة بنجاح.');
        } catch (err: any) {
          alert('فشل في حذف نتائج الطلاب: ' + err.message);
        }
      },
      'حذف نتائج وعلامات الطلاب',
      'يرجى إدخال كلمة المرور الموحدة المعتمدة من السوبر أدمن لتأكيد حذف جدول علامات ونتائج الطلاب.'
    );
  };

  const handleDelete = async (id: string) => {
    try {
      await updateDoc(doc(db, 'exam_slots', id), { isDeleted: true });
      try {
        await compileAndPublishSchedule();
      } catch (compileErr) {
        console.error("Failed to auto-compile schedule after delete:", compileErr);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `exam_slots/${id}`);
    }
  };

  const handleClearAll = async () => {
    if (slots.length === 0) return;

    try {
      setLoading(true);

      // 1. Fetch active students for the snapshot
      let activeStudents: UserProfile[] = [];
      try {
        const usersSnap = await getDocs(query(collection(db, 'users'), where('status', '==', 'active')));
        activeStudents = usersSnap.docs
          .map((d) => ({ uid: d.id, ...d.data() } as UserProfile))
          .filter((u) => !isSuperAdminUser(u));
      } catch (userErr) {
        console.warn('Could not load users for archive snapshot:', userErr);
      }

      // 2. Compute date range and total hours
      const validDates = slots.map((s) => s.exam_date).filter(Boolean).sort();
      const startDate = validDates[0] || '';
      const endDate = validDates[validDates.length - 1] || '';
      const totalHours = bookings.reduce((sum, b) => sum + Math.abs(Number(b.booked_hours || 0)), 0);

      const cycleTitle = startDate && endDate
        ? `الدورة الامتحانية (${startDate} إلى ${endDate})`
        : `الدورة الامتحانية المؤرشفة بتاريخ ${new Date().toLocaleDateString('ar-SY')}`;

      // 3. Save full Archive Snapshot to 'archives' collection
      try {
        const archivePayload: Omit<ArchiveCycle, 'id'> = {
          cycle_title: cycleTitle,
          start_date: startDate,
          end_date: endDate,
          archived_at: serverTimestamp(),
          archived_by_uid: user?.uid || '',
          archived_by_name: profile?.name || 'الإدارة',
          archived_by_email: user?.email || '',
          slots_count: slots.length,
          bookings_count: bookings.length,
          observers_count: activeStudents.length,
          total_hours: totalHours,
          slots_snapshot: slots,
          bookings_snapshot: bookings,
          students_snapshot: activeStudents,
          settings_snapshot: globalSettings || {},
        };
        await addDoc(collection(db, 'archives'), archivePayload);
      } catch (archErr) {
        console.error('Failed to create archive snapshot before reset:', archErr);
      }

      // 4. Reset swaps_used for all active users back to 0
      for (const st of activeStudents) {
        if (st.swaps_used && st.swaps_used > 0) {
          try {
            await updateDoc(doc(db, 'users', st.uid), { swaps_used: 0 });
          } catch (stErr) {
            console.warn(`Could not reset swaps_used for ${st.uid}:`, stErr);
          }
        }
      }

      // 5. Cancel any pending swap requests from previous cycle
      try {
        const pendingSwapsSnap = await getDocs(query(collection(db, 'swap_requests'), where('status', '==', 'pending')));
        for (const reqDoc of pendingSwapsSnap.docs) {
          await updateDoc(reqDoc.ref, { status: 'cancelled' });
        }
      } catch (swapErr) {
        console.warn('Could not cancel pending swap requests:', swapErr);
      }

      // 6. Delete exam_slots, bookings, and associated slot sub-documents
      for (const slot of slots) {
        await deleteDoc(doc(db, 'exam_slots', slot.id));
        try {
          await deleteDoc(doc(db, 'slot_rooms', slot.id));
        } catch {}
        try {
          await deleteDoc(doc(db, 'slot_stats', slot.id));
        } catch {}
      }

      for (const booking of bookings) {
        await deleteDoc(doc(db, 'bookings', booking.id));
      }

      // 7. Auto-compile and publish schedule
      try {
        await compileAndPublishSchedule();
      } catch (compileErr) {
        console.error("Failed to auto-compile schedule after clear:", compileErr);
      }

      // 8. Log Audit Event
      await logAuditEvent(
        {
          uid: user?.uid || '',
          name: profile?.name || 'الإدارة',
          role: profile?.role || 'admin',
          email: user?.email || '',
        },
        'reset_program',
        `قام بتصفير البرنامج الامتحاني وحفظ نسخة الأرشيف التلقائية (${slots.length} مادة، ${bookings.length} حجز)`
      );

      alert(`تم حفظ الأرشيف الكامل وتصفير البرنامج بنجاح! يمكنك مراجعة وتنزيل حزمة تقارير الدورة بصيغة ZIP من تبويب "الأرشيف".`);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, 'exam_slots/all');
    } finally {
      setLoading(false);
    }
  };

  const handleCSVUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImportError(null);
    setImportSuccess(null);

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const arrayBuffer = event.target?.result as ArrayBuffer;
        if (!arrayBuffer || arrayBuffer.byteLength === 0) {
          setImportError('الملف فارغ أو غير صالح');
          return;
        }

        let text = '';
        
        // Try decoding with UTF-8 first (fatal: true will throw on invalid sequences like CP1256 Arabic)
        try {
          const decoder = new TextDecoder('utf-8', { fatal: true });
          text = decoder.decode(arrayBuffer);
        } catch (utf8Error) {
          console.warn('UTF-8 decoding failed, trying windows-1256 (Arabic/Excel compatibility)...', utf8Error);
          // Fallback to Windows-1256 which is the standard ANSI codepage for Arabic exports in Excel
          try {
            const decoder = new TextDecoder('windows-1256');
            text = decoder.decode(arrayBuffer);
          } catch (winError) {
            console.error('Windows-1256 decoding failed, falling back to non-fatal UTF-8...', winError);
            // Final fallback: non-fatal UTF-8
            const decoder = new TextDecoder('utf-8');
            text = decoder.decode(arrayBuffer);
          }
        }

        if (!text.trim()) {
          setImportError('لم نتمكن من قراءة محتوى الملف بشكل صحيح.');
          return;
        }

        const parsed = parseCSVToSlots(text);
        if (parsed.length === 0) {
          setImportError('لم يتم العثور على أي مواد صالحة في الملف. يرجى التحقق من وجود الأعمدة المطلوبة: اسم المادة، السنة الدراسية، تاريخ المادة، وقت البدء.');
          setParsedSlots([]);
        } else {
          setParsedSlots(parsed);
          setImportError(null);
          setImportSuccess(`تم قراءة وتحليل ${parsed.length} مادة بنجاح! جاهز للاستيراد.`);
        }
      } catch (err) {
        setImportError('حدث خطأ أثناء قراءة وتحليل الملف.');
        console.error(err);
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleImportSlots = async () => {
    if (parsedSlots.length === 0) return;
    setImportLoading(true);
    setImportError(null);
    try {
      for (const s of parsedSlots) {
        // Find if we have an existing deleted slot
        const existingDeletedSlot = slots.find(item => 
          item.isDeleted && 
          item.course_name.trim() === s.course_name.trim() && 
          item.academic_year === s.academic_year
        );

        if (existingDeletedSlot) {
          // Restore and remap!
          // Filter bookings for this slot in our bookings array
          const slotBookingsToProcess = bookings.filter(b => b.slot_id === existingDeletedSlot.id);
          
          for (const booking of slotBookingsToProcess) {
            const student = students.find(u => u.uid === booking.student_id);
            const requiredHours = getEffectiveRequiredHours(student, globalSettings);
            
            const studentOtherBookings = bookings.filter(b => b.student_id === booking.student_id && b.slot_id !== existingDeletedSlot.id);
            const otherActiveHours = studentOtherBookings.reduce((sum, b) => {
              const otherSlot = slots.find(slotItem => slotItem.id === b.slot_id);
              if (otherSlot && !otherSlot.isDeleted) {
                return sum + Math.abs(Number(b.booked_hours || 0));
              }
              return sum;
            }, 0);
            
            const newSlotHours = Number(s.duration_hours) || 2;
            
            if (otherActiveHours + newSlotHours > requiredHours) {
              await deleteDoc(doc(db, 'bookings', booking.id));
            } else {
              if (booking.booked_hours !== newSlotHours) {
                await updateDoc(doc(db, 'bookings', booking.id), { booked_hours: newSlotHours });
              }
            }
          }

          const examStartTs = toExamStartTimestamp(
            s.exam_date,
            s.start_time,
            getEffectiveTzOffset(globalSettings)
          );
          const restoredPayload: Record<string, any> = {
            course_name: s.course_name,
            academic_year: s.academic_year,
            exam_date: s.exam_date,
            start_time: s.start_time,
            end_time: s.end_time,
            session_type: s.session_type,
            duration_hours: s.duration_hours || 2,
            isDeleted: false,
          };
          if (examStartTs) restoredPayload.exam_start_at = examStartTs;

          // Restore slot
          await updateDoc(doc(db, 'exam_slots', existingDeletedSlot.id), restoredPayload);

          // Sync existing room config & assignments for restored slot
          try {
            const keptBookings = bookings.filter(
              b => b.slot_id === existingDeletedSlot.id &&
              slotBookingsToProcess.some(p => p.id === b.id)
            );
            await syncSlotSecurityData({
              slotId: existingDeletedSlot.id,
              slot: { ...existingDeletedSlot, ...restoredPayload } as ExamSlot,
              roomConfig: roomConfigs[existingDeletedSlot.id] || extractRoomConfig(existingDeletedSlot),
              slotBookings: keptBookings,
              settings: globalSettings,
              stripLegacyFromExamSlot: true,
            });
          } catch (syncErr) {
            console.error('Failed to sync restored slot security data:', syncErr);
          }
        } else {
          const examStartTs = toExamStartTimestamp(
            s.exam_date,
            s.start_time,
            getEffectiveTzOffset(globalSettings)
          );
          const newSlotPayload: Record<string, any> = {
            course_name: s.course_name,
            academic_year: s.academic_year,
            exam_date: s.exam_date,
            start_time: s.start_time,
            end_time: s.end_time,
            session_type: s.session_type,
            duration_hours: s.duration_hours || 2,
            required_invigilators: 2, // Default
            current_invigilators: 0,
            isDeleted: false,
          };
          if (examStartTs) newSlotPayload.exam_start_at = examStartTs;

          const createdRef = await addDoc(collection(db, 'exam_slots'), newSlotPayload);
          try {
            await syncSlotSecurityData({
              slotId: createdRef.id,
              slot: { ...newSlotPayload, id: createdRef.id } as ExamSlot,
              roomConfig: extractRoomConfig({ observers_per_room: 3, location: '' }),
              slotBookings: [],
              settings: globalSettings,
              stripLegacyFromExamSlot: true,
            });
          } catch (syncErr) {
            console.error('Failed to sync imported slot security data:', syncErr);
          }
        }
      }
      try {
        await compileAndPublishSchedule();
      } catch (compileErr) {
        console.error("Failed to auto-compile schedule after import:", compileErr);
      }
      alert(`تم استيراد ${parsedSlots.length} فترة امتحانية بنجاح!`);
      setIsUploadModalOpen(false);
      setParsedSlots([]);
      setImportSuccess(null);
    } catch (err) {
      setImportError('حدث خطأ أثناء حفظ الفترات في قاعدة البيانات.');
      console.error(err);
    } finally {
      setImportLoading(false);
    }
  };

  const getRoomRangesFromSlot = (slot: ExamSlot): RoomRange[] => {
    if (slot.room_ranges && Array.isArray(slot.room_ranges)) {
      return slot.room_ranges;
    }
    const ranges: RoomRange[] = [];
    if (slot.has_studios) {
      ranges.push({ type: 'المرسم', from: Number(slot.studios_from) || 1, to: Number(slot.studios_to) || 8 });
    }
    if (slot.has_lobbies) {
      ranges.push({ type: 'البهو', from: Number(slot.lobbies_from) || 1, to: Number(slot.lobbies_to) || 3 });
    }
    if (slot.has_basements) {
      ranges.push({ type: 'القبو', from: Number(slot.basements_from) || 1, to: Number(slot.basements_to) || 3 });
    }
    if (slot.has_halls) {
      ranges.push({ type: 'القاعات', from: Number(slot.halls_from) || 1, to: Number(slot.halls_to) || 2 });
    }
    if (slot.has_expansions) {
      ranges.push({ type: 'التوسع', from: Number(slot.expansions_from) || 1, to: Number(slot.expansions_to) || 6 });
    }
    return ranges;
  };

  const openEdit = (slot: ExamSlot) => {
    setEditingSlot(slot);
    
    let fallbackDuration = 2;
    try {
      if (slot.start_time && slot.end_time) {
        const start = slot.start_time.split(':');
        const end = slot.end_time.split(':');
        const startMin = parseInt(start[0]) * 60 + parseInt(start[1]);
        const endMin = parseInt(end[0]) * 60 + parseInt(end[1]);
        fallbackDuration = Math.max(1, Math.round((endMin - startMin) / 60));
      }
    } catch (e) {
      fallbackDuration = 2;
    }

    setFormData({
      course_name: slot.course_name,
      exam_date: slot.exam_date,
      start_time: slot.start_time,
      end_time: slot.end_time,
      session_type: slot.session_type,
      required_invigilators: slot.required_invigilators,
      location: slot.location || '',
      academic_year: slot.academic_year || 1,
      duration_hours: slot.duration_hours || fallbackDuration,
      observers_per_room: slot.observers_per_room ?? 3,
      has_studios: slot.has_studios ?? false,
      studios_from: slot.studios_from ?? 1,
      studios_to: slot.studios_to ?? 8,
      has_lobbies: slot.has_lobbies ?? false,
      lobbies_from: slot.lobbies_from ?? 1,
      lobbies_to: slot.lobbies_to ?? 3,
      has_basements: slot.has_basements ?? false,
      basements_from: slot.basements_from ?? 1,
      basements_to: slot.basements_to ?? 3,
      has_halls: slot.has_halls ?? false,
      halls_from: slot.halls_from ?? 1,
      halls_to: slot.halls_to ?? 2,
      has_expansions: slot.has_expansions ?? false,
      expansions_from: slot.expansions_from ?? 1,
      expansions_to: slot.expansions_to ?? 6,
      room_ranges: getRoomRangesFromSlot(slot),
    });
    setIsModalOpen(true);
  };

  const addRoomRange = () => {
    const updatedRanges = [
      ...formData.room_ranges,
      { type: 'المرسم' as const, from: 1, to: 1 }
    ];
    setFormData({ ...formData, room_ranges: updatedRanges });
  };

  const updateRoomRange = (index: number, field: keyof RoomRange, value: any) => {
    const updatedRanges = formData.room_ranges.map((range, idx) => {
      if (idx === index) {
        return { ...range, [field]: value };
      }
      return range;
    });
    setFormData({ ...formData, room_ranges: updatedRanges });
  };

  const removeRoomRange = (index: number) => {
    const updatedRanges = formData.room_ranges.filter((_, idx) => idx !== index);
    setFormData({ ...formData, room_ranges: updatedRanges });
  };

  const handleCompleteProgram = () => {
    // 1. Calculate Total Slot Hours (sum of: rooms_count * observers_per_room * slot_duration_in_hours for each slot)
    let totalSlotHours = 0;
    slots.filter(s => !s.isDeleted).forEach(s => {
      try {
        const roomsCount = getSlotRooms(s).length;
        const observersPerRoom = s.observers_per_room !== undefined ? Number(s.observers_per_room) : 3;
        const durationHours = s.duration_hours !== undefined 
          ? Number(s.duration_hours) 
          : (() => {
              const start = s.start_time.split(':');
              const end = s.end_time.split(':');
              const startMin = parseInt(start[0]) * 60 + parseInt(start[1]);
              const endMin = parseInt(end[0]) * 60 + parseInt(end[1]);
              return Math.max(1, Math.round((endMin - startMin) / 60));
            })();
        totalSlotHours += (roomsCount * observersPerRoom * durationHours);
      } catch (e) {
        totalSlotHours += (s.required_invigilators * 2); // fallback to 2 hours
      }
    });

    // 2. Calculate Active Observers list and count correctly
    const finalActiveStudents = students.filter(s => s.status === 'active');
      
    const finalActiveStudentIds = new Set(finalActiveStudents.map(s => s.uid));
    const activeObserversCount = finalActiveStudents.length;

    // 3. Calculate total hours booked by those active observers only
    const totalObserverHours = bookings
      .filter(b => finalActiveStudentIds.has(b.student_id))
      .reduce((sum, b) => {
        const hours = b.booked_hours !== undefined ? Math.abs(Number(b.booked_hours)) : 2;
        return sum + (isNaN(hours) ? 2 : hours);
      }, 0);

    // 4. Average Hours per Active Observer (calculated by dividing total required hours by active observers)
    const averageHours = activeObserversCount > 0 ? parseFloat((totalSlotHours / activeObserversCount).toFixed(2)) : 0;

    setCompletionResult({
      totalSlotHours,
      totalObserverHours,
      activeObserversCount,
      averageHours
    });
  };

  if (loading) {
    return <div className="flex items-center justify-center py-20"><Loader2 className="animate-spin text-indigo-600" size={40} /></div>;
  }

  const years = [1, 2, 3, 4, 5, 6, 7];
  const yearNames = ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'ماجستير أكاديمي', 'ماجستير تأهيل وتخصص'];

  return (
    <div className="space-y-8 text-right" dir="rtl">
      <header className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-100 pb-6">
        <div>
          <h1 className="text-3xl font-bold text-slate-900">البرنامج الامتحاني</h1>
          <p className="text-slate-500 mt-1">إدارة وتوزيع فترات المراقبة حسب السنوات الدراسية</p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <button
            onClick={() => {
              requestSecurityConfirm(
                handleClearAll,
                'تصفير البرنامج الامتحاني',
                'سيتم حذف جميع المواد المضافة وجميع حجوزات المراقبين نهائياً من النظام. يرجى إدخال كلمة المرور الموحدة للتأكيد.'
              );
            }}
            className="bg-red-50 text-red-600 px-4 py-2.5 rounded-2xl font-bold hover:bg-red-100 transition-colors flex items-center gap-2 text-sm"
          >
            <Trash2 size={16} />
            <span>تصفير البرنامج</span>
          </button>
          <button
            onClick={handleDownloadCSV}
            className="bg-emerald-50 text-emerald-700 px-4 py-2.5 rounded-2xl font-bold hover:bg-emerald-100 transition-colors flex items-center gap-2 text-sm"
          >
            <Download size={16} />
            <span>تصدير المواد</span>
          </button>

          <button
            onClick={() => {
              setImportError(null);
              setImportSuccess(null);
              setParsedSlots([]);
              setIsUploadModalOpen(true);
            }}
            className="bg-indigo-50 text-indigo-700 px-4 py-2.5 rounded-2xl font-bold hover:bg-indigo-100 transition-colors flex items-center gap-2 text-sm border border-indigo-100"
          >
            <Upload size={16} />
            <span>رفع جدول المواد (CSV)</span>
          </button>
          
          <button
            onClick={handleCompleteProgram}
            className="bg-amber-50 text-amber-700 border border-amber-200 px-4 py-2.5 rounded-2xl font-bold hover:bg-amber-100 transition-all flex items-center gap-2 text-sm shadow-xs"
          >
            <Sparkles size={16} className="text-amber-500" />
            <span>اكتمل البرنامج</span>
          </button>

          <button
            onClick={() => {
              setEditingSlot(null);
              resetForm();
              setIsModalOpen(true);
            }}
            className="bg-indigo-600 text-white px-5 py-2.5 rounded-2xl font-bold hover:bg-indigo-700 transition-colors flex items-center gap-2 text-sm shadow-xs"
          >
            <Plus size={18} />
            <span>إضافة مادة جديدة</span>
          </button>
        </div>
      </header>

      {/* Completion calculation results block */}
      {completionResult && (
        <div className="bg-gradient-to-r from-indigo-50 via-slate-50 to-amber-50/40 p-6 rounded-3xl border border-indigo-100/60 shadow-xs animate-in fade-in duration-300">
          <div className="flex items-center gap-2 mb-4">
            <Sparkles className="text-amber-500 animate-pulse" size={20} />
            <h3 className="text-base font-bold text-slate-900">إحصائيات البرنامج المكتمل</h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="bg-white p-4 rounded-2xl border border-slate-100 flex flex-col items-center text-center">
              <span className="text-xs text-slate-400 font-bold">الساعات الكلية المطلوبة للبرنامج</span>
              <span className="text-2xl font-black text-indigo-600 mt-1">{completionResult.totalSlotHours} ساعة</span>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-100 flex flex-col items-center text-center">
              <span className="text-xs text-slate-400 font-bold">الساعات الكلية المنجزة (الحجوزات)</span>
              <span className="text-2xl font-black text-emerald-600 mt-1">{completionResult.totalObserverHours} ساعة</span>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-100 flex flex-col items-center text-center">
              <span className="text-xs text-slate-400 font-bold">عدد المراقبين الفعّالين</span>
              <span className="text-2xl font-black text-slate-800 mt-1">{completionResult.activeObserversCount} مراقب</span>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-100 flex flex-col items-center text-center">
              <span className="text-xs text-slate-400 font-bold">متوسط الساعات لكل مراقب فعّال</span>
              <span className="text-2xl font-black text-amber-600 mt-1">{completionResult.averageHours} ساعة/مراقب</span>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-4">
        {years.map((year) => {
          const yearSlots = slots
            .filter(s => s.academic_year === year && !s.isDeleted)
            .sort((a, b) => {
              const dateCompare = a.exam_date.localeCompare(b.exam_date);
              if (dateCompare !== 0) return dateCompare;
              return a.start_time.localeCompare(b.start_time);
            });
          const isOpen = expandedYear === year;

          return (
            <div key={year} className="bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden">
              <button
                onClick={() => setExpandedYear(isOpen ? null : year)}
                className={`w-full flex items-center justify-between p-6 transition-colors ${isOpen ? 'bg-indigo-50/50' : 'hover:bg-slate-50'}`}
              >
                <div className="flex items-center gap-4">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold ${isOpen ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'}`}>
                    {year}
                  </div>
                  <div className="text-right">
                    <h2 className="text-xl font-bold text-slate-900">
                      {year === 6 ? 'برنامج ماجستير أكاديمي' : year === 7 ? 'برنامج ماجستير تأهيل وتخصص' : `برنامج السنة ${yearNames[year - 1]}`}
                    </h2>
                    <p className="text-sm text-slate-500">{yearSlots.length} مواد مضافة</p>
                  </div>
                </div>
                <div className={`transform transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}>
                  <Plus size={24} className={isOpen ? 'rotate-45' : ''} />
                </div>
              </button>

              {isOpen && (
                <div className="p-6 pt-0 animate-in slide-in-from-top-2 duration-200">
                  {yearSlots.length === 0 ? (
                    <div className="py-12 text-center text-slate-400">
                      <Calendar className="mx-auto mb-3 opacity-20" size={48} />
                      <p>لا توجد مواد مضافة لهذه السنة بعد</p>
                    </div>
                  ) : (
                    <>
                      {/* Mobile Smart Cards View */}
                      <div className="md:hidden space-y-3">
                        {yearSlots.map((slot) => {
                          const maxN = getEffectiveRoomsPerSupervisor(globalSettings);
                          const slotBookings = bookings.filter(b => b.slot_id === slot.id);
                          const sortedBookings = [...slotBookings].sort((a, b) => {
                            const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
                            const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
                            if (timeA !== timeB) return timeA - timeB;
                            return a.id.localeCompare(b.id);
                          });
                          const facultyBookings = sortedBookings.filter(b => isFacultyObserver(b.observer_type));
                          const regularBookings = sortedBookings.filter(b => !isFacultyObserver(b.observer_type));
                          const current = regularBookings.length;
                          const required = slot.required_invigilators;
                          const requiredSupervisors = getRequiredSupervisorsCount(slot, maxN);
                          const supervisorGroups = buildSupervisorRoomGroups(slot, maxN);
                          const assignments = getSlotDistributionAssignments(slot, sortedBookings, maxN);
                          const isFull = current >= required;
                          const rooms = getSlotRooms(slot);
                          const roomsList = rooms.length > 0 ? rooms : ['القاعة العامة'];

                          return (
                            <div
                              key={slot.id}
                              className={`rounded-2xl border p-4 space-y-3 ${
                                isFull ? 'bg-green-50/60 border-green-200' : 'bg-slate-50/50 border-slate-200'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <p className="font-bold text-slate-900 text-sm break-words leading-snug">{slot.course_name}</p>
                                    {isFull && <span className="text-[10px] bg-green-600 text-white px-2 py-0.5 rounded-full shrink-0">مكتمل</span>}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2 mt-1.5 text-xs text-slate-600">
                                    <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${slot.session_type === 'morning' ? 'bg-amber-50 text-amber-600' : 'bg-indigo-50 text-indigo-600'}`}>
                                      {slot.session_type === 'morning' ? 'صباحي' : 'مسائي'}
                                    </span>
                                    <span className="flex items-center gap-1"><Calendar size={12} /> {slot.exam_date}</span>
                                    <span className="flex items-center gap-1"><Clock size={12} /> {slot.start_time} - {slot.end_time}</span>
                                  </div>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button onClick={() => openEdit(slot)} className="p-2 text-indigo-600 bg-white border border-slate-200 hover:bg-indigo-50 rounded-xl transition-colors" title="تعديل">
                                    <Edit2 size={15} />
                                  </button>
                                  <button
                                    onClick={() => requestSecurityConfirm(
                                      () => handleDelete(slot.id),
                                      'حذف مادة',
                                      `يرجى إدخال كلمة المرور الموحدة لتأكيد حذف مادة: ${slot.course_name}`
                                    )}
                                    className="p-2 text-red-600 bg-white border border-slate-200 hover:bg-red-50 rounded-xl transition-colors"
                                    title="حذف"
                                  >
                                    <Trash2 size={15} />
                                  </button>
                                </div>
                              </div>

                              {/* Occupancy */}
                              <div className="space-y-1.5">
                                <div className="flex justify-between text-xs">
                                  <span className="text-slate-500 font-medium">المراقبون (أعضاء فنية ومراقبون)</span>
                                  <span className={isFull ? 'text-green-700 font-bold' : 'text-slate-700 font-bold'}>{current} / {required}</span>
                                </div>
                                <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                                  <div
                                    className={`h-full transition-all ${isFull ? 'bg-green-500' : 'bg-indigo-500'}`}
                                    style={{ width: `${Math.min((current / Math.max(1, required)) * 100, 100)}%` }}
                                  />
                                </div>
                                {requiredSupervisors > 0 && (
                                  <div className="flex justify-between text-xs pt-1">
                                    <span className="text-emerald-700 font-medium">المشرفون (هيئة تدريسية • N={maxN})</span>
                                    <span className={facultyBookings.length >= requiredSupervisors ? 'text-emerald-700 font-bold' : 'text-amber-700 font-bold'}>
                                      {facultyBookings.length} / {requiredSupervisors}
                                    </span>
                                  </div>
                                )}
                              </div>

                              {/* Toggle Room Details */}
                              <button
                                onClick={() => setExpandedSlotRooms(expandedSlotRooms === slot.id ? null : slot.id)}
                                className="w-full py-2 px-3 bg-white border border-indigo-200 text-indigo-700 rounded-xl text-xs font-bold hover:bg-indigo-50 transition-colors"
                              >
                                {expandedSlotRooms === slot.id ? 'إخفاء تفاصيل القاعات والحضور' : 'تفاصيل القاعات والحضور'}
                              </button>

                              {expandedSlotRooms === slot.id && (
                                <div className="bg-white rounded-xl p-3 border border-slate-200 space-y-3">
                                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                                    <span className="text-xs font-bold text-slate-700">توزيع المراقبين ({slot.observers_per_room ?? 3}/قاعة)</span>
                                    <button
                                      type="button"
                                      disabled={syncingSlotId === slot.id}
                                      onClick={async () => {
                                        setSyncingSlotId(slot.id);
                                        try {
                                          await syncSlotSecurityData({
                                            slotId: slot.id,
                                            slot,
                                            roomConfig: roomConfigs[slot.id] || extractRoomConfig(slot),
                                            slotBookings,
                                            settings: globalSettings,
                                            stripLegacyFromExamSlot: true,
                                          });
                                        } catch (err) {
                                          console.error('Failed to sync slot room assignments:', err);
                                          alert('تعذر تحديث توزيع القاعات لهذه المادة.');
                                        } finally {
                                          setSyncingSlotId(null);
                                        }
                                      }}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-lg text-[11px] font-bold disabled:opacity-50"
                                    >
                                      {syncingSlotId === slot.id ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                                      <span>تحديث وتزامن التوزيع</span>
                                    </button>
                                  </div>

                                  {/* Faculty Supervisors Balanced Zone Groups (Mobile) */}
                                  {supervisorGroups.length > 0 && (
                                    <div className="space-y-2 pb-2 border-b border-slate-100">
                                      <div className="text-xs font-extrabold text-emerald-800">
                                        مشرفو القاعات (أعضاء الهيئة التدريسية (مشرف قاعة) — N={maxN})
                                      </div>
                                      {supervisorGroups.map((grp, gIdx) => {
                                        const sup = facultyBookings[gIdx];
                                        return (
                                          <div key={`${grp.zone}-${gIdx}`} className="bg-emerald-50/60 border border-emerald-200/80 rounded-xl p-2.5 space-y-1.5">
                                            <div className="flex flex-wrap items-center justify-between gap-1">
                                              <span className="text-[11px] font-bold text-emerald-900">{grp.zoneLabel}</span>
                                              <span className="text-[10px] font-bold bg-emerald-600 text-white px-2 py-0.5 rounded-md">
                                                الرئيسية: {grp.primaryRoom}
                                              </span>
                                            </div>
                                            <div className="text-[11px] text-emerald-800 break-words">
                                              القاعات المشمولة: {grp.rooms.join('، ')}
                                            </div>
                                            {sup ? (
                                              <div className="flex flex-wrap items-center justify-between gap-2 bg-white rounded-lg p-2 border border-emerald-100">
                                                <div className="min-w-0 flex-1">
                                                  <div className="text-xs font-bold text-slate-900 break-words">{sup.student_name}</div>
                                                  {sup.observer_rank && <div className="text-[10px] text-emerald-700">{sup.observer_rank}</div>}
                                                </div>
                                                <div className="flex items-center gap-1 shrink-0">
                                                  <button onClick={() => toggleAttendance(sup.id, 'present')} className={`p-1.5 rounded-md border ${sup.attendance_status === 'present' ? 'bg-emerald-50 border-emerald-300 text-emerald-600' : 'border-slate-200 text-slate-400'}`} title="حاضر"><Check size={12} /></button>
                                                  <button onClick={() => toggleAttendance(sup.id, 'absent')} className={`p-1.5 rounded-md border ${sup.attendance_status === 'absent' ? 'bg-red-50 border-red-300 text-red-600' : 'border-slate-200 text-slate-400'}`} title="غائب"><X size={12} /></button>
                                                  <button onClick={() => toggleAttendance(sup.id, 'pending')} className={`px-2 py-1 rounded-md border text-[10px] font-bold ${sup.attendance_status === 'pending' || !sup.attendance_status ? 'bg-slate-100 border-slate-300 text-slate-600' : 'border-slate-200 text-slate-400'}`}>انتظار</button>
                                                </div>
                                              </div>
                                            ) : (
                                              <p className="text-[11px] text-amber-700 font-medium italic">بانتظار حجز مشرف من الهيئة التدريسية</p>
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}

                                  <div className="space-y-2">
                                    {roomsList.map((roomName) => {
                                      const observersInRoom = regularBookings.filter(b =>
                                        rooms.length > 0 ? assignments[b.id]?.roomName === roomName : true
                                      );
                                      return (
                                        <div key={roomName} className="bg-slate-50 rounded-xl p-2.5 space-y-2">
                                          <div className="text-xs font-bold text-indigo-700 break-words">{roomName}</div>
                                          {observersInRoom.length === 0 ? (
                                            <p className="text-[11px] text-slate-400 italic">لا يوجد مراقبون مخصصون بعد</p>
                                          ) : (
                                            observersInRoom.map((b) => {
                                              const studentObj = students.find(s => s.uid === b.student_id);
                                              return (
                                                <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 bg-white rounded-lg p-2 border border-slate-100">
                                                  <div className="min-w-0 flex-1">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                      <span className={`text-xs font-bold break-words ${b.is_swapped ? 'text-rose-600' : 'text-slate-800'}`}>{b.student_name}</span>
                                                      {b.is_swapped && (
                                                        <span className="text-[9px] font-bold bg-rose-50 text-rose-700 border border-rose-200 px-1.5 py-0.5 rounded">مبادلة</span>
                                                      )}
                                                      {isTechnicalObserver(b.observer_type) && (
                                                        <span className="text-[9px] font-bold bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded">هيئة فنية (أمين قاعة)</span>
                                                      )}
                                                    </div>
                                                    <div className="text-[10px] text-slate-400">{studentObj?.university_id || getObserverTypeDisplayLabel(b.observer_type)}</div>
                                                  </div>
                                                  <div className="flex items-center gap-1 shrink-0">
                                                    <button
                                                      onClick={() => toggleAttendance(b.id, 'present')}
                                                      className={`p-1.5 rounded-md border ${b.attendance_status === 'present' ? 'bg-emerald-50 border-emerald-300 text-emerald-600' : 'border-slate-200 text-slate-400'}`}
                                                      title="حاضر"
                                                    >
                                                      <Check size={12} />
                                                    </button>
                                                    <button
                                                      onClick={() => toggleAttendance(b.id, 'absent')}
                                                      className={`p-1.5 rounded-md border ${b.attendance_status === 'absent' ? 'bg-red-50 border-red-300 text-red-600' : 'border-slate-200 text-slate-400'}`}
                                                      title="غائب"
                                                    >
                                                      <X size={12} />
                                                    </button>
                                                    <button
                                                      onClick={() => toggleAttendance(b.id, 'pending')}
                                                      className={`px-2 py-1 rounded-md border text-[10px] font-bold ${b.attendance_status === 'pending' || !b.attendance_status ? 'bg-slate-100 border-slate-300 text-slate-600' : 'border-slate-200 text-slate-400'}`}
                                                    >
                                                      انتظار
                                                    </button>
                                                  </div>
                                                </div>
                                              );
                                            })
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>

                                  <div className="flex flex-wrap gap-2 pt-1">
                                    <button
                                      onClick={() => handleDownloadSlotCSV(slot)}
                                      className="flex-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold px-3 py-2 rounded-xl text-[11px] flex items-center justify-center gap-1.5 border border-indigo-100"
                                    >
                                      <Download size={13} />
                                      <span>تنزيل التوزيع (Excel)</span>
                                    </button>
                                    <button
                                      onClick={() => exportAttendanceSheetToExcel(slot, bookings, globalSettings)}
                                      className="flex-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold px-3 py-2 rounded-xl text-[11px] flex items-center justify-center gap-1.5 border border-emerald-100"
                                      title="كشف التفقد للطباعة والتوقيع اليدوي"
                                    >
                                      <FileText size={13} />
                                      <span>كشف التفقد للطباعة</span>
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {/* Desktop Table View */}
                      <div className="hidden md:block overflow-x-auto">
                        <table className="w-full text-right text-sm md:text-base">
                        <thead>
                          <tr className="bg-slate-50 text-slate-500 text-sm">
                            <th className="px-6 py-4 font-medium">المادة</th>
                            <th className="px-6 py-4 font-medium">التاريخ والوقت</th>
                            <th className="px-6 py-4 font-medium">الحجوزات</th>
                            <th className="px-6 py-4 font-medium">الإجراءات</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {yearSlots.map((slot) => {
                            const maxN = getEffectiveRoomsPerSupervisor(globalSettings);
                            const slotBookings = bookings.filter(b => b.slot_id === slot.id);
                            const sortedBookings = [...slotBookings].sort((a, b) => {
                              const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
                              const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
                              if (timeA !== timeB) return timeA - timeB;
                              return a.id.localeCompare(b.id);
                            });
                            const facultyBookings = sortedBookings.filter(b => isFacultyObserver(b.observer_type));
                            const regularBookings = sortedBookings.filter(b => !isFacultyObserver(b.observer_type));
                            const current = regularBookings.length;
                            const required = slot.required_invigilators;
                            const requiredSupervisors = getRequiredSupervisorsCount(slot, maxN);
                            const supervisorGroups = buildSupervisorRoomGroups(slot, maxN);
                            const assignments = getSlotDistributionAssignments(slot, sortedBookings, maxN);
                            const isFull = current >= required;

                            return (
                              <React.Fragment key={slot.id}>
                                <tr className={`transition-colors ${isFull ? 'bg-green-50/50' : 'hover:bg-slate-50'}`}>
                                  <td className="px-6 py-4">
                                    <div className="flex items-center gap-2">
                                      <p className="font-bold text-slate-900">{slot.course_name}</p>
                                      {isFull && <span className="text-[10px] bg-green-600 text-white px-2 py-0.5 rounded-full">مكتمل</span>}
                                    </div>
                                    <div className="flex items-center gap-2 mt-1">
                                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${slot.session_type === 'morning' ? 'bg-amber-50 text-amber-600' : 'bg-indigo-50 text-indigo-600'}`}>
                                        {slot.session_type === 'morning' ? 'صباحي' : 'مسائي'}
                                      </span>
                                      <button
                                        onClick={() => setExpandedSlotRooms(expandedSlotRooms === slot.id ? null : slot.id)}
                                        className="text-xs text-indigo-600 hover:text-indigo-800 underline font-semibold focus:outline-none"
                                      >
                                        {expandedSlotRooms === slot.id ? 'إخفاء التفاصيل' : 'تفاصيل القاعات والحضور ☰'}
                                      </button>
                                      <button
                                        onClick={() => setExpandedSlotRooms(expandedSlotRooms === slot.id ? null : slot.id)}
                                        className="inline-flex items-center justify-center w-6 h-6 bg-indigo-600 hover:bg-indigo-700 text-white rounded-md text-[11px] font-black transition-all shadow-xs"
                                        title="عرض توزيع القاعات وتفاصيل المادة الامتحانية"
                                      >
                                        ت
                                      </button>
                                    </div>
                                  </td>
                                  <td className="px-6 py-4">
                                    <div className="flex flex-col text-sm text-slate-600">
                                      <span className="flex items-center gap-1"><Calendar size={14} /> {slot.exam_date}</span>
                                      <span className="flex items-center gap-1"><Clock size={14} /> {slot.start_time} - {slot.end_time}</span>
                                    </div>
                                  </td>
                                  <td className="px-6 py-4">
                                    <div className="flex flex-col gap-1">
                                      <div className="flex justify-between text-xs mb-1">
                                        <span className={isFull ? 'text-green-600 font-bold' : 'text-slate-600 font-semibold'}>
                                          مراقبون: {current} / {required}
                                        </span>
                                      </div>
                                      <div className="w-28 h-1.5 bg-slate-100 rounded-full overflow-hidden mb-1">
                                        <div 
                                          className={`h-full transition-all ${isFull ? 'bg-green-500' : 'bg-indigo-500'}`} 
                                          style={{ width: `${Math.min((current / Math.max(1, required)) * 100, 100)}%` }}
                                        />
                                      </div>
                                      {requiredSupervisors > 0 && (
                                        <div className={`text-[11px] font-bold mb-1 ${facultyBookings.length >= requiredSupervisors ? 'text-emerald-700' : 'text-amber-700'}`}>
                                          مشرفون: {facultyBookings.length} / {requiredSupervisors}
                                        </div>
                                      )}
                                      <div className="flex flex-wrap gap-1">
                                        {sortedBookings.map(b => (
                                          <span key={b.id} className={`text-[10px] px-2 py-0.5 rounded-md flex items-center gap-1 ${b.is_swapped ? 'bg-rose-50 text-rose-700 border border-rose-200 font-bold' : isFacultyObserver(b.observer_type) ? 'bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold' : 'bg-slate-100 text-slate-600'}`}>
                                            <User size={10} />
                                            <span>{b.student_name}</span>
                                            {b.is_swapped && <span className="text-[9px] font-black text-rose-600">(مبادلة)</span>}
                                          </span>
                                        ))}
                                      </div>
                                    </div>
                                  </td>
                                  <td className="px-6 py-4">
                                    <div className="flex items-center gap-2">
                                      <button onClick={() => openEdit(slot)} className="p-2 text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors">
                                        <Edit2 size={18} />
                                      </button>
                                      <button 
                                        onClick={() => requestSecurityConfirm(
                                          () => handleDelete(slot.id),
                                          'حذف مادة',
                                          `يرجى إدخال كلمة المرور الموحدة لتأكيد حذف مادة: ${slot.course_name}`
                                        )} 
                                        className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                      >
                                        <Trash2 size={18} />
                                      </button>
                                    </div>
                                  </td>
                                </tr>

                                {expandedSlotRooms === slot.id && (
                                  <tr className="bg-slate-50/70">
                                    <td colSpan={4} className="px-6 py-4">
                                      <div className="bg-white rounded-2xl p-4 border border-slate-200/60 shadow-xs space-y-4 text-right">
                                        <div className="flex flex-wrap justify-between items-center gap-2 border-b border-slate-100 pb-3">
                                          <div>
                                            <span className="text-sm font-bold text-slate-800 font-sans block">توزيع المراقبين على القاعات وحالة الحضور</span>
                                            <span className="text-xs text-slate-500">
                                              التوزيع: {slot.observers_per_room ?? 3} مراقبين لكل قاعة بالتسلسل الزمني للحجز
                                            </span>
                                          </div>
                                          <button
                                            type="button"
                                            disabled={syncingSlotId === slot.id}
                                            onClick={async () => {
                                              setSyncingSlotId(slot.id);
                                              try {
                                                await syncSlotSecurityData({
                                                  slotId: slot.id,
                                                  slot,
                                                  roomConfig: roomConfigs[slot.id] || extractRoomConfig(slot),
                                                  slotBookings,
                                                  settings: globalSettings,
                                                  stripLegacyFromExamSlot: true,
                                                });
                                              } catch (err) {
                                                console.error('Failed to sync slot room assignments:', err);
                                                alert('تعذر تحديث توزيع القاعات لهذه المادة.');
                                              } finally {
                                                setSyncingSlotId(null);
                                              }
                                            }}
                                            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-xl text-xs font-bold transition-colors disabled:opacity-50"
                                          >
                                            {syncingSlotId === slot.id ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                                            <span>تحديث وتزامن التوزيع</span>
                                          </button>
                                        </div>

                                        {/* Faculty Supervisors Balanced Zone Groups (Desktop) */}
                                        {supervisorGroups.length > 0 && (
                                          <div className="bg-emerald-50/40 border border-emerald-200/80 rounded-2xl p-4 space-y-3">
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                              <span className="text-sm font-extrabold text-emerald-900">
                                                مشرفو القاعات (أعضاء الهيئة التدريسية (مشرف قاعة) — الحد الأقصى N={maxN} قاعات/مشرف)
                                              </span>
                                              <span className="text-xs font-bold bg-white text-emerald-800 border border-emerald-200 px-2.5 py-1 rounded-lg">
                                                {facultyBookings.length} / {requiredSupervisors} مشرفين
                                              </span>
                                            </div>
                                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                                              {supervisorGroups.map((grp, gIdx) => {
                                                const sup = facultyBookings[gIdx];
                                                return (
                                                  <div key={`${grp.zone}-${gIdx}`} className="bg-white rounded-xl p-3 border border-emerald-100 space-y-2">
                                                    <div className="flex items-center justify-between gap-2">
                                                      <span className="text-xs font-extrabold text-emerald-900">{grp.zoneLabel}</span>
                                                      <span className="text-[11px] font-bold bg-emerald-600 text-white px-2 py-0.5 rounded-md">
                                                        الرئيسية: {grp.primaryRoom}
                                                      </span>
                                                    </div>
                                                    <p className="text-[11px] text-slate-600">
                                                      القاعات المشمولة: <span className="font-bold text-slate-800">{grp.rooms.join('، ')}</span>
                                                    </p>
                                                    {sup ? (
                                                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                                                        <div>
                                                          <div className="flex items-center gap-1.5">
                                                            <span className={`text-xs font-bold ${sup.is_swapped ? 'text-rose-600' : 'text-slate-900'}`}>{sup.student_name}</span>
                                                            {sup.is_swapped && (
                                                              <span className="text-[9px] font-bold bg-rose-50 text-rose-700 border border-rose-200 px-1.5 py-0.5 rounded">مبادلة</span>
                                                            )}
                                                          </div>
                                                          {sup.observer_rank && <div className="text-[10px] text-emerald-700 font-semibold">{sup.observer_rank}</div>}
                                                        </div>
                                                        <div className="flex items-center gap-1">
                                                          <button onClick={() => toggleAttendance(sup.id, 'present')} title="حاضر" className={`p-1 rounded-md border transition-colors ${sup.attendance_status === 'present' ? 'bg-emerald-50 border-emerald-300 text-emerald-600' : 'border-slate-200 text-slate-400 hover:bg-slate-50'}`}><Check size={12} /></button>
                                                          <button onClick={() => toggleAttendance(sup.id, 'absent')} title="غائب" className={`p-1 rounded-md border transition-colors ${sup.attendance_status === 'absent' ? 'bg-red-50 border-red-300 text-red-600' : 'border-slate-200 text-slate-400 hover:bg-slate-50'}`}><X size={12} /></button>
                                                          <button onClick={() => toggleAttendance(sup.id, 'pending')} title="قيد الانتظار" className={`px-1.5 py-0.5 rounded-md border text-[9px] font-bold transition-colors ${sup.attendance_status === 'pending' || !sup.attendance_status ? 'bg-slate-100 border-slate-300 text-slate-600' : 'border-slate-200 text-slate-400 hover:bg-slate-50'}`}>انتظار</button>
                                                        </div>
                                                      </div>
                                                    ) : (
                                                      <p className="text-[11px] text-amber-700 font-medium italic pt-1 border-t border-slate-100">بانتظار حجز مشرف من الهيئة التدريسية</p>
                                                    )}
                                                  </div>
                                                );
                                              })}
                                            </div>
                                          </div>
                                        )}

                                        {/* 3-Column Table (Technical Staff & Observers) */}
                                        <div className="overflow-x-auto touch-pan-x border border-slate-100 rounded-xl">
                                          <table className="w-full text-right text-xs min-w-[600px] md:min-w-full">
                                            <thead>
                                              <tr className="bg-slate-50 text-slate-600 font-bold border-b border-slate-100">
                                                <th className="px-4 py-3 text-right">مكان المراقبة</th>
                                                <th className="px-4 py-3 text-right font-sans">اسم المراقب</th>
                                                <th className="px-4 py-3 text-right">حضور/غياب</th>
                                              </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100 bg-white">
                                              {(() => {
                                                const rooms = getSlotRooms(slot);
                                                const roomsList = rooms.length > 0 ? rooms : ['القاعة العامة'];
                                                return roomsList.flatMap((roomName) => {
                                                  const observersInRoom = regularBookings.filter(b => 
                                                    rooms.length > 0 
                                                      ? assignments[b.id]?.roomName === roomName 
                                                      : true
                                                  );

                                                  if (observersInRoom.length === 0) {
                                                    return (
                                                      <tr key={roomName} className="hover:bg-slate-50/30">
                                                        <td className="px-4 py-3 font-bold text-indigo-700">{roomName}</td>
                                                        <td colSpan={2} className="px-4 py-3 text-slate-400 italic">لا يوجد مراقبون مخصصون بعد</td>
                                                      </tr>
                                                    );
                                                  }

                                                  return observersInRoom.map((b) => {
                                                    const studentObj = students.find(s => s.uid === b.student_id);
                                                    return (
                                                      <tr key={b.id} className="hover:bg-slate-50/60 transition-colors">
                                                        <td className="px-4 py-3 font-bold text-indigo-700 align-middle">
                                                          {roomName}
                                                        </td>
                                                        <td className="px-4 py-3 text-slate-800">
                                                          <div className="flex items-center gap-1.5">
                                                            <span className={`font-bold ${b.is_swapped ? 'text-rose-600' : ''}`}>{b.student_name}</span>
                                                            {b.is_swapped && (
                                                              <span className="text-[9px] font-bold bg-rose-50 text-rose-700 border border-rose-200 px-1.5 py-0.5 rounded">مبادلة</span>
                                                            )}
                                                            {isTechnicalObserver(b.observer_type) && (
                                                              <span className="text-[9px] font-bold bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded">هيئة فنية (أمين قاعة)</span>
                                                            )}
                                                          </div>
                                                          <div className="text-[10px] text-slate-400">{studentObj?.university_id || getObserverTypeDisplayLabel(b.observer_type)}</div>
                                                        </td>
                                                        <td className="px-4 py-3">
                                                          <div className="flex items-center gap-1">
                                                            <button
                                                              onClick={() => toggleAttendance(b.id, 'present')}
                                                              title="حاضر"
                                                              className={`p-1 rounded-md border transition-colors ${b.attendance_status === 'present' ? 'bg-emerald-50 border-emerald-300 text-emerald-600' : 'border-slate-200 text-slate-400 hover:bg-slate-50'}`}
                                                            >
                                                              <Check size={12} className="font-black" />
                                                            </button>
                                                            <button
                                                              onClick={() => toggleAttendance(b.id, 'absent')}
                                                              title="غائب"
                                                              className={`p-1 rounded-md border transition-colors ${b.attendance_status === 'absent' ? 'bg-red-50 border-red-300 text-red-600' : 'border-slate-200 text-slate-400 hover:bg-slate-50'}`}
                                                            >
                                                              <X size={12} className="font-black" />
                                                            </button>
                                                            <button
                                                              onClick={() => toggleAttendance(b.id, 'pending')}
                                                              title="قيد الانتظار"
                                                              className={`px-1.5 py-0.5 rounded-md border text-[9px] font-bold transition-colors ${b.attendance_status === 'pending' || !b.attendance_status ? 'bg-slate-100 border-slate-300 text-slate-600' : 'border-slate-200 text-slate-400 hover:bg-slate-50'}`}
                                                            >
                                                              انتظار
                                                            </button>
                                                          </div>
                                                        </td>
                                                      </tr>
                                                    );
                                                  });
                                                });
                                              })()}
                                            </tbody>
                                          </table>
                                        </div>

                                        {/* Download & Upload Actions */}
                                        <div className="flex flex-wrap items-center gap-3">
                                          {/* Observers Roster */}
                                          <button
                                            onClick={() => handleDownloadSlotCSV(slot)}
                                            className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold px-4 py-2.5 rounded-2xl text-xs flex items-center gap-2 transition-all border border-indigo-100 shadow-xs"
                                          >
                                            <Download size={14} />
                                            <span>تنزيل حضور وتوزيع المراقبين (Excel)</span>
                                          </button>

                                          {/* Printable Inspection Sheet */}
                                          <button
                                            onClick={() => exportAttendanceSheetToExcel(slot, bookings, globalSettings)}
                                            className="bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold px-4 py-2.5 rounded-2xl text-xs flex items-center gap-2 transition-all border border-emerald-100 shadow-xs"
                                            title="تحميل كشف التفقد الميداني الجاهز للطباعة والتوقيع اليدوي"
                                          >
                                            <FileText size={14} />
                                            <span>تحميل كشف التفقد للطباعة (Excel)</span>
                                          </button>

                                          {/* Student Hall Distribution */}
                                          <button
                                            type="button"
                                            onClick={() => {
                                              handleCancelPreview();
                                              setInstructionType('distribution');
                                              setInstructionSlotId(slot.id);
                                              setInstructionModalOpen(true);
                                            }}
                                            className="flex items-center gap-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-100 rounded-2xl px-4 py-2.5 text-xs font-bold shadow-xs transition-all"
                                            title="عرض إرشادات ورفع جدول توزيع قاعات الطلاب"
                                          >
                                            <Upload size={14} />
                                            <span>رفع جدول توزيع قاعات الطلاب (CSV)</span>
                                          </button>

                                          {slot.student_distribution && slot.student_distribution.length > 0 && (
                                            <div className="flex items-center gap-2 inline-flex bg-emerald-50 border border-emerald-200 px-3 py-2 rounded-2xl">
                                              <span className="text-[11px] text-emerald-800 font-extrabold">
                                                ✅ تم رفع توزيع الطلاب ({slot.student_distribution.length} طالب)
                                              </span>
                                              <button
                                                onClick={() => handleClearStudentDistribution(slot.id)}
                                                className="p-1 text-red-600 hover:bg-red-50 rounded-lg transition-colors border border-transparent hover:border-red-100"
                                                title="حذف توزيع الطلاب"
                                              >
                                                <Trash2 size={13} />
                                              </button>
                                            </div>
                                          )}

                                          {/* Student Exam Results */}
                                          <button
                                            type="button"
                                            onClick={() => {
                                              handleCancelPreview();
                                              setInstructionType('results');
                                              setInstructionSlotId(slot.id);
                                              setInstructionModalOpen(true);
                                            }}
                                            className="flex items-center gap-1.5 bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-100 rounded-2xl px-4 py-2.5 text-xs font-bold shadow-xs transition-all"
                                            title="عرض إرشادات وترفيع نتائج وعلامات الطلاب"
                                          >
                                            <Upload size={14} />
                                            <span>ترفيع نتائج الطلاب الامتحانية (CSV)</span>
                                          </button>

                                          {slot.exam_results && slot.exam_results.length > 0 && (
                                            <div className="flex items-center gap-2 inline-flex bg-purple-50 border border-purple-200 px-3 py-2 rounded-2xl">
                                              <span className="text-[11px] text-purple-800 font-extrabold">
                                                ✅ تم رفع نتائج الطلاب ({slot.exam_results.length} طالب)
                                              </span>
                                              <button
                                                onClick={() => handleClearStudentResults(slot.id)}
                                                className="p-1 text-red-600 hover:bg-red-50 rounded-lg transition-colors border border-transparent hover:border-red-100"
                                                title="حذف نتائج الطلاب"
                                              >
                                                <Trash2 size={13} />
                                              </button>
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Security Code Confirm Modal */}
      {securityModalOpen && securityAction && (
        <SecurityConfirmModal
          isOpen={securityModalOpen}
          onClose={() => {
            setSecurityModalOpen(false);
            setSecurityAction(null);
          }}
          onConfirm={securityAction.onConfirm}
          title={securityAction.title}
          description={securityAction.description}
        />
      )}

      {/* Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm overflow-y-auto">
          <form 
            onSubmit={handleSubmit} 
            className="bg-white w-full max-w-2xl rounded-3xl shadow-2xl overflow-hidden my-8 animate-in fade-in zoom-in duration-200 flex flex-col max-h-[calc(100vh-2rem)] md:max-h-[90vh]"
          >
            <div className="p-6 border-b flex justify-between items-center bg-slate-50 shrink-0">
              <h2 className="text-xl font-bold text-slate-900">{editingSlot ? 'تعديل مادة' : 'إضافة مادة جديدة'}</h2>
              <button type="button" onClick={() => setIsModalOpen(false)} className="text-slate-400 hover:text-slate-600"><X size={24} /></button>
            </div>
            <div className="p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
              <div className="grid grid-cols-2 gap-4">
                <div className="col-span-2">
                  <label className="block text-sm font-medium text-slate-700 mb-1">اسم المادة</label>
                  <input
                    required
                    value={formData.course_name}
                    onChange={(e) => setFormData({ ...formData, course_name: e.target.value })}
                    className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">السنة الدراسية</label>
                  <select
                    value={formData.academic_year}
                    onChange={(e) => setFormData({ ...formData, academic_year: parseInt(e.target.value) as any })}
                    className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none"
                  >
                    {years.map(y => (
                      <option key={y} value={y}>
                        {y === 6 ? 'ماجستير أكاديمي' : y === 7 ? 'ماجستير تأهيل وتخصص' : `السنة ${yearNames[y-1]}`}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">نوع الفترة</label>
                  <select
                    value={formData.session_type}
                    onChange={(e) => setFormData({ ...formData, session_type: e.target.value as any })}
                    className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none"
                  >
                    <option value="morning">صباحية</option>
                    <option value="evening">مسائية</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="col-span-2">
                  <label className="block text-sm font-medium text-slate-700 mb-1">التاريخ</label>
                  <input
                    type="date"
                    required
                    value={formData.exam_date}
                    onChange={(e) => setFormData({ ...formData, exam_date: e.target.value })}
                    className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">وقت البدء (المباشرة)</label>
                  <input
                    type="time"
                    required
                    value={formData.start_time}
                    onChange={(e) => {
                      const newStart = e.target.value;
                      let newEnd = formData.end_time;
                      try {
                        const startParts = newStart.split(':');
                        const hours = parseInt(startParts[0]) || 9;
                        const minutes = parseInt(startParts[1]) || 0;
                        const totalMinutes = hours * 60 + minutes + Math.round(formData.duration_hours * 60);
                        const endHours = Math.floor(totalMinutes / 60) % 24;
                        const endMinutes = totalMinutes % 60;
                        newEnd = `${String(endHours).padStart(2, '0')}:${String(endMinutes).padStart(2, '0')}`;
                      } catch (err) {}
                      setFormData({ ...formData, start_time: newStart, end_time: newEnd });
                    }}
                    className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">مدة الامتحان (ساعات)</label>
                  <select
                    value={formData.duration_hours}
                    onChange={(e) => {
                      const newDuration = parseInt(e.target.value) || 2;
                      let newEnd = formData.end_time;
                      try {
                        if (formData.start_time) {
                          const startParts = formData.start_time.split(':');
                          const hours = parseInt(startParts[0]) || 9;
                          const minutes = parseInt(startParts[1]) || 0;
                          const totalMinutes = hours * 60 + minutes + Math.round(newDuration * 60);
                          const endHours = Math.floor(totalMinutes / 60) % 24;
                          const endMinutes = totalMinutes % 60;
                          newEnd = `${String(endHours).padStart(2, '0')}:${String(endMinutes).padStart(2, '0')}`;
                        }
                      } catch (err) {}
                      setFormData({ ...formData, duration_hours: newDuration, end_time: newEnd });
                    }}
                    className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none font-bold text-slate-800"
                  >
                    <option value={1}>ساعة واحدة (1)</option>
                    <option value={2}>ساعتان (2)</option>
                    <option value={3}>3 ساعات (3)</option>
                    <option value={4}>4 ساعات (4)</option>
                    <option value={5}>5 ساعات (5)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">وقت انتهاء الامتحان</label>
                  <input
                    type="time"
                    required
                    value={formData.end_time}
                    onChange={(e) => setFormData({ ...formData, end_time: e.target.value })}
                    className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>
              </div>

              {/* Dynamic room range inputs */}
              <div className="border-t border-slate-200 pt-4 space-y-3">
                <div className="flex justify-between items-center">
                  <h3 className="text-sm font-bold text-slate-800">توزيع وتحديد القاعات (المراسم والقاعات) لهذه المادة</h3>
                  <button
                    type="button"
                    onClick={addRoomRange}
                    className="flex items-center gap-1 text-xs font-bold text-indigo-600 hover:text-indigo-800 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 rounded-lg transition-colors"
                  >
                    <Plus size={14} />
                    <span>إضافة موقع +</span>
                  </button>
                </div>
                
                {formData.room_ranges && formData.room_ranges.length > 0 ? (
                  <div className="space-y-2.5 max-h-[220px] overflow-y-auto pr-1">
                    {formData.room_ranges.map((range, index) => (
                      <div key={index} className="flex flex-wrap md:flex-nowrap items-center gap-2 bg-slate-50 p-2 rounded-xl border border-slate-100 animate-in fade-in slide-in-from-top-1 duration-150">
                        <div className="flex-1 min-w-[120px]">
                          <select
                            value={range.type}
                            onChange={(e) => updateRoomRange(index, 'type', e.target.value as any)}
                            className="w-full px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-800 focus:ring-1 focus:ring-indigo-500 outline-none"
                          >
                            <option value="المرسم">المرسم</option>
                            <option value="البهو">البهو</option>
                            <option value="القبو">القبو</option>
                            <option value="القاعات">القاعات</option>
                            <option value="التوسع">التوسع</option>
                          </select>
                        </div>
                        
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-bold text-slate-500">من</span>
                          <input
                            type="number"
                            min="1"
                            value={range.from}
                            onChange={(e) => updateRoomRange(index, 'from', Math.max(1, parseInt(e.target.value) || 1))}
                            className="w-14 px-1.5 py-1 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-center focus:ring-1 focus:ring-indigo-500 outline-none"
                          />
                        </div>

                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-bold text-slate-500">إلى</span>
                          <input
                            type="number"
                            min="1"
                            value={range.to}
                            onChange={(e) => updateRoomRange(index, 'to', Math.max(1, parseInt(e.target.value) || 1))}
                            className="w-14 px-1.5 py-1 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-center focus:ring-1 focus:ring-indigo-500 outline-none"
                          />
                        </div>

                        <button
                          type="button"
                          onClick={() => removeRoomRange(index)}
                          className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors mr-auto"
                          title="حذف هذا الموقع"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-center py-6 bg-slate-50/50 rounded-2xl border border-dashed border-slate-200 p-4">
                    <p className="text-xs text-slate-400 font-medium">لا توجد قاعات أو مراسم محددة لهذه المادة حالياً</p>
                    <button
                      type="button"
                      onClick={addRoomRange}
                      className="mt-2 inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 hover:underline"
                    >
                      اضغط هنا لإضافة أول موقع
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-4 mt-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">كم مراقب تحتاج في كل مرسم/قاعة؟</label>
                    <input
                      type="number"
                      min="1"
                      value={formData.observers_per_room}
                      onChange={(e) => setFormData({ ...formData, observers_per_room: parseInt(e.target.value) || 3 })}
                      className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                    />
                  </div>
                  <div className="bg-indigo-50 p-3 rounded-2xl flex flex-col justify-center">
                    <span className="text-[10px] text-indigo-600 font-bold">الحساب التلقائي</span>
                    <span className="text-xs font-bold text-slate-700 mt-1">
                      عدد القاعات: {getRoomsCount(formData)} | المراقبون: {getRoomsCount(formData) * formData.observers_per_room}
                    </span>
                  </div>
                </div>
              </div>

              {getRoomsCount(formData) === 0 && (
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">عدد المراقبين المطلوب (يدوي)</label>
                  <input
                    type="number"
                    required
                    min="1"
                    value={isNaN(formData.required_invigilators) ? 2 : formData.required_invigilators}
                    onChange={(e) => setFormData({ ...formData, required_invigilators: parseInt(e.target.value) || 0 })}
                    className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>
              )}

            </div>

            <div className="p-6 border-t bg-slate-50 flex gap-3 shrink-0">
              <button 
                type="submit" 
                disabled={isSaving}
                className="flex-1 bg-indigo-600 text-white py-3 rounded-xl font-bold hover:bg-indigo-700 transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {isSaving && <Loader2 className="animate-spin" size={18} />}
                <span>حفظ</span>
              </button>
              <button type="button" onClick={() => setIsModalOpen(false)} className="flex-1 bg-slate-100 text-slate-600 py-3 rounded-xl font-bold hover:bg-slate-200 transition-colors">إلغاء</button>
            </div>
          </form>
        </div>
      )}

      {/* CSV Upload & Analysis Modal */}
      {isUploadModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 overflow-y-auto animate-in fade-in duration-200 text-right" dir="rtl">
          <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[calc(100vh-2rem)] md:max-h-[90vh] overflow-hidden flex flex-col shadow-xl border border-slate-100 animate-in zoom-in-95 duration-200">
            {/* Header */}
            <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between flex-row-reverse">
              <h2 className="text-xl font-bold text-slate-900 font-sans flex items-center gap-2">
                <Upload className="text-indigo-600" size={22} />
                <span>رفع وتحليل البرنامج التلقائي</span>
              </h2>
              <button 
                onClick={() => setIsUploadModalOpen(false)} 
                className="p-1.5 hover:bg-slate-100 rounded-xl transition-colors text-slate-400 hover:text-slate-600"
              >
                <X size={20} />
              </button>
            </div>

            {/* Content */}
            <div className="p-6 overflow-y-auto space-y-6 flex-1">
              {/* Educational Note & Example Table */}
              <div className="bg-indigo-50/70 border border-indigo-100 p-5 rounded-2xl space-y-4">
                <h3 className="text-sm font-bold text-indigo-900 flex items-center gap-2 flex-row-reverse">
                  <AlertCircle size={18} className="text-indigo-600" />
                  <span>تنويه وإرشادات هامة لتنسيق الملف:</span>
                </h3>
                <p className="text-xs text-indigo-950 leading-relaxed">
                  يتعرف النظام على البرنامج تلقائياً ويقوم بإنشاء فترات المراقبة بكبسة واحدة. يرجى كتابة الأعمدة التالية في ملف الاكسل ثم حفظه وتصديره بصيغة <strong>CSV (Comma delimited)</strong>:
                </p>

                <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 text-xs text-slate-700 font-medium">
                  <div className="bg-white p-2.5 rounded-lg border border-indigo-50 flex flex-col items-end">
                    <span className="font-bold text-indigo-700">اسم المادة</span>
                    <span className="text-[10px] text-slate-500 mt-1">اسم المقرر (مثال: تصميم معماري 1)</span>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-indigo-50 flex flex-col items-end">
                    <span className="font-bold text-indigo-700">السنة الدراسية</span>
                    <span className="text-[10px] text-slate-500 mt-1">رقم من 1-5 أو الكلمة (الأولى - الخامسة)</span>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-indigo-50 flex flex-col items-end">
                    <span className="font-bold text-indigo-700">تاريخ المادة</span>
                    <span className="text-[10px] text-slate-500 mt-1">التاريخ بتنسيق سنة-شهر-يوم (YYYY-MM-DD)</span>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-indigo-50 flex flex-col items-end">
                    <span className="font-bold text-indigo-700">وقت البدء</span>
                    <span className="text-[10px] text-slate-500 mt-1">بتنسيق 24 ساعة (مثال: 09:00 أو 13:30)</span>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-indigo-50 flex flex-col items-end col-span-2 lg:col-span-1">
                    <span className="font-bold text-indigo-700">مدة الامتحان</span>
                    <span className="text-[10px] text-slate-500 mt-1">مدة الامتحان بالساعات (مثال: ساعتان أو 3 ساعات أو 2)</span>
                  </div>
                </div>

                {/* Example Representation */}
                <div className="border border-indigo-100 rounded-xl overflow-hidden bg-white">
                   <div className="bg-indigo-600/5 px-3 py-1.5 border-b border-indigo-100 text-[11px] font-bold text-indigo-800 text-center">
                    مثال عن جدول ملف الاكسل المطلوب
                  </div>
                  <table className="w-full text-center text-[10px] border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-indigo-50 text-slate-600 font-bold">
                        <th className="p-2 border-l border-indigo-50">اسم المادة</th>
                        <th className="p-2 border-l border-indigo-50">السنة الدراسية</th>
                        <th className="p-2 border-l border-indigo-50">تاريخ المادة</th>
                        <th className="p-2 border-l border-indigo-50">وقت البدء</th>
                        <th className="p-2">مدة الامتحان</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="border-b border-slate-100 text-slate-700">
                        <td className="p-2 border-l border-indigo-50 font-medium">تصميم داخلي 3</td>
                        <td className="p-2 border-l border-indigo-50">الثالثة</td>
                        <td className="p-2 border-l border-indigo-50">2026-07-15</td>
                        <td className="p-2 border-l border-indigo-50">09:00</td>
                        <td className="p-2">ساعتان</td>
                      </tr>
                      <tr className="text-slate-700">
                        <td className="p-2 border-l border-indigo-50 font-medium font-sans">تاريخ العمارة 1</td>
                        <td className="p-2 border-l border-indigo-50">الأولى</td>
                        <td className="p-2 border-l border-indigo-50">2026-07-16</td>
                        <td className="p-2 border-l border-indigo-50">13:30</td>
                        <td className="p-2">ساعة واحدة</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Upload input area */}
              <div className="relative border-2 border-dashed border-slate-200 hover:border-indigo-500 rounded-2xl p-6 transition-all flex flex-col items-center justify-center bg-slate-50 hover:bg-indigo-50/10 cursor-pointer">
                <input
                  type="file"
                  accept=".csv"
                  onChange={handleCSVUpload}
                  className="absolute inset-0 opacity-0 cursor-pointer"
                />
                <Upload size={32} className="text-slate-400 mb-2" />
                <span className="text-sm font-bold text-slate-700">اسحب ملف الـ CSV هنا أو اضغط للاختيار</span>
                <span className="text-xs text-slate-400 mt-1">ملاحظة: يمكنك حفظ ملف الاكسل الخاص بك كـ CSV (Comma delimited) لرفعه هنا</span>
              </div>

              {/* Status alerts */}
              {importError && (
                <div className="p-4 bg-red-50 border border-red-100 text-red-700 text-xs font-bold rounded-xl flex items-center gap-2 flex-row-reverse">
                  <AlertCircle size={16} className="shrink-0" />
                  <span>{importError}</span>
                </div>
              )}

              {importSuccess && (
                <div className="p-4 bg-green-50 border border-green-100 text-green-700 text-xs font-bold rounded-xl flex items-center gap-2 flex-row-reverse">
                  <Check size={16} className="shrink-0 animate-bounce" />
                  <span>{importSuccess}</span>
                </div>
              )}

              {/* Parsed slots preview table */}
              {parsedSlots.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold text-slate-800">معاينة المواد والتحليل قبل الإنشاء والرفع:</h4>
                  <div className="border border-slate-100 rounded-xl overflow-x-auto touch-pan-x max-h-52 overflow-y-auto">
                    <table className="w-full text-right text-xs min-w-[550px] md:min-w-full">
                      <thead>
                        <tr className="bg-slate-50 text-slate-600 font-bold border-b border-slate-100">
                          <th className="p-2 text-right">اسم المادة</th>
                          <th className="p-2 text-right">السنة</th>
                          <th className="p-2 text-right">التاريخ والوقت</th>
                          <th className="p-2 text-right">الفترة</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {parsedSlots.map((s, idx) => {
                          const yearNamesShort = ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'ماجستير أكاديمي', 'ماجستير تأهيل وتخصص'];
                          return (
                            <tr key={idx} className="hover:bg-slate-50">
                              <td className="p-2 text-slate-800 font-bold">{s.course_name}</td>
                              <td className="p-2 text-slate-500 font-semibold">
                                {s.academic_year === 6 ? 'ماجستير أكاديمي' : s.academic_year === 7 ? 'ماجستير تأهيل وتخصص' : `السنة ${yearNamesShort[s.academic_year - 1] || s.academic_year}`}
                              </td>
                              <td className="p-2 text-slate-500 font-medium">
                                <div>{s.exam_date}</div>
                                <div className="text-[10px] text-slate-400">{s.start_time} - {s.end_time}</div>
                              </td>
                              <td className="p-2">
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  s.session_type === 'morning' ? 'bg-amber-50 text-amber-600' : 'bg-indigo-50 text-indigo-600'
                                }`}>
                                  {s.session_type === 'morning' ? 'صباحي' : 'مسائي'}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex gap-3">
              <button
                type="button"
                disabled={parsedSlots.length === 0 || importLoading}
                onClick={handleImportSlots}
                className="flex-1 bg-indigo-600 text-white py-3 rounded-xl font-bold hover:bg-indigo-700 transition-all flex items-center justify-center gap-2 text-sm shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {importLoading ? (
                  <>
                    <Loader2 className="animate-spin" size={18} />
                    <span>جاري تحليل وإنشاء الفترات...</span>
                  </>
                ) : (
                  <>
                    <Sparkles size={16} />
                    <span>إنشاء وتحليل الفترات ({parsedSlots.length})</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setIsUploadModalOpen(false)}
                className="flex-1 bg-white border border-slate-200 text-slate-700 py-3 rounded-xl font-bold hover:bg-slate-50 transition-colors text-sm"
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Unified CSV Upload Instructions Modal */}
      {instructionModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 overflow-y-auto animate-in fade-in duration-200 text-right" dir="rtl">
          <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[calc(100vh-2rem)] overflow-hidden flex flex-col shadow-xl border border-slate-100 animate-in zoom-in-95 duration-200">
            {/* Header */}
            <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between flex-row-reverse">
              <h2 className="text-xl font-bold text-slate-900 font-sans flex items-center gap-2">
                <HelpCircle className={instructionType === 'distribution' ? 'text-emerald-600' : 'text-purple-600'} size={22} />
                <span>
                  {instructionType === 'distribution' ? 'إرشادات رفع توزيع قاعات الطلاب' : 'إرشادات ترفيع علامات ونتائج الطلاب'}
                </span>
              </h2>
              <button 
                onClick={() => setInstructionModalOpen(false)} 
                className="p-1.5 hover:bg-slate-100 rounded-xl transition-colors text-slate-400 hover:text-slate-600"
              >
                <X size={20} />
              </button>
            </div>

            {/* Content */}
            <div className="p-6 overflow-y-auto space-y-6 flex-1 text-slate-700">
              {/* Show Status alerts for previews */}
              {previewError && (
                <div className="p-4 bg-red-50 border border-red-100 text-red-700 text-xs font-bold rounded-xl flex items-center gap-2 flex-row-reverse">
                  <AlertCircle size={16} className="shrink-0" />
                  <span>{previewError}</span>
                </div>
              )}

              {previewSuccess && (
                <div className="p-4 bg-green-50 border border-green-100 text-green-700 text-xs font-bold rounded-xl flex items-center gap-2 flex-row-reverse">
                  <Check size={16} className="shrink-0 animate-bounce" />
                  <span>{previewSuccess}</span>
                </div>
              )}

              {/* Conditional view: if preview is loaded, show preview table. Otherwise show instructions and upload zone */}
              {((instructionType === 'distribution' && parsedDistribution.length > 0) || (instructionType === 'results' && parsedResults.length > 0)) ? (
                // Preview Table View
                <div className="space-y-4 animate-in fade-in duration-200">
                  <div className="flex items-center justify-between flex-row-reverse bg-slate-50 p-4 rounded-2xl border border-slate-100">
                    <span className="text-xs text-slate-500 font-bold">اسم الملف المرفوع: <span className="text-slate-800 font-mono">{previewFileName}</span></span>
                    <button
                      onClick={handleCancelPreview}
                      className="text-xs text-red-600 font-bold hover:underline"
                    >
                      تغيير الملف / إعادة الرفع
                    </button>
                  </div>

                  <h4 className="text-xs font-bold text-slate-800">معاينة البيانات والتحليل قبل الحفظ:</h4>
                  <div className="border border-slate-100 rounded-2xl overflow-x-auto touch-pan-x max-h-80 overflow-y-auto bg-white shadow-xs">
                    {instructionType === 'distribution' ? (
                      <table className="w-full text-right text-xs min-w-full border-collapse">
                        <thead>
                          <tr className="bg-emerald-50/50 text-emerald-900 font-bold border-b border-emerald-100 sticky top-0 bg-white">
                            <th className="p-3 text-right">الرقم الامتحاني</th>
                            <th className="p-3 text-right">اسم الطالب</th>
                            <th className="p-3 text-right">القاعة الامتحانية / المكان</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {parsedDistribution.map((row, idx) => (
                            <tr key={idx} className="hover:bg-slate-50/50">
                              <td className="p-3 text-slate-500 font-mono font-medium">{row.exam_number || 'غير متوفر'}</td>
                              <td className="p-3 text-slate-800 font-bold">{row.student_name}</td>
                              <td className="p-3 text-emerald-700 font-semibold">{row.room}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : (
                      <table className="w-full text-right text-xs min-w-full border-collapse">
                        <thead>
                          <tr className="bg-purple-50/50 text-purple-900 font-bold border-b border-purple-100 sticky top-0 bg-white">
                            <th className="p-3 text-right">الرقم الامتحاني</th>
                            <th className="p-3 text-right">اسم الطالب</th>
                            <th className="p-3 text-center">عملي</th>
                            <th className="p-3 text-center">نظري</th>
                            <th className="p-3 text-center">المحصلة</th>
                            <th className="p-3 text-center">النتيجة</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {parsedResults.map((row, idx) => (
                            <tr key={idx} className="hover:bg-slate-50/50">
                              <td className="p-3 text-slate-505 font-bold">{row.exam_number}</td>
                              <td className="p-3 text-slate-800 font-bold">{row.student_name}</td>
                              <td className="p-3 text-center text-slate-500">{row.practical_grade}</td>
                              <td className="p-3 text-center text-slate-500">{row.theory_grade}</td>
                              <td className="p-3 text-center text-indigo-600 font-black">{row.final_score}</td>
                              <td className="p-3 text-center">
                                <span className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                                  row.status === 'ناجح' ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' : 'bg-red-50 text-red-700 border border-red-100'
                                }`}>
                                  {row.status}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>
              ) : (
                // Instructions & Upload Form View
                instructionType === 'distribution' ? (
                  // Distribution Instructions
                  <div className="space-y-4 animate-in fade-in duration-200">
                    <div className="bg-emerald-50/70 border border-emerald-100 p-5 rounded-2xl space-y-3">
                      <h3 className="text-sm font-bold text-emerald-900 flex items-center gap-2 flex-row-reverse">
                        <AlertCircle size={18} className="text-emerald-600" />
                        <span>تنسيق الأعمدة لجدول القاعات (3 أعمدة):</span>
                      </h3>
                      <p className="text-xs text-emerald-950 leading-relaxed">
                        يرجى إنشاء ملف إكسل يحتوي على 3 أعمدة رئيسية لتوزيع قاعات الطلاب، ثم تصديره وحفظه بصيغة <strong>CSV (Comma delimited)</strong>:
                      </p>

                      <div className="grid grid-cols-3 gap-3 text-xs text-slate-700 font-medium">
                        <div className="bg-white p-3 rounded-lg border border-emerald-100 flex flex-col items-end text-right">
                          <span className="font-bold text-emerald-700 text-[11px]">العمود الأول (1)</span>
                          <span className="text-[10px] text-slate-500 mt-1">الرقم الامتحاني</span>
                        </div>
                        <div className="bg-white p-3 rounded-lg border border-emerald-100 flex flex-col items-end text-right">
                          <span className="font-bold text-emerald-700 text-[11px]">العمود الثاني (2)</span>
                          <span className="text-[10px] text-slate-500 mt-1">اسم الطالب كامل</span>
                        </div>
                        <div className="bg-white p-3 rounded-lg border border-emerald-100 flex flex-col items-end text-right">
                          <span className="font-bold text-emerald-700 text-[11px]">العمود الثالث (3)</span>
                          <span className="text-[10px] text-slate-500 mt-1">القاعة الامتحانية / المكان</span>
                        </div>
                      </div>
                    </div>

                    {/* Example Table */}
                    <div className="border border-emerald-100 rounded-2xl overflow-hidden bg-white shadow-xs">
                      <div className="bg-emerald-600/5 px-4 py-2 border-b border-emerald-100 text-xs font-bold text-emerald-800 text-center">
                        مثال تطبيقي لملف الإكسل / CSV لتوزيع القاعات (3 أعمدة رئيسية)
                      </div>
                      <div className="overflow-x-auto touch-pan-x">
                        <table className="w-full text-center text-xs border-collapse">
                          <thead>
                            <tr className="bg-slate-50 border-b border-emerald-50 text-slate-600 font-bold">
                              <th className="p-3 border-l border-emerald-50">الرقم الامتحاني</th>
                              <th className="p-3 border-l border-emerald-50">اسم الطالب</th>
                              <th className="p-3">القاعة الامتحانية / المكان</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            <tr className="text-slate-700">
                              <td className="p-3 border-l border-emerald-50 font-mono font-medium">10243</td>
                              <td className="p-3 border-l border-emerald-50 font-bold">عامر الدين الحمامي</td>
                              <td className="p-3">القاعة الأولى</td>
                            </tr>
                            <tr className="text-slate-700 bg-slate-50/50">
                              <td className="p-3 border-l border-emerald-50 font-mono font-medium">10244</td>
                              <td className="p-3 border-l border-emerald-50 font-bold">رنا أحمد المحمد</td>
                              <td className="p-3">المرسم 4</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* File Upload Zone */}
                    <div className="pt-4 border-t border-slate-100">
                      <div className="flex flex-col items-center justify-center border-2 border-dashed border-emerald-200 rounded-2xl p-6 bg-emerald-50/20 hover:bg-emerald-50/40 transition-colors relative group">
                        <Upload size={32} className="text-emerald-500 group-hover:scale-110 transition-transform mb-2" />
                        <p className="text-xs font-bold text-emerald-800 mb-1">انقر هنا لاختيار ملف الـ CSV وتوزيع قاعات الطلاب لهذه المادة</p>
                        <p className="text-[10px] text-slate-400">يدعم الملفات بصيغة CSV فقط (ترميز UTF-8 أو Windows-1256)</p>
                        <input 
                          type="file" 
                          accept=".csv" 
                          onChange={handlePreviewStudentDistribution} 
                          className="absolute inset-0 opacity-0 cursor-pointer" 
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  // Results Instructions
                  <div className="space-y-4 animate-in fade-in duration-200">
                    <div className="bg-purple-50/70 border border-purple-100 p-5 rounded-2xl space-y-3">
                      <h3 className="text-sm font-bold text-purple-900 flex items-center gap-2 flex-row-reverse">
                        <AlertCircle size={18} className="text-purple-600" />
                        <span>تنسيق الأعمدة لملف العلامات والنتائج:</span>
                      </h3>
                      <p className="text-xs text-purple-950 leading-relaxed">
                        يرجى إنشاء ملف إكسل يحتوي على الأعمدة التالية لنتائج الطلاب، ثم تصديره بصيغة <strong>CSV (Comma delimited)</strong> لترفيع النتائج في النظام:
                      </p>

                      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs text-slate-700 font-medium">
                        <div className="bg-white p-2.5 rounded-lg border border-purple-100 flex flex-col items-end text-right">
                          <span className="font-bold text-purple-700">اسم الطالب</span>
                          <span className="text-[10px] text-slate-500 mt-1">الاسم الكامل للطالب.</span>
                        </div>
                        <div className="bg-white p-2.5 rounded-lg border border-purple-100 flex flex-col items-end text-right">
                          <span className="font-bold text-purple-700">الرقم الامتحاني</span>
                          <span className="text-[10px] text-slate-500 mt-1">الرقم الخاص ببطاقة الطالب الامتحانية.</span>
                        </div>
                        <div className="bg-white p-2.5 rounded-lg border border-purple-100 flex flex-col items-end text-right">
                          <span className="font-bold text-purple-700">اسم المادة</span>
                          <span className="text-[10px] text-slate-500 mt-1">اسم المقرر الامتحاني (اختياري).</span>
                        </div>
                        <div className="bg-white p-2.5 rounded-lg border border-purple-100 flex flex-col items-end text-right">
                          <span className="font-bold text-purple-700">علامة العملي</span>
                          <span className="text-[10px] text-slate-500 mt-1">درجة الجانب العملي للمقرر.</span>
                        </div>
                        <div className="bg-white p-2.5 rounded-lg border border-purple-100 flex flex-col items-end text-right">
                          <span className="font-bold text-purple-700">علامة النظري</span>
                          <span className="text-[10px] text-slate-500 mt-1">درجة الاختبار النظري الورقي.</span>
                        </div>
                        <div className="bg-white p-2.5 rounded-lg border border-purple-100 flex flex-col items-end text-right">
                          <span className="font-bold text-purple-700">المحصلة النهائية</span>
                          <span className="text-[10px] text-slate-500 mt-1">مجموع الدرجتين (النظري + العملي).</span>
                        </div>
                        <div className="bg-white p-2.5 rounded-lg border border-purple-100 flex flex-col items-end col-span-2 md:col-span-3 text-right">
                          <span className="font-bold text-purple-700">النتيجة (ناجح أو راسب)</span>
                          <span className="text-[10px] text-slate-500 mt-1">تحديد ما إذا كان الطالب "ناجح" أو "راسب" في المادة.</span>
                        </div>
                      </div>
                    </div>

                    {/* Example Table */}
                    <div className="border border-purple-100 rounded-2xl overflow-hidden bg-white shadow-xs">
                      <div className="bg-purple-600/5 px-4 py-2 border-b border-purple-100 text-xs font-bold text-purple-800 text-center">
                        مثال تطبيقي لملف الإكسل / CSV للعلامات والنتائج
                      </div>
                      <div className="overflow-x-auto touch-pan-x">
                        <table className="w-full text-center text-[11px] border-collapse min-w-[500px]">
                          <thead>
                            <tr className="bg-slate-50 border-b border-purple-50 text-slate-600 font-bold">
                              <th className="p-2 border-l border-purple-50">اسم الطالب</th>
                              <th className="p-2 border-l border-purple-50">الرقم الامتحاني</th>
                              <th className="p-2 border-l border-purple-50">اسم المادة</th>
                              <th className="p-2 border-l border-purple-50">علامة العملي</th>
                              <th className="p-2 border-l border-purple-50">علامة النظري</th>
                              <th className="p-2 border-l border-purple-50">المحصلة النهائية</th>
                              <th className="p-2">النتيجة</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            <tr className="text-slate-700">
                              <td className="p-2 border-l border-purple-50 font-bold">عامر الدين الحمامي</td>
                              <td className="p-2 border-l border-purple-50">40915</td>
                              <td className="p-2 border-l border-purple-50">تصميم معماري 1</td>
                              <td className="p-2 border-l border-purple-50">35</td>
                              <td className="p-2 border-l border-purple-50">45</td>
                              <td className="p-2 border-l border-purple-50 font-black">80</td>
                              <td className="p-2"><span className="bg-emerald-50 text-emerald-700 px-2.5 py-0.5 rounded-full font-bold">ناجح</span></td>
                            </tr>
                            <tr className="text-slate-700 bg-slate-50/50">
                              <td className="p-2 border-l border-purple-50 font-bold">رنا أحمد المحمد</td>
                              <td className="p-2 border-l border-purple-50">40916</td>
                              <td className="p-2 border-l border-purple-50">تصميم معماري 1</td>
                              <td className="p-2 border-l border-purple-50">20</td>
                              <td className="p-2 border-l border-purple-50">25</td>
                              <td className="p-2 border-l border-purple-50 font-black">45</td>
                              <td className="p-2"><span className="bg-red-50 text-red-700 px-2.5 py-0.5 rounded-full font-bold">راسب</span></td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* File Upload Zone */}
                    <div className="pt-4 border-t border-slate-100">
                      <div className="flex flex-col items-center justify-center border-2 border-dashed border-purple-200 rounded-2xl p-6 bg-purple-50/20 hover:bg-purple-50/40 transition-colors relative group">
                        <Upload size={32} className="text-purple-500 group-hover:scale-110 transition-transform mb-2" />
                        <p className="text-xs font-bold text-purple-800 mb-1">انقر هنا لاختيار ملف الـ CSV وترفيع نتائج وعلامات الطلاب لهذه المادة</p>
                        <p className="text-[10px] text-slate-400">يدعم الملفات بصيغة CSV فقط (ترميز UTF-8 أو Windows-1256)</p>
                        <input 
                          type="file" 
                          accept=".csv" 
                          onChange={handlePreviewStudentResults} 
                          className="absolute inset-0 opacity-0 cursor-pointer" 
                        />
                      </div>
                    </div>
                  </div>
                )
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex gap-3">
              {((instructionType === 'distribution' && parsedDistribution.length > 0) || (instructionType === 'results' && parsedResults.length > 0)) ? (
                <>
                  <button
                    type="button"
                    disabled={importLoading}
                    onClick={instructionType === 'distribution' ? handleSaveStudentDistribution : handleSaveStudentResults}
                    className={`flex-1 text-white py-3 rounded-2xl font-bold transition-all flex items-center justify-center gap-2 text-sm shadow-xs ${
                      instructionType === 'distribution' 
                        ? 'bg-emerald-600 hover:bg-emerald-700' 
                        : 'bg-purple-600 hover:bg-purple-700'
                    }`}
                  >
                    {importLoading ? (
                      <>
                        <Loader2 className="animate-spin" size={18} />
                        <span>جاري حفظ وتحليل البيانات...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles size={16} />
                        <span>
                          {instructionType === 'distribution' 
                            ? `إنشاء وتحليل التوزيع (${parsedDistribution.length})` 
                            : `إنشاء وتحليل العلامات (${parsedResults.length})`
                          }
                        </span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleCancelPreview}
                    className="flex-1 bg-white border border-slate-200 text-slate-700 py-3 rounded-2xl font-bold hover:bg-slate-50 transition-colors text-sm"
                  >
                    إلغاء التحديد
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setInstructionModalOpen(false)}
                  className={`flex-1 text-white py-3 rounded-2xl font-bold transition-colors text-sm ${
                    instructionType === 'distribution' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-purple-600 hover:bg-purple-700'
                  }`}
                >
                  فهمت الإرشادات
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
