import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { collection, query, where, onSnapshot, doc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { Booking, AppSettings, GroupNote, ExamSlot } from '../types';
import { handleFirestoreError, OperationType } from '../utils/errorHandlers';
import { Clock, CheckCircle, AlertCircle, Calendar as CalendarIcon, MessageSquare, CheckCircle2, XCircle, Download, Bell, MapPin, Lock } from 'lucide-react';
import { usePWA } from '../hooks/usePWA';
import {
  fetchMyObserverRoom,
  fetchServerTimeOffsetMs,
  getEffectiveTzOffset,
  getEffectiveUnlockHours,
  getEffectiveVisibilityMode,
  getObserverRoomShortBadge,
  getObserverRoomWaitMessage,
  getSlotEndMs,
  getSlotStartMs,
  isClientEstimateUnlocked,
} from '../utils/observerRoomSecurity';
import {
  formatObserverTypeWithRank,
  getEffectiveRequiredHours,
} from '../utils/observerRanks';
import NoteInputWithModal from '../components/NoteInputWithModal';
import ObserverSwapHub from '../components/ObserverSwapHub';

export default function StudentDashboard() {
  const { profile, user } = useAuth();
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [slots, setSlots] = useState<ExamSlot[]>([]);
  const [loading, setLoading] = useState(true);
  const [globalSettings, setGlobalSettings] = useState<AppSettings | null>(null);
  const [currentNote, setCurrentNote] = useState<GroupNote | null>(null);
  const { canInstall, installApp } = usePWA();
  const [trimTimeLeft, setTrimTimeLeft] = useState<string>('');
  const [serverOffsetMs, setServerOffsetMs] = useState<number>(0);
  const [timeTick, setTimeTick] = useState<number>(Date.now());
  const [myRooms, setMyRooms] = useState<Record<string, { unlocked: boolean; roomName: string | null; supervisedRooms?: string[]; assignmentRole?: string; checked: boolean }>>({});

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

  useEffect(() => {
    if (!profile?.uid) return;

    const unsubscribeSettings = onSnapshot(doc(db, 'settings', 'global'), (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data() as AppSettings;
        setGlobalSettings({
          registration_open: data.registration_open ?? true,
          registration_start: data.registration_start ?? '',
          registration_end: data.registration_end ?? '',
          exam_start: data.exam_start ?? '',
          exam_end: data.exam_end ?? '',
          default_required_hours: data.default_required_hours ?? 16,
          trim_hours_duration: data.trim_hours_duration ?? 6,
          trim_hours_deadline: data.trim_hours_deadline ?? null,
          trim_hours_target: data.trim_hours_target ?? null,
          trim_hours_started_at: data.trim_hours_started_at ?? null,
          trim_hours_processed: data.trim_hours_processed ?? false,
          observer_room_unlock_hours: data.observer_room_unlock_hours,
          observer_room_visibility_mode: data.observer_room_visibility_mode,
          exam_timezone_offset_minutes: data.exam_timezone_offset_minutes,
          rank_required_hours: data.rank_required_hours,
          faculty_rooms_per_supervisor: data.faculty_rooms_per_supervisor,
          faculty_weekly_balance_enabled: data.faculty_weekly_balance_enabled,
          technical_weekly_balance_enabled: data.technical_weekly_balance_enabled,
          swap_max_per_observer: data.swap_max_per_observer,
          swap_min_hours_before_exam: data.swap_min_hours_before_exam,
        });
      }
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'settings/global');
    });

    return () => unsubscribeSettings();
  }, [profile?.uid]);

  useEffect(() => {
    if (!globalSettings?.trim_hours_deadline) {
      setTrimTimeLeft('');
      return;
    }
    const interval = setInterval(() => {
      const diff = new Date(globalSettings.trim_hours_deadline!).getTime() - (Date.now() + serverOffsetMs);
      if (diff <= 0) {
        setTrimTimeLeft('انتهت المهلة - سيتم تقليص الساعات تلقائياً');
        clearInterval(interval);
      } else {
        const hours = Math.floor(diff / (1000 * 60 * 60));
        const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
        const seconds = Math.floor((diff % (1000 * 60)) / 1000);
        setTrimTimeLeft(`متبقي ${hours} ساعة و ${minutes} دقيقة و ${seconds} ثانية`);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [globalSettings?.trim_hours_deadline, serverOffsetMs]);

  useEffect(() => {
    if (!profile?.uid) return;

    const q = query(collection(db, 'bookings'), where('student_id', '==', profile.uid));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const bookingsData = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Booking));
      setBookings(bookingsData);
      setLoading(false);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'bookings');
    });

    const unsubscribeSlots = onSnapshot(collection(db, 'exam_slots'), (snapshot) => {
      const slotsData = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as ExamSlot));
      setSlots(slotsData);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'exam_slots');
    });

    return () => {
      unsubscribe();
      unsubscribeSlots();
    };
  }, [profile?.uid]);

  useEffect(() => {
    if (!profile?.uid) return;

    const status = profile.status || 'pending';
    const docRef = doc(db, 'group_notes', status);

    const unsubscribe = onSnapshot(docRef, (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        if (data && data.content && data.content.trim() !== '') {
          setCurrentNote({
            id: docSnap.id,
            content: data.content,
            admin_name: data.admin_name || 'الإدارة',
            admin_id: data.admin_id || '',
            timestamp: data.timestamp
          });
        } else {
          setCurrentNote(null);
        }
      } else {
        setCurrentNote(null);
      }
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, `group_notes/${status}`);
    });

    return () => unsubscribe();
  }, [profile?.uid, profile?.status]);

  const activeBookings = useMemo(() => {
    return bookings
      .filter(b => {
        const slot = slots.find(s => s.id === b.slot_id);
        return slot && !slot.isDeleted;
      })
      .sort((a, b) => {
        const dateCompare = (a.exam_date || '').localeCompare(b.exam_date || '');
        if (dateCompare !== 0) return dateCompare;
        const slotA = slots.find(s => s.id === a.slot_id);
        const slotB = slots.find(s => s.id === b.slot_id);
        return (slotA?.start_time || '').localeCompare(slotB?.start_time || '');
      });
  }, [bookings, slots]);

  const visibilityMode = getEffectiveVisibilityMode(globalSettings);
  const unlockHours = getEffectiveUnlockHours(globalSettings);
  const tzOffset = getEffectiveTzOffset(globalSettings);

  // Signature of all booked slot times so any admin date/time edit immediately re-evaluates room locks
  const bookedSlotsTimingSignature = useMemo(() => {
    return activeBookings
      .map(b => {
        const s = slots.find(sl => sl.id === b.slot_id);
        const startMs = getSlotStartMs(s, tzOffset);
        return `${b.slot_id}:${s?.exam_date || ''}:${s?.start_time || ''}:${startMs ?? 'none'}`;
      })
      .join('|');
  }, [activeBookings, slots, tzOffset]);

  // Fetch server-gated room assignments; clear immediately whenever policy or exam time changes
  const refreshMyRooms = useCallback(async () => {
    if (!profile?.uid || !globalSettings) return;
    if (activeBookings.length === 0) {
      setMyRooms({});
      return;
    }

    const nextEntries: Record<string, { unlocked: boolean; roomName: string | null; supervisedRooms?: string[]; assignmentRole?: string; checked: boolean }> = {};

    await Promise.all(
      activeBookings.map(async (b) => {
        const slot = slots.find(s => s.id === b.slot_id);
        if (!slot) {
          nextEntries[b.slot_id] = { unlocked: false, roomName: null, checked: true };
          return;
        }
        // Fast client pre-check purely to avoid spamming Firestore with permission-denied reads before time.
        // Firestore Security Rules (`request.time`) remain the authoritative server gate.
        if (!isClientEstimateUnlocked(slot, globalSettings, serverNowMs)) {
          nextEntries[b.slot_id] = { unlocked: false, roomName: null, checked: true };
          return;
        }
        const res = await fetchMyObserverRoom(slot.id, profile.uid);
        nextEntries[b.slot_id] = {
          unlocked: res.unlocked,
          roomName: res.roomName,
          supervisedRooms: res.supervisedRooms,
          assignmentRole: res.assignmentRole,
          checked: true,
        };
      })
    );

    setMyRooms(nextEntries);
  }, [profile?.uid, globalSettings, activeBookings, slots, serverNowMs]);

  // Immediately clear cached rooms when admin changes visibility mode/hours or postpones/edits an exam
  useEffect(() => {
    setMyRooms({});
    refreshMyRooms();
  }, [visibilityMode, unlockHours, tzOffset, bookedSlotsTimingSignature]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-check periodically as server time advances into unlock window
  useEffect(() => {
    if (!globalSettings || activeBookings.length === 0) return;
    const needsCheck = activeBookings.some(b => {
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

  // Helper returning safe display info for an observer's room
  const getRoomDisplay = (slotId: string) => {
    const entry = myRooms[slotId];
    const slot = slots.find(s => s.id === slotId);
    const estimatedUnlocked = slot ? isClientEstimateUnlocked(slot, globalSettings, serverNowMs) : false;

    if (estimatedUnlocked && entry?.unlocked && entry.roomName) {
      return {
        isUnlocked: true,
        roomName: entry.roomName,
        supervisedRooms: entry.supervisedRooms || [entry.roomName],
        assignmentRole: entry.assignmentRole || 'observer',
      };
    }

    return {
      isUnlocked: false,
      roomName: null,
      supervisedRooms: [] as string[],
      assignmentRole: undefined as string | undefined,
    };
  };

  // Calculate active or next upcoming observation using university timezone & server-synced time
  const getNextOrActiveObservation = () => {
    if (activeBookings.length === 0) return null;

    const nowTime = serverNowMs;

    const parsed = activeBookings.map(b => {
      const slot = slots.find(s => s.id === b.slot_id);
      if (!slot) return null;
      const startTimeStr = slot.start_time || '00:00';
      const endTimeStr = slot.end_time || '23:59';

      const startMs = getSlotStartMs(slot, tzOffset);
      const endMs = getSlotEndMs(slot, tzOffset);
      if (startMs === null || endMs === null) return null;

      return {
        booking: b,
        slot,
        startDate: new Date(startMs),
        endDate: new Date(endMs),
        roomDisplay: getRoomDisplay(b.slot_id),
        startTimeStr,
        endTimeStr,
      };
    }).filter((item): item is NonNullable<typeof item> => item !== null);

    const active = parsed.find(item => nowTime >= item.startDate.getTime() && nowTime <= item.endDate.getTime());
    if (active) {
      return { type: 'active' as const, ...active };
    }

    const upcoming = parsed
      .filter(item => item.startDate.getTime() > nowTime)
      .sort((a, b) => a.startDate.getTime() - b.startDate.getTime());

    if (upcoming.length > 0) {
      return { type: 'upcoming' as const, ...upcoming[0] };
    }

    return null;
  };

  const nextOrActiveObs = getNextOrActiveObservation();

  const getRelativeTimeStr = (targetDate: Date) => {
    const diffMs = targetDate.getTime() - serverNowMs;
    if (diffMs <= 0) return 'تبدأ الآن';
    const diffMins = Math.floor(diffMs / (1000 * 60));
    if (diffMins < 60) return `تبدأ خلال ${diffMins} دقيقة`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `تبدأ خلال ${diffHours} ساعة و ${diffMins % 60} دقيقة`;
    const diffDays = Math.floor(diffHours / 24);
    return `تبدأ خلال ${diffDays} يوم و ${diffHours % 24} ساعة`;
  };

  const totalBookedHours = activeBookings.reduce((acc, curr) => acc + Math.abs(Number(curr.booked_hours || 0)), 0);
  const requiredHours = getEffectiveRequiredHours(profile, globalSettings);
  const remainingHours = Math.max(0, requiredHours - totalBookedHours);
  const progress = Math.min(100, (totalBookedHours / requiredHours) * 100);

  const isTargetedByTrimming =
    !!(globalSettings?.trim_hours_deadline &&
      new Date(globalSettings.trim_hours_deadline).getTime() > serverNowMs &&
      totalBookedHours > (globalSettings.trim_hours_target || requiredHours));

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

  const regMessage = getRegistrationMessage();
  const waitMessage = getObserverRoomWaitMessage(visibilityMode, unlockHours);
  const shortWaitBadge = getObserverRoomShortBadge(visibilityMode, unlockHours);

  const handleUpdateStudentNote = async (note: string) => {
    if (!profile?.uid) return;
    try {
      await updateDoc(doc(db, 'users', profile.uid), {
        student_note: note
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${profile.uid}`);
    }
  };

  if (loading) {
    return (
      <div className="animate-pulse space-y-8">
        <div className="h-32 bg-slate-200 rounded-3xl w-full"></div>
        <div className="h-64 bg-slate-200 rounded-3xl w-full"></div>
      </div>
    );
  }

  return (
    <div className="space-y-6 md:space-y-8">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl md:text-3xl font-bold text-slate-900 break-words">مرحباً، {profile?.name}</h1>
            {profile?.observer_type && (
              <span className="bg-indigo-50 text-indigo-700 px-3 py-1 rounded-full text-xs font-bold border border-indigo-200">
                {formatObserverTypeWithRank(profile.observer_type, profile.observer_rank)}
              </span>
            )}
            {profile?.status === 'active' ? (
              <span className="flex items-center gap-1 bg-emerald-50 text-emerald-600 px-3 py-1 rounded-full text-xs font-bold ring-1 ring-emerald-200">
                <CheckCircle2 size={14} /> مفعل
              </span>
            ) : profile?.status === 'frozen' ? (
              <span className="flex items-center gap-1 bg-rose-50 text-rose-600 px-3 py-1 rounded-full text-xs font-bold ring-1 ring-rose-200">
                <XCircle size={14} /> مجمد
              </span>
            ) : (
              <span className="flex items-center gap-1 bg-amber-50 text-amber-600 px-3 py-1 rounded-full text-xs font-bold ring-1 ring-amber-200">
                <Clock size={14} /> قيد الدراسة
              </span>
            )}
          </div>
          <p className="text-slate-500 mt-1 text-sm md:text-base">إليك ملخص ساعات المراقبة الخاصة بك</p>
        </div>

        <div className="flex flex-col md:flex-row items-stretch md:items-center gap-3">
          {canInstall && (
            <button
              onClick={installApp}
              className="flex items-center justify-center gap-2 px-6 py-2.5 bg-indigo-600 text-white rounded-xl font-bold text-sm hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-200"
            >
              <Download size={18} />
              <span>تنزيل التطبيق</span>
            </button>
          )}
          <div className="w-full md:w-80">
            <label className="block text-[10px] text-slate-400 font-medium mb-1 mr-2">ملاحظة للأدمن</label>
            <NoteInputWithModal
              initialValue={profile?.student_note || ''}
              onSave={handleUpdateStudentNote}
              placeholder="اكتب ملاحظة للأدمن..."
              label="تحديث ملاحظتك للأدمن"
              rows={2}
              inputClassName="bg-white shadow-xs"
            />
          </div>
        </div>
      </header>

      {profile?.admin_note && (
        <div className="bg-indigo-50 border border-indigo-100 p-5 md:p-6 rounded-3xl flex items-start gap-3 md:gap-4 text-indigo-900 shadow-sm">
          <div className="p-2 bg-white rounded-xl text-indigo-600 shadow-sm shrink-0">
            <MessageSquare size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-indigo-400 uppercase tracking-wider mb-1">ملاحظة خاصة لك من الإدارة</p>
            <p className="font-medium break-words whitespace-pre-wrap">{profile.admin_note}</p>
          </div>
        </div>
      )}

      {currentNote && (
        <div className="space-y-4">
          <div className="flex items-center gap-2 px-2">
            <Bell size={20} className="text-indigo-600" />
            <h2 className="text-lg md:text-xl font-bold text-slate-900">ملاحظات جماعية من الإدارة</h2>
          </div>
          <div className="grid grid-cols-1 gap-4">
            <div className="bg-white border border-slate-100 p-5 md:p-6 rounded-3xl flex items-start gap-3 md:gap-4 shadow-sm relative overflow-hidden">
              <div className="absolute top-0 right-0 w-1 h-full bg-indigo-600"></div>
              <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl shrink-0">
                <MessageSquare size={22} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap justify-between items-start gap-2 mb-2">
                  <p className="text-xs font-bold text-indigo-600">ملاحظة جماعية من: {currentNote.admin_name}</p>
                  {currentNote.timestamp && (
                    <span className="text-[10px] text-slate-400">
                      {new Date(currentNote.timestamp?.toDate()).toLocaleString('ar-EG')}
                    </span>
                  )}
                </div>
                <p className="text-slate-700 font-medium leading-relaxed whitespace-pre-wrap break-words text-sm md:text-base">{currentNote.content}</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {profile?.status !== 'active' ? (
        <div className="space-y-6">
          {profile?.status === 'pending' && !profile?.email_verified && !user?.emailVerified && (
            <div className="bg-amber-50 border-2 border-amber-300 p-6 md:p-8 rounded-3xl text-right space-y-4 shadow-md animate-pulse">
              <div className="flex items-center gap-3 text-amber-800">
                <AlertCircle size={28} className="shrink-0" />
                <h3 className="text-base md:text-lg font-extrabold">تنبيه هام: تأكيد الحساب مطلوب</h3>
              </div>
              <p className="text-amber-900 font-medium leading-relaxed text-sm md:text-base whitespace-pre-line break-words">
                السيد الزميل المراقب، يرجى التكرم بالدخول إلى بريدكم الإلكتروني لتأكيد الحساب، وذلك حتى يتسنى للمشرف العام مراجعة وطلب تفعيل حسابكم بنجاح.
                {"\n"}
                تنويه: قد تظهر رسالة التأكيد أحياناً في مجلد (الرسائل غير المرغوب فيها / Spam أو Junk). في حال عدم العثور عليها في الوارد الرئيسي، يرجى تفقّد القائمة الجانبية لبريدكم واختيار 'المزيد' (More) ثم الدخول لمجلد الرسائل غير المرغوب فيها، وافتح رسالة التأكيد واضغط على الرابط المرفق.
              </p>
            </div>
          )}

          <div className="bg-white p-8 md:p-12 rounded-3xl shadow-sm border border-slate-100 text-center space-y-4">
            <div className={`w-20 h-20 rounded-full flex items-center justify-center mx-auto mb-4 ${profile?.status === 'frozen' ? 'bg-rose-50 text-rose-500' : 'bg-amber-50 text-amber-500'}`}>
              {profile?.status === 'frozen' ? <XCircle size={40} /> : <Clock size={40} />}
            </div>
            <h2 className="text-xl md:text-2xl font-bold text-slate-900">
              {profile?.status === 'frozen' ? 'تم تجميد حسابك مؤقتاً' : 'حسابك قيد المراجعة'}
            </h2>
            <p className="text-slate-500 max-w-md mx-auto text-sm md:text-base">
              {profile?.status === 'frozen'
                ? 'لقد تم تجميد حسابك من قبل الإدارة. يرجى مراجعة الملاحظة أعلاه والتواصل مع الإدارة إذا لزم الأمر.'
                : 'يرجى الانتظار حتى يقوم المسؤول بتفعيل حسابك. يمكنك في هذه الأثناء استكمال بياناتك ورفع الصور المطلوبة من صفحة الملف الشخصي.'}
            </p>
            <div className="pt-4">
              <button
                onClick={() => window.location.href = '/profile'}
                className="bg-indigo-600 text-white px-6 md:px-8 py-3 rounded-2xl font-bold hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-200 text-sm md:text-base"
              >
                انتقل للملف الشخصي لاستكمال البيانات
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {regMessage && (
            <div className="bg-amber-50 border border-amber-200 p-5 md:p-6 rounded-3xl flex items-start md:items-center gap-3 md:gap-4 text-amber-800">
              <AlertCircle size={24} className="shrink-0 mt-0.5 md:mt-0" />
              <div className="min-w-0">
                <p className="font-bold break-words">{regMessage}</p>
                <p className="text-sm opacity-90">يرجى مراجعة الإدارة لأي استفسارات إضافية.</p>
              </div>
            </div>
          )}

          {isTargetedByTrimming && (
            <div className="bg-rose-50 border border-rose-200 p-5 md:p-6 rounded-3xl flex flex-col md:flex-row items-start md:items-center justify-between gap-4 text-rose-800 animate-pulse">
              <div className="flex items-start md:items-center gap-3 md:gap-4 min-w-0">
                <AlertCircle size={28} className="shrink-0 text-rose-600" />
                <div className="min-w-0">
                  <h3 className="font-bold text-base md:text-lg text-rose-900">تنبيه إداري عاجل: تم تخفيض النصاب الافتراضي للساعات</h3>
                  <p className="text-sm mt-1 text-rose-700 break-words">
                    يرجى الدخول وإلغاء مادة (ساعتين) تختارها بنفسك خلال المهلة المحددة، وإلا سيقوم النظام بإلغاء مادة تلقائياً لتصحيح نصابك.
                  </p>
                  <p className="text-xs mt-1 font-bold text-slate-700">
                    المهلة المتبقية للتعديل اليدوي: <span className="text-rose-600 text-sm font-extrabold">{trimTimeLeft}</span>
                  </p>
                </div>
              </div>
              <button
                onClick={() => window.location.href = '/book'}
                className="w-full md:w-auto bg-rose-600 text-white font-bold text-sm px-6 py-2.5 rounded-xl hover:bg-rose-700 transition-colors shrink-0"
              >
                تعديل الحجوزات الآن
              </button>
            </div>
          )}

          {/* Next or Active Observation Smart Pulse Banner */}
          {nextOrActiveObs && (
            <div className={`relative border rounded-3xl p-5 md:p-6 overflow-hidden shadow-xs transition-all ${
              nextOrActiveObs.type === 'active'
                ? 'bg-rose-50 border-rose-200 text-rose-950'
                : 'bg-indigo-50/50 border-indigo-100 text-slate-900'
            }`}>
              <div className={`absolute top-0 right-0 w-2 h-full ${nextOrActiveObs.type === 'active' ? 'bg-rose-600' : 'bg-indigo-600'}`}></div>

              <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 md:gap-6">
                <div className="flex items-start gap-3 md:gap-4 min-w-0 flex-1">
                  <div className={`p-3 rounded-2xl shrink-0 flex items-center justify-center ${
                    nextOrActiveObs.type === 'active'
                      ? 'bg-rose-100 text-rose-600'
                      : 'bg-indigo-100 text-indigo-600'
                  }`}>
                    {nextOrActiveObs.type === 'active' ? (
                      <div className="relative flex h-5 w-5">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-5 w-5 bg-rose-600 items-center justify-center text-[10px] text-white font-extrabold">●</span>
                      </div>
                    ) : (
                      <div className="relative flex h-5 w-5">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-5 w-5 bg-indigo-600 items-center justify-center text-[10px] text-white font-extrabold">●</span>
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5 min-w-0 flex-1">
                    <h4 className="text-xs font-black text-slate-500 flex flex-wrap items-center gap-2">
                      {nextOrActiveObs.type === 'active' ? (
                        <span className="text-rose-600 font-extrabold bg-rose-100 px-2 py-0.5 rounded-md animate-pulse">مراقبتك جارية الآن</span>
                      ) : (
                        <span className="text-indigo-600 font-extrabold bg-indigo-100/60 px-2 py-0.5 rounded-md">المادة التالية لمراقباتك</span>
                      )}
                      <span className="font-mono text-[11px] text-slate-400">تحديث تلقائي</span>
                    </h4>

                    <p className="text-base md:text-lg font-bold text-slate-900 leading-snug break-words">
                      {nextOrActiveObs.booking.course_name}
                    </p>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-600 pt-1">
                      <span className="flex items-center gap-1">
                        <strong>التاريخ:</strong> {nextOrActiveObs.booking.exam_date}
                      </span>
                      <span className="flex items-center gap-1">
                        <strong>الوقت:</strong> {nextOrActiveObs.startTimeStr} - {nextOrActiveObs.endTimeStr} ({nextOrActiveObs.booking.booked_hours} ساعة)
                      </span>
                    </div>

                    {nextOrActiveObs.roomDisplay.isUnlocked ? (
                      nextOrActiveObs.roomDisplay.assignmentRole === 'supervisor' && nextOrActiveObs.roomDisplay.supervisedRooms.length > 0 ? (
                        <div className="bg-emerald-50 border border-emerald-200 text-emerald-950 px-3 py-2 rounded-xl text-xs space-y-1 mt-1.5">
                          <div className="inline-flex items-center gap-1.5 font-extrabold text-emerald-800">
                            <MapPin size={13} className="shrink-0" />
                            <span>القاعة الرئيسية للتواجد الدائم فيها: {nextOrActiveObs.roomDisplay.roomName}</span>
                          </div>
                          <p className="text-[11px] font-semibold text-emerald-900 break-words">
                            القاعات التي تشرف عليها: {nextOrActiveObs.roomDisplay.supervisedRooms.join('، ')}
                          </p>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1.5 bg-indigo-600 text-white px-3 py-1 rounded-xl text-xs font-bold mt-1">
                          <MapPin size={13} />
                          <span>موقع المراقبة: {nextOrActiveObs.roomDisplay.roomName}</span>
                        </div>
                      )
                    ) : (
                      <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 text-amber-900 px-3 py-2 rounded-xl text-xs font-semibold leading-relaxed mt-1.5">
                        <Lock size={14} className="shrink-0 mt-0.5 text-amber-600" />
                        <span className="break-words">{waitMessage}</span>
                      </div>
                    )}
                  </div>
                </div>

                {nextOrActiveObs.type === 'upcoming' && (
                  <div className="flex items-center gap-2 bg-indigo-100/60 text-indigo-700 font-bold text-xs md:text-sm px-4 py-2 rounded-2xl border border-indigo-100 shrink-0 w-full md:w-auto justify-center">
                    <Clock size={15} className="shrink-0" />
                    <span>{getRelativeTimeStr(nextOrActiveObs.startDate)}</span>
                  </div>
                )}
                {nextOrActiveObs.type === 'active' && (
                  <div className="flex items-center gap-2 bg-rose-100 text-rose-700 font-bold text-xs md:text-sm px-4 py-2 rounded-2xl border border-rose-200 shrink-0 w-full md:w-auto justify-center">
                    <span className="w-2 h-2 rounded-full bg-rose-600 animate-ping shrink-0"></span>
                    <span>مستمرة الآن وتنتهي خلال {getRelativeTimeStr(nextOrActiveObs.endDate).replace('تبدأ خلال', '')}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Stats Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 md:gap-6">
            <div className="bg-white p-5 md:p-6 rounded-3xl shadow-sm border border-slate-100">
              <div className="flex items-center gap-3 md:gap-4 mb-3 md:mb-4">
                <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl shrink-0">
                  <Clock size={22} />
                </div>
                <h3 className="font-bold text-slate-700 text-sm md:text-base">الساعات المطلوبة</h3>
              </div>
              <p className="text-3xl md:text-4xl font-bold text-slate-900">{requiredHours}</p>
              <p className="text-xs md:text-sm text-slate-500 mt-1">ساعة إجمالية</p>
            </div>

            <div className="bg-white p-5 md:p-6 rounded-3xl shadow-sm border border-slate-100">
              <div className="flex items-center gap-3 md:gap-4 mb-3 md:mb-4">
                <div className="p-3 bg-emerald-50 text-emerald-600 rounded-2xl shrink-0">
                  <CheckCircle size={22} />
                </div>
                <h3 className="font-bold text-slate-700 text-sm md:text-base">الساعات المنجزة</h3>
              </div>
              <p className="text-3xl md:text-4xl font-bold text-slate-900">{totalBookedHours}</p>
              <p className="text-xs md:text-sm text-slate-500 mt-1">ساعة محجوزة</p>
            </div>

            <div className="bg-white p-5 md:p-6 rounded-3xl shadow-sm border border-slate-100">
              <div className="flex items-center gap-3 md:gap-4 mb-3 md:mb-4">
                <div className="p-3 bg-amber-50 text-amber-600 rounded-2xl shrink-0">
                  <AlertCircle size={22} />
                </div>
                <h3 className="font-bold text-slate-700 text-sm md:text-base">الساعات المتبقية</h3>
              </div>
              <p className="text-3xl md:text-4xl font-bold text-slate-900">{remainingHours}</p>
              <p className="text-xs md:text-sm text-slate-500 mt-1">ساعة متبقية</p>
            </div>
          </div>

          {/* Progress Bar */}
          <div className="bg-white p-6 md:p-8 rounded-3xl shadow-sm border border-slate-100">
            <div className="flex justify-between items-center mb-4">
              <h3 className="font-bold text-slate-900">نسبة الإنجاز</h3>
              <span className="text-indigo-600 font-bold">{Math.round(progress)}%</span>
            </div>
            <div className="w-full h-4 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-indigo-600 transition-all duration-1000"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>

          {/* Recent Bookings */}
          <div className="bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden">
            <div className="p-5 md:p-6 border-b border-slate-100 flex justify-between items-center">
              <h3 className="font-bold text-slate-900">حجوزاتك الحالية</h3>
              <CalendarIcon className="text-slate-400" size={20} />
            </div>

            {/* Mobile Smart Cards View */}
            <div className="md:hidden divide-y divide-slate-100">
              {activeBookings.length > 0 ? (
                activeBookings.map((booking) => {
                  const slot = slots.find(s => s.id === booking.slot_id);
                  const roomDisplay = getRoomDisplay(booking.slot_id);
                  const startTime = slot?.start_time || 'غير محدد';
                  const endTime = slot?.end_time ? ` - ${slot.end_time}` : '';

                  return (
                    <div key={booking.id} className="p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <h4 className="font-bold text-slate-900 text-sm leading-snug break-words">
                            {booking.course_name}
                          </h4>
                          {booking.is_swapped && (
                            <span className="inline-block text-[10px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-full mt-1">
                              مبادلة {booking.swapped_with ? `(بديل عن: ${booking.swapped_with})` : ''}
                            </span>
                          )}
                        </div>
                        <div className="shrink-0">
                          {booking.attendance_status === 'present' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-50 text-emerald-600 rounded-full text-[11px] font-bold ring-1 ring-emerald-200">
                              <CheckCircle2 size={12} />
                              <span>حاضر</span>
                            </span>
                          ) : booking.attendance_status === 'absent' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-rose-50 text-rose-600 rounded-full text-[11px] font-bold ring-1 ring-rose-200">
                              <XCircle size={12} />
                              <span>غائب</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 text-slate-500 rounded-full text-[11px] font-bold ring-1 ring-slate-200">
                              <Clock size={12} />
                              <span>انتظار</span>
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600">
                        <span className="font-medium">{booking.exam_date}</span>
                        <span className="font-semibold text-slate-800">{booking.booked_hours} ساعة</span>
                        <span className="text-slate-500">الوقت: {startTime}{endTime}</span>
                      </div>

                      {roomDisplay.isUnlocked ? (
                        roomDisplay.assignmentRole === 'supervisor' && roomDisplay.supervisedRooms.length > 0 ? (
                          <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-3 py-2 rounded-xl text-xs space-y-1">
                            <div className="flex items-center gap-1.5 font-bold text-emerald-800">
                              <MapPin size={14} className="shrink-0" />
                              <span className="break-words">القاعة الرئيسية للتواجد الدائم فيها: {roomDisplay.roomName}</span>
                            </div>
                            <p className="text-[11px] font-medium text-emerald-900 break-words">
                              القاعات التي تشرف عليها: {roomDisplay.supervisedRooms.join('، ')}
                            </p>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 text-indigo-700 rounded-xl text-xs font-bold border border-indigo-100 max-w-full">
                            <MapPin size={14} className="text-indigo-500 shrink-0" />
                            <span className="break-words">{roomDisplay.roomName}</span>
                          </div>
                        )
                      ) : (
                        <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 text-amber-900 px-3 py-2 rounded-xl text-xs font-semibold leading-relaxed">
                          <Lock size={14} className="text-amber-600 shrink-0 mt-0.5" />
                          <span className="break-words">{waitMessage}</span>
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="px-6 py-12 text-center text-slate-500 text-sm">
                  لا توجد حجوزات حالية. ابدأ بحجز فترات المراقبة الآن.
                </div>
              )}
            </div>

            {/* Desktop Table View */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-right">
                <thead>
                  <tr className="bg-slate-50 text-slate-500 text-sm">
                    <th className="px-6 py-4 font-medium">المادة</th>
                    <th className="px-6 py-4 font-medium">التاريخ</th>
                    <th className="px-6 py-4 font-medium">الساعات ووقت البدء</th>
                    <th className="px-6 py-4 font-medium">موقع المراقبة</th>
                    <th className="px-6 py-4 font-medium">الحالة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeBookings.length > 0 ? (
                    activeBookings.map((booking) => {
                      const slot = slots.find(s => s.id === booking.slot_id);
                      const roomDisplay = getRoomDisplay(booking.slot_id);
                      const startTime = slot?.start_time || 'غير محدد';

                      return (
                        <tr key={booking.id} className="hover:bg-slate-50 transition-colors">
                          <td className="px-6 py-4 font-medium text-slate-900 min-w-[150px] break-words">
                            <div className="flex flex-col items-start gap-1">
                              <span>{booking.course_name}</span>
                              {booking.is_swapped && (
                                <span className="text-[10px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-full">
                                  مبادلة {booking.swapped_with ? `(بديل عن: ${booking.swapped_with})` : ''}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-6 py-4 text-slate-600 whitespace-nowrap">{booking.exam_date}</td>
                          <td className="px-6 py-4 text-slate-600 whitespace-nowrap">
                            <div className="flex flex-col gap-0.5">
                              <span className="font-semibold text-slate-800">{booking.booked_hours} ساعة</span>
                              <span className="text-xs text-slate-400">البدء: {startTime}</span>
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            {roomDisplay.isUnlocked ? (
                              roomDisplay.assignmentRole === 'supervisor' && roomDisplay.supervisedRooms.length > 0 ? (
                                <div className="space-y-1 max-w-[280px]">
                                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-emerald-50 text-emerald-800 rounded-lg text-xs font-bold border border-emerald-200">
                                    <MapPin size={13} className="text-emerald-600 shrink-0" />
                                    <span>رئيسية: {roomDisplay.roomName}</span>
                                  </span>
                                  <p className="text-[11px] text-emerald-900 font-medium break-words">
                                    القاعات: {roomDisplay.supervisedRooms.join('، ')}
                                  </p>
                                </div>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-indigo-50/70 text-indigo-700 rounded-full text-xs font-bold border border-indigo-100">
                                  <MapPin size={13} className="text-indigo-500 shrink-0" />
                                  <span>{roomDisplay.roomName}</span>
                                </span>
                              )
                            ) : (
                              <span
                                title={waitMessage}
                                className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-50 text-amber-800 rounded-full text-xs font-bold border border-amber-200"
                              >
                                <Lock size={13} className="text-amber-600 shrink-0" />
                                <span>{shortWaitBadge}</span>
                              </span>
                            )}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            {booking.attendance_status === 'present' ? (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-50 text-emerald-600 rounded-full text-xs font-bold ring-1 ring-emerald-200">
                                <CheckCircle2 size={14} />
                                <span>حاضر (ملتزم)</span>
                              </span>
                            ) : booking.attendance_status === 'absent' ? (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-rose-50 text-rose-600 rounded-full text-xs font-bold ring-1 ring-rose-200">
                                <XCircle size={14} />
                                <span>غائب</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-slate-100 text-slate-500 rounded-full text-xs font-bold ring-1 ring-slate-200">
                                <Clock size={14} />
                                <span>انتظار</span>
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={5} className="px-6 py-12 text-center text-slate-500">
                        لا توجد حجوزات حالية. ابدأ بحجز فترات المراقبة الآن.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Self-Service Invigilation Slot Swap Hub */}
          <ObserverSwapHub
            bookings={bookings}
            slots={slots}
            globalSettings={globalSettings}
            serverNowMs={serverNowMs}
          />
        </>
      )}
    </div>
  );
}
