import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { collection, onSnapshot, addDoc, query, where, deleteDoc, doc, updateDoc, increment } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { ExamSlot, Booking, AppSettings } from '../types';
import { handleFirestoreError, OperationType } from '../utils/errorHandlers';
import { Calendar as CalendarIcon, MapPin, Clock, Users, Check, AlertCircle, Loader2, ChevronRight, ChevronLeft, XCircle, Info, CheckCircle2, Lock } from 'lucide-react';
import { format, parseISO, differenceInHours, eachDayOfInterval, isSameDay, startOfMonth, endOfMonth, startOfWeek, endOfWeek, addDays, isWithinInterval } from 'date-fns';
import { ar } from 'date-fns/locale';
import {
  fetchMyObserverRoom,
  fetchServerTimeOffsetMs,
  getEffectiveTzOffset,
  getEffectiveUnlockHours,
  getEffectiveVisibilityMode,
  getObserverRoomWaitMessage,
  getSlotStartMs,
  isClientEstimateUnlocked,
} from '../utils/observerRoomSecurity';
import {
  checkTimeConflict,
  checkWeeklyBalanceEligibility,
  getEffectiveRequiredHours,
  isFacultyObserver,
  normalizeObserverType,
} from '../utils/observerRanks';

const safeParseISO = (dateStr: string | undefined | null): Date | null => {
  if (!dateStr) return null;
  try {
    const parsed = parseISO(dateStr);
    if (isNaN(parsed.getTime())) return null;
    return parsed;
  } catch (e) {
    return null;
  }
};

export default function BookingPage() {
  const { profile } = useAuth();
  const navigate = useNavigate();
  const [slots, setSlots] = useState<ExamSlot[]>([]);
  const [myBookingsRaw, setMyBookingsRaw] = useState<Booking[]>([]);
  const [slotStats, setSlotStats] = useState<Record<string, { count: number; supervisor_count: number; required_supervisors?: number }>>({});
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [globalSettings, setGlobalSettings] = useState<AppSettings | null>(null);
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [currentMonth, setCurrentMonth] = useState<Date>(new Date());
  const [viewMode, setViewMode] = useState<'calendar' | 'years'>('calendar');
  const [serverOffsetMs, setServerOffsetMs] = useState<number>(0);
  const [timeTick, setTimeTick] = useState<number>(Date.now());
  const [myRooms, setMyRooms] = useState<Record<string, { unlocked: boolean; roomName: string | null; supervisedRooms?: string[]; assignmentRole?: string }>>({});
  const [alertModal, setAlertModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    type: 'warning' | 'error' | 'success' | 'info';
    onConfirm?: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    type: 'info',
  });

  // Sync real server time offset from HTTP Date header (zero Firestore writes)
  useEffect(() => {
    let active = true;
    const syncTime = async () => {
      const offset = await fetchServerTimeOffsetMs();
      if (active) setServerOffsetMs(offset);
    };
    syncTime();

    const timer = setInterval(() => {
      setTimeTick(Date.now());
    }, 15000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncTime();
        setTimeTick(Date.now());
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleVisibility);

    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleVisibility);
    };
  }, []);

  const serverNowMs = timeTick + serverOffsetMs;

  const showAlert = (
    title: string,
    message: string,
    type: 'warning' | 'error' | 'success' | 'info',
    onConfirm?: () => void
  ) => {
    setAlertModal({
      isOpen: true,
      title,
      message,
      type,
      onConfirm,
    });
  };

  const myBookings = useMemo(() => {
    return myBookingsRaw.filter(b => slots.some(s => s.id === b.slot_id));
  }, [myBookingsRaw, slots]);

  const isFaculty = isFacultyObserver(profile?.observer_type);

  const getSlotOccupancy = (slot: ExamSlot) => {
    const stat = slotStats[slot.id];
    if (isFaculty) {
      const current = stat?.supervisor_count ?? 0;
      const hasSyncedSup = typeof stat?.required_supervisors === 'number';
      const required = hasSyncedSup ? stat!.required_supervisors! : 0;
      const isFull = hasSyncedSup ? (required > 0 ? current >= required : true) : false;
      return {
        current,
        required,
        isFull,
        isFaculty: true,
        label: hasSyncedSup
          ? `${current} / ${required} مشرفين`
          : `${current} مشرف (بانتظار مزامنة السعة)`,
      };
    }
    const current = typeof stat?.count === 'number' ? stat.count : (slot.current_invigilators || 0);
    const required = slot.required_invigilators;
    return {
      current,
      required,
      isFull: current >= required,
      isFaculty: false,
      label: `${current} / ${required} مراقبين`,
    };
  };

  useEffect(() => {
    if (profile && profile.status !== 'active') {
      navigate('/dashboard');
    }
  }, [profile, navigate]);

  useEffect(() => {
    if (!profile?.uid) return;

    const unsubscribeSettings = onSnapshot(doc(db, 'settings', 'global'), (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data() as AppSettings;
        setGlobalSettings(data);
      }
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'settings/global');
    });

    const unsubscribeSlots = onSnapshot(collection(db, 'exam_slots'), (snapshot) => {
      const slotsData = snapshot.docs
        .map(d => ({ id: d.id, ...d.data() } as ExamSlot))
        .filter(s => !s.isDeleted);
      setSlots(slotsData);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'exam_slots');
    });

    // Listen ONLY to the observer's own bookings (peer bookings are server-blocked for privacy & integrity)
    const myBookingsQuery = query(collection(db, 'bookings'), where('student_id', '==', profile.uid));
    const unsubscribeMyBookings = onSnapshot(myBookingsQuery, (snapshot) => {
      const bookingsData = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Booking));
      setMyBookingsRaw(bookingsData);
      setLoading(false);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'bookings');
    });

    // Read public numeric occupancy counts only (no names, emails, or room data)
    const unsubscribeStats = onSnapshot(collection(db, 'slot_stats'), (snapshot) => {
      const counts: Record<string, { count: number; supervisor_count: number; required_supervisors?: number }> = {};
      snapshot.docs.forEach(d => {
        const data = d.data();
        counts[d.id] = {
          count: typeof data?.count === 'number' ? data.count : 0,
          supervisor_count: typeof data?.supervisor_count === 'number' ? data.supervisor_count : 0,
          required_supervisors: typeof data?.required_supervisors === 'number' ? data.required_supervisors : undefined,
        };
      });
      setSlotStats(counts);
    }, (error) => {
      console.warn('Could not load slot_stats:', error);
    });

    return () => {
      unsubscribeSettings();
      unsubscribeSlots();
      unsubscribeMyBookings();
      unsubscribeStats();
    };
  }, [profile?.uid]);

  // Set initial calendar date to exam_start once
  const [initializedExamStart, setInitializedExamStart] = useState(false);
  useEffect(() => {
    if (!initializedExamStart && globalSettings?.exam_start) {
      const start = safeParseISO(globalSettings.exam_start);
      if (start) {
        setSelectedDate(start);
        setCurrentMonth(start);
        setInitializedExamStart(true);
      }
    }
  }, [globalSettings?.exam_start, initializedExamStart]);

  const visibilityMode = getEffectiveVisibilityMode(globalSettings);
  const unlockHours = getEffectiveUnlockHours(globalSettings);
  const tzOffset = getEffectiveTzOffset(globalSettings);
  const waitMessage = getObserverRoomWaitMessage(visibilityMode, unlockHours);

  // Signature of booked slot times so admin date/time edits instantly re-lock/re-evaluate rooms
  const bookedSlotsTimingSignature = useMemo(() => {
    return myBookings
      .map(b => {
        const s = slots.find(sl => sl.id === b.slot_id);
        const startMs = getSlotStartMs(s, tzOffset);
        return `${b.slot_id}:${s?.exam_date || ''}:${s?.start_time || ''}:${startMs ?? 'none'}`;
      })
      .join('|');
  }, [myBookings, slots, tzOffset]);

  const refreshMyRooms = useCallback(async () => {
    if (!profile?.uid || !globalSettings) return;
    if (myBookings.length === 0) {
      setMyRooms({});
      return;
    }

    const nextEntries: Record<string, { unlocked: boolean; roomName: string | null; supervisedRooms?: string[]; assignmentRole?: string }> = {};
    await Promise.all(
      myBookings.map(async (b) => {
        const slot = slots.find(s => s.id === b.slot_id);
        if (!slot || !isClientEstimateUnlocked(slot, globalSettings, serverNowMs)) {
          nextEntries[b.slot_id] = { unlocked: false, roomName: null };
          return;
        }
        const res = await fetchMyObserverRoom(slot.id, profile.uid);
        nextEntries[b.slot_id] = {
          unlocked: res.unlocked,
          roomName: res.roomName,
          supervisedRooms: res.supervisedRooms,
          assignmentRole: res.assignmentRole,
        };
      })
    );
    setMyRooms(nextEntries);
  }, [profile?.uid, globalSettings, myBookings, slots, serverNowMs]);

  useEffect(() => {
    setMyRooms({});
    refreshMyRooms();
  }, [visibilityMode, unlockHours, tzOffset, bookedSlotsTimingSignature]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!globalSettings || myBookings.length === 0) return;
    const needsCheck = myBookings.some(b => {
      const slot = slots.find(s => s.id === b.slot_id);
      if (!slot) return false;
      const estimatedOpen = isClientEstimateUnlocked(slot, globalSettings, serverNowMs);
      const cached = myRooms[b.slot_id];
      return (estimatedOpen && (!cached || !cached.unlocked)) || (!estimatedOpen && cached?.unlocked);
    });
    if (needsCheck) {
      refreshMyRooms();
    }
  }, [timeTick, serverOffsetMs]); // eslint-disable-line react-hooks/exhaustive-deps

  const getRoomDisplay = (slot: ExamSlot) => {
    const entry = myRooms[slot.id];
    const estimatedOpen = isClientEstimateUnlocked(slot, globalSettings, serverNowMs);
    if (estimatedOpen && entry?.unlocked && entry.roomName) {
      return {
        isUnlocked: true,
        roomName: entry.roomName,
        supervisedRooms: entry.supervisedRooms || [entry.roomName],
        assignmentRole: entry.assignmentRole || 'observer',
      };
    }
    return { isUnlocked: false, roomName: null, supervisedRooms: [], assignmentRole: undefined };
  };

  const getRegistrationMessage = () => {
    if (loading || !globalSettings) return "جاري تحميل الإعدادات...";

    const now = new Date(serverNowMs);
    const start = globalSettings.registration_start ? new Date(globalSettings.registration_start) : null;
    const end = globalSettings.registration_end ? new Date(globalSettings.registration_end) : null;

    if (start) start.setHours(0, 0, 0, 0);
    if (end) end.setHours(23, 59, 59, 999);

    if (!globalSettings.registration_open) {
      return "عذراً، فترة الحجز غير متاحة حالياً. يمكنك المتابعة بمجرد فتح التسجيل من قبل الإدارة.";
    }

    if (start && now < start) {
      return `سيُفتح التسجيل قريباً في ${globalSettings.registration_start}${end ? ` ويستمر حتى ${globalSettings.registration_end}` : ''}. نرحّب بمشاركتك!`;
    }

    if (end && now > end) {
      return "شكراً لاهتمامك! انتهت فترة الحجز المحددة حالياً.";
    }

    return null;
  };

  const isRegistrationActive = () => {
    if (loading || !globalSettings) return false;
    return getRegistrationMessage() === null;
  };

  const regMessage = getRegistrationMessage();

  const handleBook = async (slot: ExamSlot) => {
    if (!profile) return;

    if (!isRegistrationActive()) {
      showAlert('فترة الحجز غير متاحة', 'عذراً، فترة الحجز غير متاحة حالياً. يمكنك المتابعة بمجرد فتح الفترة من قبل الإدارة.', 'warning');
      return;
    }

    const occupancy = getSlotOccupancy(slot);
    if (occupancy.isFull) {
      showAlert(
        'اكتملت المقاعد المتاحة',
        isFaculty
          ? 'شكراً لاهتمامك! اكتمل عدد مشرفي القاعات (أعضاء الهيئة التدريسية) في هذه الفترة حالياً. يرجى التفضّل باختيار فترة أخرى متاحة.'
          : 'شكراً لاهتمامك! اكتملت المقاعد المتاحة في هذه الفترة حالياً. يرجى التفضّل باختيار فترة أخرى متاحة.',
        'warning'
      );
      return;
    }

    // Strict time-conflict prevention across ALL observer categories
    const conflictCheck = checkTimeConflict(slot, myBookings, slots);
    if (conflictCheck.conflict) {
      showAlert(
        'تداخل في التوقيت',
        conflictCheck.message || 'عذراً، لديك حجز آخر يتداخل مع هذه الفترة الزمنية. يرجى اختيار فترة مختلفة أو تعديل حجزك السابق.',
        'warning'
      );
      return;
    }

    const totalBookedHours = myBookings.reduce((acc, curr) => acc + Math.abs(Number(curr.booked_hours || 0)), 0);
    const requiredHours = getEffectiveRequiredHours(profile, globalSettings);

    let slotHours = 2;
    if (slot.duration_hours !== undefined) {
      slotHours = Math.max(1, Math.abs(Number(slot.duration_hours)));
    } else {
      try {
        const startTime = safeParseISO(`2000-01-01T${slot.start_time}`);
        const endTime = safeParseISO(`2000-01-01T${slot.end_time}`);
        if (startTime && endTime) {
          slotHours = Math.max(1, Math.abs(differenceInHours(endTime, startTime))) || 2;
        } else {
          slotHours = 2;
        }
      } catch (e) {
        slotHours = 2;
      }
    }

    if (totalBookedHours >= requiredHours) {
      showAlert(
        'اكتمل نصابك الساعي',
        'أحسنت وشكراً لجهودك! لقد أكملت نصابك الساعي بالكامل، ولست بحاجة لحجز فترات إضافية.',
        'warning'
      );
      return;
    }

    // Weekly balanced distribution check (Sun–Thu cumulative caps + one-slot grace rule)
    const weeklyCheck = checkWeeklyBalanceEligibility({
      profile,
      settings: globalSettings,
      targetSlot: slot,
      myBookings,
      allSlots: slots,
      requiredHours,
    });
    if (!weeklyCheck.allowed) {
      showAlert(
        'التوزيع المتوازن للأسابيع',
        weeklyCheck.message || 'شكراً لك! لقد أكملت الحد المسموح به لهذا الأسبوع. يرجى التفضّل بإكمال بقية حجوزاتك في الأسبوع التالي.',
        'warning'
      );
      return;
    }

    const proceedWithBooking = async () => {
      setActionLoading(slot.id);
      try {
        const canonicalType = normalizeObserverType(profile.observer_type);
        await addDoc(collection(db, 'bookings'), {
          student_id: profile.uid,
          slot_id: slot.id,
          booked_hours: slotHours,
          student_name: profile.name,
          course_name: slot.course_name,
          exam_date: slot.exam_date,
          observer_type: canonicalType,
          observer_rank: profile.observer_rank || '',
          createdAt: new Date(serverNowMs).toISOString()
        });
        // Atomically increment the member's own numeric pool counter (never touches room config)
        try {
          await updateDoc(
            doc(db, 'slot_stats', slot.id),
            isFaculty ? { supervisor_count: increment(1) } : { count: increment(1) }
          );
        } catch (statsErr) {
          console.warn('Could not increment slot_stats:', statsErr);
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'bookings');
      } finally {
        setActionLoading(null);
      }
    };

    if (totalBookedHours + slotHours > requiredHours) {
      showAlert(
        'ملاحظة لطيفة',
        'ساعات هذه المادة تتجاوز المتبقي من نصابك قليلاً، وقد أتحنا لك حجزها لتتمكّن من إكمال نصابك بمرونة.',
        'warning',
        proceedWithBooking
      );
    } else {
      await proceedWithBooking();
    }
  };

  const handleCancel = async (slotId: string) => {
    if (!isRegistrationActive()) {
      showAlert('فترة الحجز غير متاحة', 'عذراً، فترة الحجز غير متاحة حالياً. يمكنك تعديل حجوزاتك بمجرد فتح الفترة من قبل الإدارة.', 'warning');
      return;
    }

    const booking = myBookings.find(b => b.slot_id === slotId);
    const slot = slots.find(s => s.id === slotId);
    if (!booking || !slot) return;

    setActionLoading(slotId);
    try {
      await deleteDoc(doc(db, 'bookings', booking.id));
      try {
        const cancelIsFaculty = isFacultyObserver(booking.observer_type || profile?.observer_type);
        await updateDoc(
          doc(db, 'slot_stats', slotId),
          cancelIsFaculty ? { supervisor_count: increment(-1) } : { count: increment(-1) }
        );
      } catch (statsErr) {
        console.warn('Could not decrement slot_stats:', statsErr);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `bookings/${booking.id}`);
    } finally {
      setActionLoading(null);
    }
  };

  const formatDateSafe = (dateStr: string | undefined) => {
    if (!dateStr) return 'غير محدد';
    try {
      const parsed = safeParseISO(dateStr);
      return parsed ? format(parsed, 'dd MMMM yyyy', { locale: ar }) : dateStr;
    } catch (e) {
      return dateStr;
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="animate-spin text-indigo-600" size={40} />
      </div>
    );
  }

  return (
    <div className="space-y-6 md:space-y-8">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl md:text-3xl font-bold text-slate-900">حجز فترات المراقبة</h1>
          <p className="text-slate-500 mt-1 text-sm md:text-base">اختر من الفترات المتاحة أدناه لإكمال ساعاتك المطلوبة</p>
        </div>
        <div className="flex bg-slate-100 p-1 rounded-2xl w-full sm:w-fit self-end md:self-auto">
          <button
            onClick={() => setViewMode('calendar')}
            className={`flex-1 sm:flex-initial px-4 py-2 rounded-xl text-sm font-bold transition-all ${viewMode === 'calendar' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
          >
            عرض التقويم
          </button>
          <button
            onClick={() => setViewMode('years')}
            className={`flex-1 sm:flex-initial px-4 py-2 rounded-xl text-sm font-bold transition-all ${viewMode === 'years' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
          >
            عرض حسب السنوات
          </button>
        </div>
      </header>

      {/* Real-time Registration and Exams Schedule Panel */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6" dir="rtl">
        {/* Card 1: Registration and Booking Period */}
        <div className={`rounded-3xl border p-5 md:p-6 flex flex-col justify-between gap-4 transition-all shadow-sm ${
          isRegistrationActive()
            ? 'bg-emerald-50/30 border-emerald-100 text-emerald-950'
            : 'bg-rose-50/30 border-rose-100 text-rose-950'
        }`}>
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-3 min-w-0">
              <div className={`p-2.5 rounded-2xl shrink-0 ${isRegistrationActive() ? 'bg-emerald-100/80 text-emerald-700' : 'bg-rose-100/80 text-rose-700'}`}>
                <CalendarIcon size={22} />
              </div>
              <div className="min-w-0">
                <h2 className="font-bold text-base text-slate-800">فترة التسجيل وحجز المراقبات</h2>
                <p className="text-xs text-slate-500 mt-0.5">النطاق المتاح لحجز الفترات أو التعديل عليها وإلغائها</p>
              </div>
            </div>

            <span className={`px-3 py-1 rounded-full text-xs font-bold shrink-0 ${
              isRegistrationActive()
                ? 'bg-emerald-100 text-emerald-800'
                : 'bg-rose-100 text-rose-800'
            }`}>
              {isRegistrationActive() ? 'مفتوح الآن' : 'مغلق حالياً'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3 bg-white/95 border border-slate-100 p-4 rounded-2xl text-right">
            <div className="min-w-0">
              <span className="block text-xs font-medium text-slate-400">تاريخ بدء التسجيل</span>
              <span className="text-sm font-bold text-slate-700 mt-1 block break-words">
                {formatDateSafe(globalSettings?.registration_start)}
              </span>
            </div>
            <div className="border-r border-slate-100 pr-3 min-w-0">
              <span className="block text-xs font-medium text-slate-400">تاريخ إغلاق الحجز</span>
              <span className="text-sm font-bold text-slate-700 mt-1 block break-words">
                {formatDateSafe(globalSettings?.registration_end)}
              </span>
            </div>
          </div>

          <p className="text-xs leading-relaxed text-slate-500">
            {isRegistrationActive() ? (
              <span className="flex items-start gap-1.5">
                <span className="text-emerald-500 text-sm shrink-0">●</span>
                <span>بإمكانك حجز وتعديل فتراتك بحرية تامة حتى موعد الإغلاق المحدد.</span>
              </span>
            ) : (
              <span className="flex items-start gap-1.5 text-rose-600 font-medium">
                <span className="text-rose-500 text-sm shrink-0">●</span>
                <span className="break-words">{regMessage || 'عذراً، فترة الحجز غير متاحة حالياً. يمكنك المتابعة أو تعديل حجوزاتك بمجرد فتح الفترة من قبل الإدارة.'}</span>
              </span>
            )}
          </p>
        </div>

        {/* Card 2: Exams Period */}
        <div className="bg-indigo-50/30 border border-indigo-100/60 rounded-3xl p-5 md:p-6 flex flex-col justify-between gap-4 text-indigo-950 shadow-sm">
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-2.5 rounded-2xl bg-indigo-100/80 text-indigo-700 shrink-0">
                <Clock size={22} />
              </div>
              <div className="min-w-0">
                <h2 className="font-bold text-base text-slate-800">فترة الامتحانات المعتمدة</h2>
                <p className="text-xs text-slate-500 mt-0.5">النطاق الزمني الكلي لجميع فترات وجداول الامتحانات</p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 bg-white/95 border border-slate-100 p-4 rounded-2xl text-right">
            <div className="min-w-0">
              <span className="block text-xs font-medium text-slate-400">تاريخ أول امتحان</span>
              <span className="text-sm font-bold text-slate-700 mt-1 block break-words">
                {formatDateSafe(globalSettings?.exam_start)}
              </span>
            </div>
            <div className="border-r border-slate-100 pr-3 min-w-0">
              <span className="block text-xs font-medium text-slate-400">تاريخ آخر امتحان</span>
              <span className="text-sm font-bold text-slate-700 mt-1 block break-words">
                {formatDateSafe(globalSettings?.exam_end)}
              </span>
            </div>
          </div>

          <p className="text-xs leading-relaxed text-slate-500 flex items-start gap-1.5">
            <Info size={14} className="text-indigo-500 shrink-0 mt-0.5" />
            <span>هذا النطاق هو المعتمد في جدول الكلية للفصل الدراسي الحالي.</span>
          </p>
        </div>
      </div>

      {viewMode === 'calendar' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 md:gap-8">
          {/* Calendar Sidebar */}
          <div className="lg:col-span-1 space-y-6">
            <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-5 md:p-6">
              <div className="flex items-center justify-between mb-5">
                <h2 className="text-lg md:text-xl font-bold text-slate-900">تقويم الامتحانات</h2>
                <div className="flex gap-1.5">
                  <button
                    onClick={() => setCurrentMonth(addDays(startOfMonth(currentMonth), -1))}
                    className="p-2 hover:bg-slate-50 rounded-xl text-slate-400"
                    aria-label="الشهر السابق"
                  >
                    <ChevronRight size={20} />
                  </button>
                  <button
                    onClick={() => setCurrentMonth(addDays(endOfMonth(currentMonth), 1))}
                    className="p-2 hover:bg-slate-50 rounded-xl text-slate-400"
                    aria-label="الشهر التالي"
                  >
                    <ChevronLeft size={20} />
                  </button>
                </div>
              </div>

              <div className="text-center mb-4 font-bold text-indigo-600">
                {format(currentMonth, 'MMMM yyyy', { locale: ar })}
              </div>

              <div className="grid grid-cols-7 gap-1 mb-2">
                {['ح', 'ن', 'ث', 'ر', 'خ', 'ج', 'س'].map(day => (
                  <div key={day} className="text-center text-xs font-bold text-slate-400 py-2">{day}</div>
                ))}
              </div>

              <div className="grid grid-cols-7 gap-1">
                {(() => {
                  const monthStart = startOfMonth(currentMonth);
                  const monthEnd = endOfMonth(monthStart);
                  const startDate = startOfWeek(monthStart);
                  const endDate = endOfWeek(monthEnd);
                  const calendarDays = eachDayOfInterval({ start: startDate, end: endDate });

                  const examStartParsed = globalSettings?.exam_start ? safeParseISO(globalSettings.exam_start) : null;
                  const examEndParsed = globalSettings?.exam_end ? safeParseISO(globalSettings.exam_end) : null;
                  const examInterval = examStartParsed && examEndParsed
                    ? { start: examStartParsed, end: examEndParsed }
                    : null;

                  return calendarDays.map(day => {
                    const isCurrentMonth = isSameDay(startOfMonth(day), monthStart);
                    const isSelected = isSameDay(day, selectedDate);
                    const hasSlots = slots.some(s => {
                      const parsed = safeParseISO(s.exam_date);
                      return parsed ? isSameDay(parsed, day) : false;
                    });
                    const isExamPeriod = examInterval ? isWithinInterval(day, examInterval) : false;
                    const isDisabled = !isExamPeriod && isCurrentMonth;

                    return (
                      <button
                        key={day.toString()}
                        onClick={() => !isDisabled && setSelectedDate(day)}
                        disabled={isDisabled}
                        className={`
                          aspect-square flex flex-col items-center justify-center rounded-xl text-sm transition-all relative
                          ${!isCurrentMonth ? 'text-slate-200' : 'text-slate-700'}
                          ${isSelected ? 'bg-indigo-600 text-white shadow-md' : 'hover:bg-slate-50'}
                          ${isExamPeriod && isCurrentMonth && !isSelected ? 'bg-indigo-50/50' : ''}
                          ${isDisabled ? 'opacity-20 cursor-not-allowed grayscale' : ''}
                        `}
                      >
                        <span>{format(day, 'd')}</span>
                        {hasSlots && (
                          <div className={`w-1 h-1 rounded-full mt-1 ${isSelected ? 'bg-white' : 'bg-indigo-600'}`} />
                        )}
                      </button>
                    );
                  });
                })()}
              </div>

              <div className="mt-6 space-y-2">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <div className="w-3 h-3 rounded bg-indigo-50 shrink-0" />
                  <span>فترة الامتحانات المحددة</span>
                </div>
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <div className="w-3 h-3 rounded-full bg-indigo-600 shrink-0" />
                  <span>أيام تحتوي على فترات مراقبة</span>
                </div>
              </div>
            </div>
          </div>

          {/* Slots List */}
          <div className="lg:col-span-2 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl md:text-2xl font-bold text-slate-900">
                فترات يوم {format(selectedDate, 'EEEE d MMMM', { locale: ar })}
              </h2>
              <div className="bg-indigo-50 text-indigo-600 px-4 py-1.5 rounded-2xl text-xs md:text-sm font-bold shrink-0">
                {slots.filter(s => {
                  const parsed = safeParseISO(s.exam_date);
                  return parsed ? isSameDay(parsed, selectedDate) : false;
                }).length} فترات متاحة
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
              {slots
                .filter(s => {
                  const parsed = safeParseISO(s.exam_date);
                  return parsed ? isSameDay(parsed, selectedDate) : false;
                })
                .sort((a, b) => a.start_time.localeCompare(b.start_time))
                .map((slot) => (
                  <SlotCard
                    key={slot.id}
                    slot={slot}
                    myBooking={myBookings.find(b => b.slot_id === slot.id)}
                    roomDisplay={getRoomDisplay(slot)}
                    waitMessage={waitMessage}
                    occupancy={getSlotOccupancy(slot)}
                    actionLoading={actionLoading}
                    isRegistrationActive={isRegistrationActive()}
                    onBook={handleBook}
                    onCancel={handleCancel}
                  />
                ))}

              {slots.filter(s => {
                const parsed = safeParseISO(s.exam_date);
                return parsed ? isSameDay(parsed, selectedDate) : false;
              }).length === 0 && (
                <div className="col-span-full py-12 text-center bg-slate-50 rounded-3xl border border-dashed border-slate-200">
                  <CalendarIcon className="mx-auto text-slate-300 mb-4" size={40} />
                  <p className="text-slate-400 text-sm">لا توجد فترات مراقبة في هذا اليوم.</p>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-10">
          {[1, 2, 3, 4, 5, 6, 7].map((year) => {
            const yearSlots = slots.filter(s => s.academic_year === year);
            const yearNames = ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'ماجستير أكاديمي', 'ماجستير تأهيل وتخصص'];

            if (yearSlots.length === 0) return null;

            return (
              <section key={year} className="space-y-5">
                <div className="flex items-center gap-4">
                  <div className="h-px flex-1 bg-slate-200" />
                  <h2 className="text-lg md:text-xl font-bold text-slate-500 px-3 shrink-0">
                    {year === 6 ? 'ماجستير أكاديمي' : year === 7 ? 'ماجستير تأهيل وتخصص' : `السنة ${yearNames[year - 1]}`}
                  </h2>
                  <div className="h-px flex-1 bg-slate-200" />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-6">
                  {yearSlots
                    .sort((a, b) => a.exam_date.localeCompare(b.exam_date) || a.start_time.localeCompare(b.start_time))
                    .map((slot) => (
                      <SlotCard
                        key={slot.id}
                        slot={slot}
                        myBooking={myBookings.find(b => b.slot_id === slot.id)}
                        roomDisplay={getRoomDisplay(slot)}
                        waitMessage={waitMessage}
                        occupancy={getSlotOccupancy(slot)}
                        actionLoading={actionLoading}
                        isRegistrationActive={isRegistrationActive()}
                        onBook={handleBook}
                        onCancel={handleCancel}
                        showDate
                      />
                    ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* Custom Alert/Warning Modal */}
      {alertModal.isOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200 text-right" dir="rtl">
          <div className="bg-white w-full max-w-md rounded-3xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200 border border-slate-100 flex flex-col">
            <div className="p-6 pb-4 flex items-center gap-3 border-b border-slate-50 bg-slate-50/50">
              {alertModal.type === 'error' && (
                <div className="w-10 h-10 rounded-full bg-red-50 flex items-center justify-center text-red-600 shrink-0">
                  <XCircle size={22} />
                </div>
              )}
              {alertModal.type === 'warning' && (
                <div className="w-10 h-10 rounded-full bg-amber-50 flex items-center justify-center text-amber-600 shrink-0">
                  <AlertCircle size={22} />
                </div>
              )}
              {alertModal.type === 'success' && (
                <div className="w-10 h-10 rounded-full bg-emerald-50 flex items-center justify-center text-emerald-600 shrink-0">
                  <CheckCircle2 size={22} />
                </div>
              )}
              {alertModal.type === 'info' && (
                <div className="w-10 h-10 rounded-full bg-indigo-50 flex items-center justify-center text-indigo-600 shrink-0">
                  <Info size={22} />
                </div>
              )}
              <h3 className="text-lg font-bold text-slate-900 break-words">{alertModal.title}</h3>
            </div>

            <div className="p-6">
              <p className="text-slate-600 leading-relaxed text-sm whitespace-pre-line text-right break-words">{alertModal.message}</p>
            </div>

            <div className="p-6 pt-0 flex gap-3">
              {alertModal.onConfirm ? (
                <>
                  <button
                    onClick={() => {
                      const confirmCallback = alertModal.onConfirm;
                      setAlertModal(prev => ({ ...prev, isOpen: false }));
                      if (confirmCallback) confirmCallback();
                    }}
                    className="flex-1 bg-indigo-600 text-white py-3 rounded-xl font-bold hover:bg-indigo-700 transition-colors"
                  >
                    تأكيد الحجز
                  </button>
                  <button
                    onClick={() => setAlertModal(prev => ({ ...prev, isOpen: false }))}
                    className="flex-1 bg-slate-100 text-slate-600 py-3 rounded-xl font-bold hover:bg-slate-200 transition-colors"
                  >
                    تراجع
                  </button>
                </>
              ) : (
                <button
                  onClick={() => setAlertModal(prev => ({ ...prev, isOpen: false }))}
                  className="w-full bg-indigo-600 text-white py-3 rounded-xl font-bold hover:bg-indigo-700 transition-colors"
                >
                  حسناً
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface SlotCardProps {
  slot: ExamSlot;
  myBooking?: Booking;
  roomDisplay: { isUnlocked: boolean; roomName: string | null; supervisedRooms: string[]; assignmentRole?: string };
  waitMessage: string;
  occupancy: { current: number; required: number; isFull: boolean; isFaculty: boolean; label: string };
  actionLoading: string | null;
  isRegistrationActive: boolean;
  onBook: (slot: ExamSlot) => void;
  onCancel: (slotId: string) => void;
  showDate?: boolean;
}

function SlotCard({ slot, myBooking, roomDisplay, waitMessage, occupancy, actionLoading, isRegistrationActive, onBook, onCancel, showDate }: SlotCardProps) {
  const isBooked = Boolean(myBooking);
  const isFull = occupancy.isFull;
  const yearNames = ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'ماجستير أكاديمي', 'ماجستير تأهيل وتخصص'];

  return (
    <div
      className={`
        bg-white rounded-3xl shadow-sm border p-5 md:p-6 flex flex-col transition-all text-right
        ${isBooked ? 'border-indigo-200 ring-1 ring-indigo-100' : 'border-slate-100'}
        ${isFull && !isBooked ? 'opacity-75 grayscale-[0.5]' : ''}
      `}
    >
      <div className="flex justify-between items-start gap-2 mb-3">
        <div className="flex flex-col gap-1 items-start min-w-0">
          <span className={`
            px-3 py-1 rounded-full text-[10px] font-bold w-fit
            ${slot.session_type === 'morning' ? 'bg-amber-50 text-amber-600' : 'bg-indigo-50 text-indigo-600'}
          `}>
            {slot.session_type === 'morning' ? 'فترة صباحية' : 'فترة مسائية'}
          </span>
          {showDate ? (
            <span className="text-[11px] font-bold text-indigo-600 break-words">
              {(() => {
                const parsed = safeParseISO(slot.exam_date);
                return parsed ? format(parsed, 'EEEE d MMMM', { locale: ar }) : slot.exam_date || 'تاريخ غير صالح';
              })()}
            </span>
          ) : (
            <span className="text-[11px] font-bold text-slate-400">
              {slot.academic_year === 6 ? 'ماجستير أكاديمي' : slot.academic_year === 7 ? 'ماجستير تأهيل وتخصص' : `السنة ${yearNames[slot.academic_year - 1]}`}
            </span>
          )}
        </div>
        {isBooked && (
          <span className="flex items-center gap-1 text-emerald-600 text-xs font-bold shrink-0">
            <Check size={14} />
            <span>تم الحجز</span>
          </span>
        )}
      </div>

      <h3 className="text-base md:text-lg font-bold text-slate-900 mb-3 leading-snug break-words min-h-[2.75rem]">
        {slot.course_name}
      </h3>

      <div className="space-y-2.5 mb-5 flex-1 text-right">
        <div className="flex items-center gap-2.5 text-slate-600">
          <Clock size={16} className="text-slate-400 shrink-0" />
          <span className="text-xs font-medium">{slot.start_time} - {slot.end_time}</span>
        </div>

        {/* Never reveal slot location while locked */}
        {isBooked && roomDisplay.isUnlocked && roomDisplay.roomName && (
          <div className="flex items-center gap-2.5 text-indigo-700">
            <MapPin size={16} className="text-indigo-500 shrink-0" />
            <span className="text-xs font-bold break-words">{roomDisplay.roomName}</span>
          </div>
        )}

        <div className="flex items-center gap-2.5 text-slate-600">
          <Users size={16} className="text-slate-400 shrink-0" />
          <span className="text-xs">
            {occupancy.label}
            {isFull && !isBooked && (
              <span className="mr-2 text-red-500 font-bold">(اكتمل)</span>
            )}
          </span>
        </div>

        {/* Display Assigned Room / Supervised Rooms (when unlocked by server) or Static Lock Notice */}
        {isBooked && myBooking && (
          <div className="mt-3 pt-3 border-t border-slate-100 space-y-2.5">
            {roomDisplay.isUnlocked && roomDisplay.roomName ? (
              roomDisplay.assignmentRole === 'supervisor' && roomDisplay.supervisedRooms.length > 0 ? (
                <div className="bg-emerald-50/80 border border-emerald-200 p-3 rounded-xl space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-[11px] font-bold text-emerald-900">القاعة الرئيسية للتواجد الدائم فيها:</span>
                    <span className="bg-emerald-600 text-white px-2.5 py-0.5 rounded-lg font-bold">{roomDisplay.roomName}</span>
                  </div>
                  <div className="text-[11px] text-emerald-800 break-words">
                    <span className="font-bold">القاعات التي تشرف عليها: </span>
                    {roomDisplay.supervisedRooms.join('، ')}
                  </div>
                </div>
              ) : (
                <div className="bg-indigo-50/70 border border-indigo-100 p-2.5 rounded-xl flex flex-wrap items-center justify-between gap-2 text-indigo-900 text-xs font-bold">
                  <span className="text-[11px] text-indigo-700 font-semibold">القاعة المخصصة لك:</span>
                  <span className="bg-indigo-600 text-white px-2.5 py-0.5 rounded-lg text-xs break-words">{roomDisplay.roomName}</span>
                </div>
              )
            ) : (
              <div className="bg-amber-50 border border-amber-200 p-3 rounded-xl flex items-start gap-2 text-amber-900 text-xs font-semibold leading-relaxed">
                <Lock size={14} className="text-amber-600 shrink-0 mt-0.5" />
                <span className="break-words">{waitMessage}</span>
              </div>
            )}

            {myBooking.attendance_status && myBooking.attendance_status !== 'pending' && (
              <div className={`p-2.5 rounded-xl border flex items-center justify-between text-xs font-bold ${
                myBooking.attendance_status === 'present'
                  ? 'bg-emerald-50/70 border-emerald-100 text-emerald-800'
                  : 'bg-red-50/70 border-red-100 text-red-800'
              }`}>
                <span className="text-[11px] font-semibold">حالة حضورك:</span>
                <span className={`px-2 py-0.5 rounded-lg text-white text-[11px] ${
                  myBooking.attendance_status === 'present' ? 'bg-emerald-600' : 'bg-red-600'
                }`}>
                  {myBooking.attendance_status === 'present' ? 'حاضر' : 'غائب'}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="mt-auto">
        {isBooked ? (
          <button
            onClick={() => onCancel(slot.id)}
            disabled={actionLoading === slot.id || !isRegistrationActive}
            className="w-full py-2.5 bg-red-50 text-red-600 rounded-xl text-sm font-bold hover:bg-red-100 transition-colors disabled:opacity-50"
          >
            {actionLoading === slot.id ? <Loader2 className="animate-spin mx-auto" size={18} /> : 'إلغاء الحجز'}
          </button>
        ) : (
          <button
            onClick={() => onBook(slot)}
            disabled={isFull || actionLoading === slot.id || !isRegistrationActive}
            className={`
              w-full py-2.5 rounded-xl text-sm font-bold transition-colors disabled:opacity-50
              ${isFull || !isRegistrationActive ? 'bg-slate-100 text-slate-400 cursor-not-allowed' : 'bg-indigo-600 text-white hover:bg-indigo-700'}
            `}
          >
            {actionLoading === slot.id ? (
              <Loader2 className="animate-spin mx-auto" size={18} />
            ) : !isRegistrationActive ? (
              'غير متاح حالياً'
            ) : isFull ? (
              'اكتملت المقاعد'
            ) : (
              'حجز الآن'
            )}
          </button>
        )}
      </div>
    </div>
  );
}
