import React, { useEffect, useState } from 'react';
import { doc, onSnapshot, updateDoc, setDoc, deleteDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { AppSettings } from '../types';
import { handleFirestoreError, OperationType } from '../utils/errorHandlers';
import { Settings, Save, AlertCircle, CheckCircle, Loader2, Image as ImageIcon, Camera, Shield, ShieldCheck, Eye, EyeOff, Clock, RefreshCw, UserMinus, UserPlus, Lock, Unlock, Users, Award, Scale, Building2, ClipboardList, ChevronDown, Crown, ArrowLeftRight, ShieldAlert } from 'lucide-react';
import { uploadToCloudinary } from '../utils/cloudinary';
import { collection, getDocs } from 'firebase/firestore';
import { compileAndPublishSchedule } from '../utils/publicSchedule';
import AdminAuditLogsSection from '../components/AdminAuditLogsSection';
import { logAuditEvent } from '../utils/auditLogger';
import {
  DEFAULT_EXAM_TZ_OFFSET_MINUTES,
  DEFAULT_OBSERVER_ROOM_MODE,
  DEFAULT_OBSERVER_ROOM_UNLOCK_HOURS,
  getObserverRoomWaitMessage,
  syncAllSlotsSecurityData,
} from '../utils/observerRoomSecurity';
import {
  DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR,
  FACULTY_RANKS,
  TECHNICAL_RANKS,
  getDefaultRankHours,
  isSuperAdminUser,
} from '../utils/observerRanks';

type SettingsTab = 'super_admin' | 'officer' | 'admin' | 'vice_dean';

function AccordionSection({
  title,
  subtitle,
  icon,
  badge,
  iconBgClass = 'bg-slate-100 text-slate-700',
  isOpen,
  onToggle,
  children,
}: {
  title: string;
  subtitle?: string;
  icon: React.ReactNode;
  badge?: string;
  iconBgClass?: string;
  isOpen: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        className="w-full flex items-center justify-between gap-3 p-5 sm:p-6 text-right hover:bg-slate-50/70 transition-colors"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div className={`p-3 rounded-xl shadow-sm shrink-0 ${iconBgClass}`}>{icon}</div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg sm:text-xl font-bold text-slate-900">{title}</h2>
              {badge && (
                <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 shrink-0">
                  {badge}
                </span>
              )}
            </div>
            {subtitle && <p className="text-xs sm:text-sm text-slate-500 mt-0.5">{subtitle}</p>}
          </div>
        </div>
        <ChevronDown
          size={20}
          className={`text-slate-400 shrink-0 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>
      {isOpen && <div className="px-5 sm:px-8 pb-6 sm:pb-8 pt-2 border-t border-slate-100 space-y-5">{children}</div>}
    </div>
  );
}

export default function AdminSettings() {
  const { profile, isSuperAdmin, isDean, isAdmin, isViceDean } = useAuth();
  const isTopLevel = isSuperAdmin || isDean;
  const canManageViceDeanSettings = isTopLevel || isViceDean;
  const canManageRolesAndPasswords = isTopLevel || isViceDean;
  const [activeTab, setActiveTab] = useState<SettingsTab | null>(null);
  const [openAccordions, setOpenAccordions] = useState<Record<string, boolean>>({});
  const toggleAccordion = (key: string) =>
    setOpenAccordions((prev) => ({ ...prev, [key]: !prev[key] }));
  const [allUsers, setAllUsers] = useState<any[]>([]);
  const [loadingAdmins, setLoadingAdmins] = useState(false);
  const [settings, setSettings] = useState<AppSettings>({
    registration_open: true,
    registration_start: '',
    registration_end: '',
    exam_start: '',
    exam_end: '',
    default_required_hours: 16,
    app_logo_url: '',
    reset_password: '',
    security_code: '',
    profiles_locked: false,
    trim_hours_duration: 6,
    trim_hours_deadline: null,
    trim_hours_target: null,
    trim_hours_started_at: null,
    trim_hours_processed: false,
    show_public_schedule: false,
    show_public_results: false,
    global_settings_version: 0,
    developer_fb_link: '',
    distribution_unlock_hours: 6,
    observer_room_unlock_hours: DEFAULT_OBSERVER_ROOM_UNLOCK_HOURS,
    observer_room_visibility_mode: DEFAULT_OBSERVER_ROOM_MODE,
    exam_timezone_offset_minutes: DEFAULT_EXAM_TZ_OFFSET_MINUTES,
    rank_required_hours: getDefaultRankHours(16),
    faculty_rooms_per_supervisor: DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR,
    faculty_weekly_balance_enabled: false,
    technical_weekly_balance_enabled: false,
    swap_max_per_observer: 2,
    swap_min_hours_before_exam: 12,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncingSecurity, setSyncingSecurity] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error', text: string } | null>(null);
  const [timeLeft, setTimeLeft] = useState<string>('');

  useEffect(() => {
    if (!profile?.uid) return;

    const unsubscribe = onSnapshot(doc(db, 'settings', 'global'), (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data() as AppSettings;
        const baseDefault = data.default_required_hours ?? 16;
        const mergedRankHours: Record<string, number> = {
          ...getDefaultRankHours(baseDefault),
          ...(data.rank_required_hours || {}),
        };
        setSettings({
          registration_open: data.registration_open ?? true,
          registration_start: data.registration_start ?? '',
          registration_end: data.registration_end ?? '',
          exam_start: data.exam_start ?? '',
          exam_end: data.exam_end ?? '',
          default_required_hours: baseDefault,
          app_logo_url: data.app_logo_url ?? '',
          reset_password: data.reset_password ?? '',
          security_code: data.security_code ?? '',
          profiles_locked: data.profiles_locked ?? false,
          trim_hours_duration: data.trim_hours_duration ?? 6,
          trim_hours_deadline: data.trim_hours_deadline ?? null,
          trim_hours_target: data.trim_hours_target ?? null,
          trim_hours_started_at: data.trim_hours_started_at ?? null,
          trim_hours_processed: data.trim_hours_processed ?? false,
          show_public_schedule: data.show_public_schedule ?? false,
          show_public_results: data.show_public_results ?? false,
          global_settings_version: data.global_settings_version ?? 0,
          developer_fb_link: data.developer_fb_link ?? '',
          distribution_unlock_hours: data.distribution_unlock_hours ?? 6,
          observer_room_unlock_hours: data.observer_room_unlock_hours ?? DEFAULT_OBSERVER_ROOM_UNLOCK_HOURS,
          observer_room_visibility_mode: data.observer_room_visibility_mode ?? DEFAULT_OBSERVER_ROOM_MODE,
          exam_timezone_offset_minutes: data.exam_timezone_offset_minutes ?? DEFAULT_EXAM_TZ_OFFSET_MINUTES,
          rank_required_hours: mergedRankHours,
          faculty_rooms_per_supervisor: data.faculty_rooms_per_supervisor ?? DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR,
          faculty_weekly_balance_enabled: data.faculty_weekly_balance_enabled ?? false,
          technical_weekly_balance_enabled: data.technical_weekly_balance_enabled ?? false,
          swap_max_per_observer: data.swap_max_per_observer ?? 2,
          swap_min_hours_before_exam: data.swap_min_hours_before_exam ?? 12,
        });
      }
      setLoading(false);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'settings/global');
    });
    return () => unsubscribe();
  }, [profile?.uid]);

  useEffect(() => {
    if (!settings.trim_hours_deadline) {
      setTimeLeft('');
      return;
    }
    const interval = setInterval(() => {
      const diff = new Date(settings.trim_hours_deadline!).getTime() - Date.now();
      if (diff <= 0) {
        setTimeLeft('انتهت المهلة - سيتم تقليص الساعات تلقائياً عند أول تحديث أو زيارة');
        clearInterval(interval);
      } else {
        const hours = Math.floor(diff / (1000 * 60 * 60));
        const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
        const seconds = Math.floor((diff % (1000 * 60)) / 1000);
        setTimeLeft(`متبقي ${hours} ساعة و ${minutes} دقيقة و ${seconds} ثانية`);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [settings.trim_hours_deadline]);

  const handleStartTrimmingGracePeriod = async () => {
    if (saving) return;
    
    const confirmed = window.confirm(
      `هل أنت متأكد من بدء مهلة تقليص الساعات؟\n` +
      `سيتم منح المراقبين الذين تتجاوز ساعاتهم الحالية ${settings.default_required_hours} ساعة مهلة مدتها ${settings.trim_hours_duration || 6} ساعات للتعديل اليدوي، وبعدها سيقوم النظام بالتقليص تلقائياً.`
    );
    if (!confirmed) return;

    setSaving(true);
    setMessage(null);
    try {
      const duration = settings.trim_hours_duration || 6;
      const deadline = new Date(Date.now() + duration * 60 * 60 * 1000).toISOString();
      
      const updatedSettings = {
        ...settings,
        trim_hours_deadline: deadline,
        trim_hours_target: settings.default_required_hours,
        trim_hours_started_at: new Date().toISOString(),
        trim_hours_processed: false
      };

      await setDoc(doc(db, 'settings', 'global'), {
        trim_hours_deadline: deadline,
        trim_hours_target: settings.default_required_hours,
        trim_hours_started_at: updatedSettings.trim_hours_started_at,
        trim_hours_processed: false,
      }, { merge: true });
      setSettings(updatedSettings);
      setMessage({ type: 'success', text: 'تم بدء مهلة التقليص وإرسال التنبيهات للمراقبين بنجاح!' });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'settings/global');
    } finally {
      setSaving(false);
    }
  };

  const handleCancelTrimmingGracePeriod = async () => {
    if (saving) return;
    const confirmed = window.confirm('هل أنت متأكد من إلغاء مهلة التقليص النشطة؟');
    if (!confirmed) return;

    setSaving(true);
    setMessage(null);
    try {
      const updatedSettings = {
        ...settings,
        trim_hours_deadline: null,
        trim_hours_target: null,
        trim_hours_started_at: null,
        trim_hours_processed: false
      };

      await setDoc(doc(db, 'settings', 'global'), {
        trim_hours_deadline: null,
        trim_hours_target: null,
        trim_hours_started_at: null,
        trim_hours_processed: false,
      }, { merge: true });
      setSettings(updatedSettings);
      setMessage({ type: 'success', text: 'تم إلغاء مهلة التقليص بنجاح.' });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'settings/global');
    } finally {
      setSaving(false);
    }
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadingLogo(true);
    setMessage(null);
    try {
      const url = await uploadToCloudinary(file);
      setSettings(prev => ({ ...prev, app_logo_url: url }));
      // Automatically save the new logo URL to Firestore
      await updateDoc(doc(db, 'settings', 'global'), { app_logo_url: url });
      setMessage({ type: 'success', text: 'تم تحديث شعار التطبيق بنجاح' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'فشل رفع الشعار' });
    } finally {
      setUploadingLogo(false);
    }
  };

  useEffect(() => {
    if (canManageRolesAndPasswords) {
      const fetchUsers = async () => {
        setLoadingAdmins(true);
        try {
          const snapshot = await getDocs(collection(db, 'users'));
          setAllUsers(snapshot.docs.map(doc => ({ uid: doc.id, ...doc.data() })));
        } catch (err) {
          handleFirestoreError(err, OperationType.GET, 'users');
        } finally {
          setLoadingAdmins(false);
        }
      };
      fetchUsers();
    }
  }, [canManageRolesAndPasswords]);

  const handlePromoteToAdmin = async (userId: string) => {
    if (!canManageRolesAndPasswords) return;
    const currentAdmins = allUsers.filter(u => u.role === 'admin' && !isSuperAdminUser(u)).length;
    if (currentAdmins >= 5) {
      setMessage({ type: 'error', text: 'لا يمكن تجاوز الحد الأقصى وهو 5 مشرفي مراقبين' });
      return;
    }

    setSaving(true);
    try {
      await updateDoc(doc(db, 'users', userId), { role: 'admin' });
      setAllUsers(prev => prev.map(u => u.uid === userId ? { ...u, role: 'admin' } : u));
      setMessage({ type: 'success', text: 'تمت الترقية إلى مشرف المراقبين بنجاح' });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${userId}`);
    } finally {
      setSaving(false);
    }
  };

  const handlePromoteToOfficer = async (userId: string) => {
    if (!canManageRolesAndPasswords) return;
    setSaving(true);
    try {
      await updateDoc(doc(db, 'users', userId), { role: 'exam_officer' });
      setAllUsers(prev => prev.map(u => u.uid === userId ? { ...u, role: 'exam_officer' } : u));
      setMessage({ type: 'success', text: 'تمت ترقية العضو إلى موظف امتحانات بنجاح' });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${userId}`);
    } finally {
      setSaving(false);
    }
  };

  const handlePromoteToViceDean = async (userId: string) => {
    if (!isTopLevel) return;
    setSaving(true);
    setMessage(null);
    try {
      await updateDoc(doc(db, 'users', userId), { role: 'vice_dean' });
      setAllUsers(prev => prev.map(u => u.uid === userId ? { ...u, role: 'vice_dean' } : u));
      setMessage({ type: 'success', text: 'تم تعيين نائب العميد للشؤون الإدارية بنجاح' });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${userId}`);
    } finally {
      setSaving(false);
    }
  };

  const handlePromoteToDean = async (userId: string) => {
    if (!isSuperAdmin) return;
    setSaving(true);
    setMessage(null);
    try {
      await updateDoc(doc(db, 'users', userId), { role: 'dean' });
      setAllUsers(prev => prev.map(u => u.uid === userId ? { ...u, role: 'dean' } : u));
      setMessage({ type: 'success', text: 'تم تعيين العميد بنجاح' });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${userId}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDemoteToStudent = async (userId: string) => {
    const target = allUsers.find(u => u.uid === userId);
    if (!target || isSuperAdminUser(target)) return;
    if (target.role === 'dean' && !isSuperAdmin) return;
    if (target.role === 'vice_dean' && !isTopLevel) return;
    if (!canManageRolesAndPasswords) return;

    setSaving(true);
    setMessage(null);
    try {
      await updateDoc(doc(db, 'users', userId), { role: 'student' });
      setAllUsers(prev => prev.map(u => u.uid === userId ? { ...u, role: 'student' } : u));
      setMessage({ type: 'success', text: 'تم سحب الصلاحية وتحويل المستخدم إلى مراقب' });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${userId}`);
    } finally {
      setSaving(false);
    }
  };

  const handleRankHoursChange = (rank: string, rawVal: string) => {
    const parsed = parseFloat(rawVal);
    setSettings(prev => ({
      ...prev,
      rank_required_hours: {
        ...(prev.rank_required_hours || {}),
        [rank]: isNaN(parsed) ? 0 : Math.max(0, parsed),
      },
    }));
  };

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const minSwapHours = settings.swap_min_hours_before_exam ?? 12;
      const roomUnlockHours = settings.observer_room_unlock_hours ?? DEFAULT_OBSERVER_ROOM_UNLOCK_HOURS;
      if (minSwapHours < roomUnlockHours) {
        setMessage({
          type: 'error',
          text: `قيد تكامل أمني صارم: لا يمكن أن تكون أقل مهلة للمبادلة (${minSwapHours} ساعة) أقل من وقت كشف القاعات للمراقبين (${roomUnlockHours} ساعة). يجب أن تنتهي المبادلات قبل كشف القاعات.`,
        });
        setSaving(false);
        return;
      }

      const adminPayload: Record<string, any> = {
        registration_open: settings.registration_open,
        registration_start: settings.registration_start,
        registration_end: settings.registration_end,
        exam_start: settings.exam_start,
        exam_end: settings.exam_end,
        default_required_hours: settings.default_required_hours,
        app_logo_url: settings.app_logo_url,
        profiles_locked: settings.profiles_locked,
        trim_hours_duration: settings.trim_hours_duration,
        observer_room_unlock_hours: settings.observer_room_unlock_hours ?? DEFAULT_OBSERVER_ROOM_UNLOCK_HOURS,
        observer_room_visibility_mode: settings.observer_room_visibility_mode ?? DEFAULT_OBSERVER_ROOM_MODE,
        exam_timezone_offset_minutes: settings.exam_timezone_offset_minutes ?? DEFAULT_EXAM_TZ_OFFSET_MINUTES,
        swap_max_per_observer: settings.swap_max_per_observer ?? 2,
        swap_min_hours_before_exam: settings.swap_min_hours_before_exam ?? 12,
      };
      if (!isTopLevel) {
        // Preserve officer settings inside regular admin tab for non-top-level roles
        adminPayload.show_public_schedule = settings.show_public_schedule;
        adminPayload.show_public_results = settings.show_public_results;
        adminPayload.distribution_unlock_hours = settings.distribution_unlock_hours ?? 6;
      }

      await setDoc(doc(db, 'settings', 'global'), adminPayload, { merge: true });

      await logAuditEvent(
        {
          uid: profile?.uid || '',
          name: profile?.name || 'مشرف المراقبين',
          role: profile?.role || 'admin',
          email: profile?.email || '',
        },
        'swap_settings_change',
        `تحديث إعدادات مبادلة الفترات: الحد الأقصى (${settings.swap_max_per_observer ?? 2})، أقل مهلة (${settings.swap_min_hours_before_exam ?? 12} ساعة)`
      );

      if (!isTopLevel && (settings.show_public_schedule || settings.show_public_results)) {
        await compileAndPublishSchedule();
        setMessage({ type: 'success', text: 'تم حفظ الإعدادات ونشر وتحديث البيانات للعموم بنجاح!' });
      } else {
        setMessage({ type: 'success', text: 'تم حفظ الإعدادات العامة وإعدادات المبادلة بنجاح.' });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'settings/global');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveOfficerSettings = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await setDoc(doc(db, 'settings', 'global'), {
        show_public_schedule: Boolean(settings.show_public_schedule),
        show_public_results: Boolean(settings.show_public_results),
        distribution_unlock_hours: Math.max(0, Number(settings.distribution_unlock_hours ?? 6)),
      }, { merge: true });

      await compileAndPublishSchedule();
      setMessage({ type: 'success', text: 'تم حفظ إعدادات موظف الامتحانات وتحديث البوابة العامة بنجاح!' });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'settings/global');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveViceDeanSettings = async () => {
    if (!canManageViceDeanSettings) return;
    setSaving(true);
    setMessage(null);
    try {
      const normalizedN = Math.max(1, Math.min(50, Math.floor(Number(settings.faculty_rooms_per_supervisor) || DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR)));
      const cleanedRankHours: Record<string, number> = {};
      [...TECHNICAL_RANKS, ...FACULTY_RANKS].forEach((rank) => {
        const val = Number(settings.rank_required_hours?.[rank]);
        cleanedRankHours[rank] = !isNaN(val) && val > 0 ? val : (settings.default_required_hours || 16);
      });

      const updatedPayload = {
        rank_required_hours: cleanedRankHours,
        faculty_rooms_per_supervisor: normalizedN,
        faculty_weekly_balance_enabled: Boolean(settings.faculty_weekly_balance_enabled),
        technical_weekly_balance_enabled: Boolean(settings.technical_weekly_balance_enabled),
      };

      await setDoc(doc(db, 'settings', 'global'), updatedPayload, { merge: true });
      const nextSettings: AppSettings = { ...settings, ...updatedPayload };
      setSettings(nextSettings);

      const { slotsCount, assignmentsCount } = await syncAllSlotsSecurityData(nextSettings);
      setMessage({
        type: 'success',
        text: `تم حفظ صلاحيات النائب الإداري وإعادة مزامنة ${slotsCount} مادة و ${assignmentsCount} تعيين مراقب/مشرف بنجاح!`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'settings/global');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSuperAdminSettings = async () => {
    if (!isTopLevel) return;
    setSaving(true);
    setMessage(null);
    try {
      const payload: Record<string, any> = {
        reset_password: settings.reset_password,
        security_code: settings.security_code,
      };
      if (isSuperAdmin) {
        payload.developer_fb_link = settings.developer_fb_link;
      }
      await setDoc(doc(db, 'settings', 'global'), payload, { merge: true });
      setMessage({
        type: 'success',
        text: isSuperAdmin ? 'تم حفظ إعدادات السوبر أدمن بنجاح!' : 'تم حفظ إعدادات وكلمات سر الإدارة العليا بنجاح!',
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'settings/global');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSecurityPasswords = async () => {
    if (!canManageRolesAndPasswords) return;
    setSaving(true);
    setMessage(null);
    try {
      await setDoc(
        doc(db, 'settings', 'global'),
        {
          reset_password: settings.reset_password,
          security_code: settings.security_code,
        },
        { merge: true }
      );
      setMessage({ type: 'success', text: 'تم حفظ كلمات المرور الأمنية بنجاح!' });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'settings/global');
    } finally {
      setSaving(false);
    }
  };

  const [migrationLoading, setMigrationLoading] = useState(false);
  const [migrationLog, setMigrationLog] = useState<string[]>([]);
  const [migrationResult, setMigrationResult] = useState<{ scanned: number, mapped: number, deleted: number } | null>(null);

  const runDatabaseMigration = async () => {
    if (!isSuperAdmin) return;
    setMigrationLoading(true);
    setMigrationLog([]);
    setMigrationResult(null);
    const logList: string[] = [];
    const addLog = (msg: string) => {
      logList.push(`[${new Date().toLocaleTimeString('ar-EG')}] ${msg}`);
      setMigrationLog([...logList]);
    };

    try {
      addLog("بدء عملية فحص وصيانة قاعدة البيانات...");
      
      const bookingsSnap = await getDocs(collection(db, 'bookings'));
      const slotsSnap = await getDocs(collection(db, 'exam_slots'));

      const allBookingsData = bookingsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() } as any));
      const allSlotsData = slotsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() } as any));

      addLog(`تم تحميل ${allBookingsData.length} حجز و ${allSlotsData.length} مادة امتحانية.`);

      let scannedCount = 0;
      let mappedCount = 0;
      let deletedCount = 0;

      for (const booking of allBookingsData) {
        scannedCount++;
        // Find if associated slot exists
        const associatedSlot = allSlotsData.find(s => s.id === booking.slot_id);
        
        if (!associatedSlot) {
          addLog(`عثرنا على حجز معلق للمراقب: (${booking.student_name}) لمادة قديمة: "${booking.course_name}" (معرّف غير موجود).`);
          
          // Try to map this orphaned booking to a matching active slot based on course_name
          const matchingSlot = allSlotsData.find(s => 
            !s.isDeleted && 
            s.course_name.trim().toLowerCase() === booking.course_name.trim().toLowerCase()
          );

          if (matchingSlot) {
            // Check if student already has another booking for this matching active slot
            const alreadyHasBookingForActiveSlot = allBookingsData.some(b => 
              b.student_id === booking.student_id && 
              b.slot_id === matchingSlot.id &&
              b.id !== booking.id
            );

            if (alreadyHasBookingForActiveSlot) {
              addLog(`الطالب لديه بالفعل حجز نشط في المادة المماثلة: "${matchingSlot.course_name}". جاري حذف الحجز المعلق المكرر نهائياً...`);
              await deleteDoc(doc(db, 'bookings', booking.id));
              deletedCount++;
              addLog(`تم حذف الحجز المعلق المكرر بنجاح.`);
            } else {
              addLog(`جاري مطابقة وربط الحجز المعلق بالمادة الجديدة المماثلة: "${matchingSlot.course_name}" تلقائياً...`);
              
              await updateDoc(doc(db, 'bookings', booking.id), {
                slot_id: matchingSlot.id,
                booked_hours: matchingSlot.duration_hours || booking.booked_hours || 2
              });
              
              mappedCount++;
              addLog(`تمت إعادة ربط الحجز بنجاح مع المعرّف الجديد (${matchingSlot.id})!`);
            }
          } else {
            addLog(`لم نجد أي مادة مطابقة نشطة بالاسم: "${booking.course_name}". جاري تنظيف وحذف الحجز المعلق لحماية نصاب المراقب...`);
            await deleteDoc(doc(db, 'bookings', booking.id));
            deletedCount++;
            addLog(`تم حذف الحجز المعلق بنجاح.`);
          }
        } else if (associatedSlot.isDeleted) {
          // Associated slot is soft-deleted
          addLog(`عثرنا على حجز مرتبط بمادة محذوفة ناعماً: "${booking.course_name}" للمراقب: (${booking.student_name}).`);
          
          const activeMatchingSlot = allSlotsData.find(s => 
            !s.isDeleted && 
            s.course_name.trim().toLowerCase() === booking.course_name.trim().toLowerCase()
          );

          if (activeMatchingSlot) {
            const alreadyHasBookingForActiveSlot = allBookingsData.some(b => 
              b.student_id === booking.student_id && 
              b.slot_id === activeMatchingSlot.id &&
              b.id !== booking.id
            );

            if (alreadyHasBookingForActiveSlot) {
              addLog(`الطالب لديه حجز جديد وفعال في نفس المادة المستعادة: "${activeMatchingSlot.course_name}". جاري حذف الحجز القديم المرتبط بالمادة المحذوفة ناعماً نهائياً...`);
              await deleteDoc(doc(db, 'bookings', booking.id));
              deletedCount++;
              addLog(`تم حذف الحجز القديم بنجاح.`);
            } else {
              addLog(`جاري إعادة توجيه حجز الطالب للمادة المستعادة النشطة: "${activeMatchingSlot.course_name}" تلقائياً...`);
              await updateDoc(doc(db, 'bookings', booking.id), {
                slot_id: activeMatchingSlot.id,
                booked_hours: activeMatchingSlot.duration_hours || booking.booked_hours || 2
              });
              mappedCount++;
              addLog(`تم تحديث وربط الحجز بالمادة النشطة المستعادة بنجاح.`);
            }
          } else {
            addLog(`المادة "${booking.course_name}" محذوفة ناعماً ولا توجد نسخة نشطة منها حالياً. سيتم تجاهل حجزها في الإحصائيات النشطة.`);
          }
        }
      }

      setMigrationResult({ scanned: scannedCount, mapped: mappedCount, deleted: deletedCount });
      addLog("اكتملت عملية صيانة قاعدة البيانات بنجاح!");
    } catch (err: any) {
      addLog(`حدث خطأ أثناء الصيانة: ${err.message || err}`);
    } finally {
      setMigrationLoading(false);
    }
  };

  const activeStudents = allUsers.filter(
    u => u.role === 'student' && u.status === 'active' && !isSuperAdminUser(u)
  );
  const admins = allUsers.filter(u => u.role === 'admin' && !isSuperAdminUser(u));
  const examOfficers = allUsers.filter(u => u.role === 'exam_officer' && !isSuperAdminUser(u));
  const viceDeans = allUsers.filter(u => u.role === 'vice_dean' && !isSuperAdminUser(u));
  const deans = allUsers.filter(u => u.role === 'dean' && !isSuperAdminUser(u));

  const defaultTab: SettingsTab = isTopLevel ? 'super_admin' : isViceDean ? 'vice_dean' : 'admin';
  const resolvedTab: SettingsTab = activeTab ?? defaultTab;
  const currentTab: SettingsTab =
    resolvedTab === 'super_admin' && !isTopLevel
      ? defaultTab
      : resolvedTab === 'officer' && !isTopLevel
        ? defaultTab
        : resolvedTab === 'vice_dean' && !canManageViceDeanSettings
          ? 'admin'
          : resolvedTab;

  if (loading) {
    return <div className="flex items-center justify-center py-20"><Loader2 className="animate-spin text-indigo-600" size={40} /></div>;
  }

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">إعدادات النظام</h1>
        <p className="text-slate-500 mt-1 text-sm sm:text-base">التحكم في فترة التسجيل، الساعات حسب الرتبة، والتوزيع المتوازن</p>
      </header>

      {/* Role-Based Navigation Tabs */}
      {(isTopLevel || isViceDean) && (
        <div className="max-w-4xl flex flex-wrap gap-2 bg-white p-2 rounded-2xl border border-slate-100 shadow-sm">
          {isViceDean && !isTopLevel ? (
            <>
              <button
                type="button"
                onClick={() => { setActiveTab('vice_dean'); setMessage(null); }}
                className={`flex-1 min-w-[160px] flex items-center justify-center gap-2 px-4 py-3 rounded-xl font-bold text-xs sm:text-sm transition-all ${
                  currentTab === 'vice_dean'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Award size={18} />
                <span>صلاحيات النائب الإداري</span>
              </button>
              <button
                type="button"
                onClick={() => { setActiveTab('admin'); setMessage(null); }}
                className={`flex-1 min-w-[160px] flex items-center justify-center gap-2 px-4 py-3 rounded-xl font-bold text-xs sm:text-sm transition-all ${
                  currentTab === 'admin'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Settings size={18} />
                <span>صلاحيات مشرف المراقبين</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => { setActiveTab('super_admin'); setMessage(null); }}
                className={`flex-1 min-w-[160px] flex items-center justify-center gap-2 px-4 py-3 rounded-xl font-bold text-xs sm:text-sm transition-all ${
                  currentTab === 'super_admin'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Shield size={18} />
                <span>{isSuperAdmin ? 'صلاحيات السوبر أدمن' : 'صلاحيات العميد والإدارة العليا'}</span>
              </button>
              <button
                type="button"
                onClick={() => { setActiveTab('officer'); setMessage(null); }}
                className={`flex-1 min-w-[160px] flex items-center justify-center gap-2 px-4 py-3 rounded-xl font-bold text-xs sm:text-sm transition-all ${
                  currentTab === 'officer'
                    ? 'bg-purple-600 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <ClipboardList size={18} />
                <span>إعدادات موظف الامتحانات</span>
              </button>
              <button
                type="button"
                onClick={() => { setActiveTab('admin'); setMessage(null); }}
                className={`flex-1 min-w-[160px] flex items-center justify-center gap-2 px-4 py-3 rounded-xl font-bold text-xs sm:text-sm transition-all ${
                  currentTab === 'admin'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Settings size={18} />
                <span>صلاحيات مشرف المراقبين</span>
              </button>
              <button
                type="button"
                onClick={() => { setActiveTab('vice_dean'); setMessage(null); }}
                className={`flex-1 min-w-[160px] flex items-center justify-center gap-2 px-4 py-3 rounded-xl font-bold text-xs sm:text-sm transition-all ${
                  currentTab === 'vice_dean'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Award size={18} />
                <span>صلاحيات النائب الإداري</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* TAB 0: Super Admin & Dean Exclusive Settings */}
      {currentTab === 'super_admin' && isTopLevel && (
        <div className="max-w-3xl space-y-5">
          {/* Accordion: Sensitive Security Settings (+ Developer Link STRICTLY for Super Admin) */}
          <AccordionSection
            title="الإعدادات الأمنية الحساسة"
            subtitle={
              isSuperAdmin
                ? 'كلمة المرور الموحدة للعمليات الحساسة، كود إنشاء الحسابات الجديدة، ورابط حساب المبرمج'
                : 'كلمة المرور الموحدة للعمليات الحساسة وكود إنشاء الحسابات الجديدة'
            }
            icon={<Shield size={22} />}
            iconBgClass="bg-slate-900 text-white"
            isOpen={Boolean(openAccordions.sensitive_security)}
            onToggle={() => toggleAccordion('sensitive_security')}
          >
            <div className="space-y-5">
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-2">كلمة المرور الموحدة للعمليات الحساسة وتصفير البرنامج</label>
                <div className="relative">
                  <Shield size={18} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    placeholder="أدخل كلمة المرور الموحدة (لتصفير البرنامج والعمليات الحساسة)..."
                    value={settings.reset_password}
                    onChange={(e) => setSettings({ ...settings, reset_password: e.target.value })}
                    className="w-full pr-12 pl-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-slate-800 outline-none font-medium text-slate-900"
                  />
                </div>
                <p className="text-xs text-slate-400 mt-2">
                  تُستخدم لتأكيد العمليات الحساسة (تصفير البرنامج، حذف المراقبين والمواد، تفعيل أو تجميد الحسابات).
                </p>
              </div>

              <div className="border-t border-slate-100 pt-5">
                <label className="block text-sm font-bold text-slate-700 mb-2">كود إنشاء الحسابات الجديدة</label>
                <div className="relative">
                  <Lock size={18} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    placeholder="أدخل كود إنشاء الحسابات الجديدة..."
                    value={settings.security_code || ''}
                    onChange={(e) => setSettings({ ...settings, security_code: e.target.value })}
                    className="w-full pr-12 pl-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-slate-800 outline-none font-sans font-medium text-slate-900"
                  />
                </div>
                <p className="text-xs text-slate-400 mt-2">
                  يُطابق هذا الكود عند إنشاء أي حساب جديد للحفاظ على أمان النظام ومنع التسجيل غير المصرح به.
                </p>
              </div>

              {isSuperAdmin && (
                <div className="border-t border-slate-100 pt-5">
                  <label className="block text-sm font-bold text-slate-700 mb-2">رابط حساب مبرمج النظام (المهندس أمير الدين)</label>
                  <div className="relative">
                    <Shield size={18} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      placeholder="أدخل رابط فيسبوك المبرمج الجديد..."
                      value={settings.developer_fb_link || ''}
                      onChange={(e) => setSettings({ ...settings, developer_fb_link: e.target.value })}
                      className="w-full pr-12 pl-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-slate-800 outline-none font-sans font-medium text-slate-900"
                    />
                  </div>
                  <p className="text-xs text-slate-400 mt-2">
                    حصري للسوبر أدمن: يحدّث الرابط التشعبي للمهندس أمير الدين الحمامي في واجهات التطبيق.
                  </p>
                </div>
              )}
            </div>

            {message && (
              <div className={`p-4 rounded-2xl flex items-center gap-3 text-sm ${message.type === 'success' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-600'}`}>
                {message.type === 'success' ? <CheckCircle size={18} className="shrink-0" /> : <AlertCircle size={18} className="shrink-0" />}
                <span>{message.text}</span>
              </div>
            )}

            <button
              type="button"
              onClick={handleSaveSuperAdminSettings}
              disabled={saving}
              className="w-full bg-slate-900 text-white py-3.5 rounded-2xl font-bold hover:bg-slate-800 transition-colors flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
            >
              {saving ? <Loader2 className="animate-spin" size={20} /> : <Save size={20} />}
              <span>{isSuperAdmin ? 'حفظ الإعدادات الأمنية ورابط المبرمج' : 'حفظ الإعدادات الأمنية'}</span>
            </button>
          </AccordionSection>

          {/* Accordion: Manage Dean (STRICTLY Super Admin ONLY) */}
          {isSuperAdmin && (
            <AccordionSection
              title="إدارة العميد"
              subtitle="صلاحية حصرية للسوبر أدمن لمنح أو سحب دور العميد"
              icon={<Crown size={22} />}
              iconBgClass="bg-amber-50 text-amber-600"
              badge={`${deans.length}`}
              isOpen={Boolean(openAccordions.dean)}
              onToggle={() => toggleAccordion('dean')}
            >
              <div className="space-y-3">
                <h3 className="font-bold text-slate-900 text-sm">ترقية مستخدم إلى العميد</h3>
                <select
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-amber-500 outline-none"
                  onChange={(e) => {
                    if (e.target.value) {
                      handlePromoteToDean(e.target.value);
                      e.target.value = '';
                    }
                  }}
                  defaultValue=""
                  disabled={saving || loadingAdmins}
                >
                  <option value="" disabled>اختر مستخدماً لتعيينه عميداً...</option>
                  {activeStudents.map(student => (
                    <option key={student.uid} value={student.uid}>{student.name} ({student.email})</option>
                  ))}
                </select>
              </div>

              <div className="border-t border-slate-100 pt-4">
                <h3 className="font-bold text-slate-900 text-sm mb-3">العمداء الحاليون</h3>
                <div className="space-y-3">
                  {deans.length === 0 ? (
                    <p className="text-xs text-slate-400 text-center py-3 font-medium">لا يوجد مستخدم معيّن بدور العميد حالياً.</p>
                  ) : (
                    deans.map(d => (
                      <div key={d.uid} className="flex items-center justify-between gap-3 p-4 bg-slate-50 rounded-2xl">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-full bg-white flex items-center justify-center text-amber-600 font-bold border border-slate-100 shrink-0">
                            {d.name?.charAt(0) || 'D'}
                          </div>
                          <div className="min-w-0">
                            <p className="font-bold text-slate-900 text-sm truncate">{d.name}</p>
                            <p className="text-xs text-slate-500 truncate">{d.email}</p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDemoteToStudent(d.uid)}
                          className="p-2 text-rose-600 hover:bg-rose-50 rounded-xl transition-colors shrink-0"
                          title="سحب الصلاحية وتحويل لمراقب"
                        >
                          <UserMinus size={20} />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </AccordionSection>
          )}

          {/* Accordion: Manage Vice Deans */}
          <AccordionSection
            title="إدارة النواب"
            subtitle="منح أو سحب دور نائب العميد للشؤون الإدارية"
            icon={<ShieldCheck size={22} />}
            iconBgClass="bg-teal-50 text-teal-600"
            badge={`${viceDeans.length}`}
            isOpen={Boolean(openAccordions.vice_deans)}
            onToggle={() => toggleAccordion('vice_deans')}
          >
            <div className="space-y-3">
              <h3 className="font-bold text-slate-900 text-sm">ترقية مستخدم إلى نائب العميد للشؤون الإدارية</h3>
              <select
                className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-emerald-500 outline-none"
                onChange={(e) => {
                  if (e.target.value) {
                    handlePromoteToViceDean(e.target.value);
                    e.target.value = '';
                  }
                }}
                defaultValue=""
                disabled={saving || loadingAdmins}
              >
                <option value="" disabled>اختر مستخدماً لتعيينه كنائب عميد...</option>
                {activeStudents.map(student => (
                  <option key={student.uid} value={student.uid}>{student.name} ({student.email})</option>
                ))}
              </select>
            </div>

            <div className="border-t border-slate-100 pt-4">
              <h3 className="font-bold text-slate-900 text-sm mb-3">نواب العميد الحاليون</h3>
              <div className="space-y-3">
                {viceDeans.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-3 font-medium">لا يوجد مستخدم معيّن بدور نائب العميد حالياً.</p>
                ) : (
                  viceDeans.map(vd => (
                    <div key={vd.uid} className="flex items-center justify-between gap-3 p-4 bg-slate-50 rounded-2xl">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-full bg-white flex items-center justify-center text-emerald-600 font-bold border border-slate-100 shrink-0">
                          {vd.name?.charAt(0) || 'V'}
                        </div>
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900 text-sm truncate">{vd.name}</p>
                          <p className="text-xs text-slate-500 truncate">{vd.email}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDemoteToStudent(vd.uid)}
                        className="p-2 text-rose-600 hover:bg-rose-50 rounded-xl transition-colors shrink-0"
                        title="سحب الصلاحية وتحويل لمراقب"
                      >
                        <UserMinus size={20} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </AccordionSection>

          {/* Accordion: Manage Observer Admins (Super Admin strictly excluded from count & list) */}
          <AccordionSection
            title="إدارة مشرفي المراقبين"
            subtitle="ترقية المراقبين أو سحب صلاحيات مشرفي المراقبين (الحد الأقصى: 5)"
            icon={<Shield size={22} />}
            iconBgClass="bg-indigo-50 text-indigo-600"
            badge={`${admins.length} / 5`}
            isOpen={Boolean(openAccordions.admins)}
            onToggle={() => toggleAccordion('admins')}
          >
            <div className="space-y-3">
              <h3 className="font-bold text-slate-900 text-sm">ترقية مراقب إلى مشرف المراقبين</h3>
              <div className="flex flex-col sm:flex-row gap-3">
                <select
                  className="flex-1 px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none"
                  onChange={(e) => {
                    if (e.target.value) {
                      handlePromoteToAdmin(e.target.value);
                      e.target.value = '';
                    }
                  }}
                  defaultValue=""
                  disabled={saving || loadingAdmins}
                >
                  <option value="" disabled>اختر مراقباً لترقيته...</option>
                  {activeStudents.map(student => (
                    <option key={student.uid} value={student.uid}>{student.name} ({student.email})</option>
                  ))}
                </select>
                <div className="px-4 py-3 bg-indigo-50 text-indigo-600 rounded-2xl font-bold flex items-center justify-center gap-2 shrink-0">
                  <UserPlus size={20} />
                  <span>{admins.length} / 5</span>
                </div>
              </div>
            </div>

            <div className="border-t border-slate-100 pt-4">
              <h3 className="font-bold text-slate-900 text-sm mb-3">مشرفو المراقبين الحاليون</h3>
              <div className="space-y-3">
                {admins.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-3 font-medium">لا يوجد مشرفو مراقبين حالياً.</p>
                ) : (
                  admins.map(admin => (
                    <div key={admin.uid} className="flex items-center justify-between gap-3 p-4 bg-slate-50 rounded-2xl">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-full bg-white flex items-center justify-center text-indigo-600 font-bold border border-slate-100 shrink-0">
                          {admin.name?.charAt(0) || 'A'}
                        </div>
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900 text-sm truncate">{admin.name}</p>
                          <p className="text-xs text-slate-500 truncate">{admin.email}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDemoteToStudent(admin.uid)}
                        className="p-2 text-rose-600 hover:bg-rose-50 rounded-xl transition-colors shrink-0"
                        title="سحب الصلاحية وتحويل لمراقب"
                      >
                        <UserMinus size={20} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </AccordionSection>

          {/* Accordion: Manage Exam Officers */}
          <AccordionSection
            title="إدارة موظفي الامتحانات"
            subtitle="ترقية المراقبين إلى موظفي امتحانات لتسهيل رفع القاعات والنتائج"
            icon={<Users size={22} />}
            iconBgClass="bg-purple-50 text-purple-600"
            badge={`${examOfficers.length}`}
            isOpen={Boolean(openAccordions.officers)}
            onToggle={() => toggleAccordion('officers')}
          >
            <div className="space-y-3">
              <h3 className="font-bold text-slate-900 text-sm">ترقية مراقب إلى موظف امتحانات</h3>
              <select
                className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-purple-500 outline-none"
                onChange={(e) => {
                  if (e.target.value) {
                    handlePromoteToOfficer(e.target.value);
                    e.target.value = '';
                  }
                }}
                defaultValue=""
                disabled={saving || loadingAdmins}
              >
                <option value="" disabled>اختر مراقباً لترقيته...</option>
                {activeStudents.map(student => (
                  <option key={student.uid} value={student.uid}>{student.name} ({student.email})</option>
                ))}
              </select>
            </div>

            <div className="border-t border-slate-100 pt-4">
              <h3 className="font-bold text-slate-900 text-sm mb-3">موظفو الامتحانات الحاليون</h3>
              <div className="space-y-3">
                {examOfficers.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-3 font-medium">لا يوجد موظفو امتحانات حالياً.</p>
                ) : (
                  examOfficers.map(officer => (
                    <div key={officer.uid} className="flex items-center justify-between gap-3 p-4 bg-slate-50 rounded-2xl">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-full bg-white flex items-center justify-center text-purple-600 font-bold border border-slate-100 shrink-0">
                          {officer.name?.charAt(0) || 'O'}
                        </div>
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900 text-sm truncate">{officer.name}</p>
                          <p className="text-xs text-slate-500 truncate">{officer.email}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDemoteToStudent(officer.uid)}
                        className="p-2 text-rose-600 hover:bg-rose-50 rounded-xl transition-colors shrink-0"
                        title="سحب الصلاحية وتحويل لمراقب"
                      >
                        <UserMinus size={20} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </AccordionSection>

          {/* Accordion: Database Migration & Maintenance Tool (STRICTLY Super Admin ONLY) */}
          {isSuperAdmin && (
            <AccordionSection
              title="صيانة وتحديث قاعدة البيانات"
              subtitle="فحص الحجوزات المعلقة وإعادة ربطها بالمواد الجديدة المستعادة تلقائياً"
              icon={<Settings size={22} />}
              iconBgClass="bg-amber-50 text-amber-600"
              isOpen={Boolean(openAccordions.maintenance)}
              onToggle={() => toggleAccordion('maintenance')}
            >
              <button
                type="button"
                onClick={runDatabaseMigration}
                disabled={migrationLoading}
                className="w-full bg-amber-500 text-white py-3.5 rounded-2xl font-bold hover:bg-amber-600 transition-colors flex items-center justify-center gap-2 disabled:opacity-50 text-sm"
              >
                {migrationLoading ? (
                  <>
                    <Loader2 className="animate-spin" size={18} />
                    <span>جاري فحص وصيانة قاعدة البيانات...</span>
                  </>
                ) : (
                  <span>بدء صيانة وربط الحجوزات</span>
                )}
              </button>

              {migrationLog.length > 0 && (
                <div className="space-y-2">
                  <span className="text-xs font-bold text-slate-700">سجل الصيانة المباشر:</span>
                  <div className="bg-slate-900 text-slate-100 p-4 rounded-2xl text-xs font-mono h-48 overflow-y-auto space-y-1 text-left" dir="ltr">
                    {migrationLog.map((logLine, idx) => (
                      <div key={idx} className="whitespace-pre-wrap">{logLine}</div>
                    ))}
                  </div>
                </div>
              )}

              {migrationResult && (
                <div className="bg-slate-50 p-4 rounded-2xl border border-slate-100 grid grid-cols-3 gap-2 text-center">
                  <div>
                    <div className="text-xs text-slate-400 font-bold">الحجوزات التي تم فحصها</div>
                    <div className="text-lg font-black text-slate-800">{migrationResult.scanned}</div>
                  </div>
                  <div>
                    <div className="text-xs text-emerald-600 font-bold">تم ربطها بنجاح</div>
                    <div className="text-lg font-black text-emerald-600">{migrationResult.mapped}</div>
                  </div>
                  <div>
                    <div className="text-xs text-rose-600 font-bold">تم تنظيفها (حذفها)</div>
                    <div className="text-lg font-black text-rose-600">{migrationResult.deleted}</div>
                  </div>
                </div>
              )}
            </AccordionSection>
          )}

          {/* Accordion: Super Admin Exclusive Audit Logs */}
          {isSuperAdmin && (
            <AccordionSection
              title="سجل التدقيق والمراقبة الأمنية (Audit Logs)"
              subtitle="سجل محمي وغير قابل للتعديل يوثق جميع العمليات الحساسة في النظام (حصري للسوبر أدمن)"
              icon={<ShieldAlert size={22} />}
              iconBgClass="bg-red-50 text-red-600"
              isOpen={Boolean(openAccordions.audit_logs)}
              onToggle={() => toggleAccordion('audit_logs')}
            >
              <AdminAuditLogsSection />
            </AccordionSection>
          )}
        </div>
      )}

      {/* TAB 1: Officer Settings (Super Admin & Dean) */}
      {currentTab === 'officer' && isTopLevel && (
        <div className="max-w-2xl bg-white rounded-3xl shadow-sm border border-slate-100 p-6 sm:p-8 space-y-6">
          <div className="flex items-center gap-4">
            <div className="p-3 bg-purple-50 text-purple-600 rounded-xl shadow-sm">
              <ClipboardList size={24} />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">إعدادات موظف الامتحانات</h2>
              <p className="text-xs sm:text-sm text-slate-500">التحكم في البوابة العامة للطلاب والنتائج وتوقيت إعلان القاعات</p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 bg-slate-50 p-5 rounded-3xl border border-slate-100">
            <div className="space-y-1 min-w-0">
              <span className="font-extrabold text-slate-800 text-sm block">إظهار البرنامج الامتحاني للعموم</span>
              <span className="text-xs text-slate-400 block">عند التفعيل، يظهر برنامج الامتحانات والزر التلقائي لتوزيع الطلاب في البوابة الرئيسية للعامة (/).</span>
            </div>
            <button
              type="button"
              onClick={() => setSettings({ ...settings, show_public_schedule: !settings.show_public_schedule })}
              className={`relative inline-flex h-7 w-14 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                settings.show_public_schedule ? 'bg-purple-600' : 'bg-slate-300'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                  settings.show_public_schedule ? '-translate-x-7' : '-translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 bg-slate-50 p-5 rounded-3xl border border-slate-100">
            <div className="space-y-1 min-w-0">
              <span className="font-extrabold text-slate-800 text-sm block">إظهار النتائج الامتحانية للعموم</span>
              <span className="text-xs text-slate-400 block">عند التفعيل، يظهر قسم النتائج الامتحانية والبحث عن العلامات للطلاب في البوابة الرئيسية للعامة (/).</span>
            </div>
            <button
              type="button"
              onClick={() => setSettings({ ...settings, show_public_results: !settings.show_public_results })}
              className={`relative inline-flex h-7 w-14 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                settings.show_public_results ? 'bg-purple-600' : 'bg-slate-300'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                  settings.show_public_results ? '-translate-x-7' : '-translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="pt-2">
            <label className="block text-sm font-bold text-slate-700 mb-2">توقيت إتاحة وعرض توزيع قاعات الطلاب قبل الامتحان (بالساعات)</label>
            <div className="flex items-center gap-4">
              <input
                type="number"
                min="0"
                value={settings.distribution_unlock_hours ?? 6}
                onChange={(e) => setSettings({ ...settings, distribution_unlock_hours: parseInt(e.target.value, 10) || 0 })}
                className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-purple-500 outline-none font-medium"
              />
              <span className="text-slate-500 font-medium shrink-0">ساعة</span>
            </div>
            <p className="text-xs text-slate-400 mt-2">
              تحديد متى يفتح زر &quot;عرض القاعات&quot; للطلاب في الواجهة العامة قبل موعد المادة (مثلاً: قبل 6 ساعات).
            </p>
          </div>

          {message && (
            <div className={`p-4 rounded-2xl flex items-center gap-3 text-sm ${message.type === 'success' ? 'bg-emerald-50 text-emerald-600' : 'bg-red-50 text-red-600'}`}>
              {message.type === 'success' ? <CheckCircle size={18} /> : <AlertCircle size={18} />}
              <span>{message.text}</span>
            </div>
          )}

          <button
            type="button"
            onClick={handleSaveOfficerSettings}
            disabled={saving}
            className="w-full bg-purple-600 text-white py-4 rounded-2xl font-bold hover:bg-purple-700 transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {saving ? <Loader2 className="animate-spin" size={20} /> : <Save size={20} />}
            <span>حفظ إعدادات موظف الامتحانات</span>
          </button>
        </div>
      )}

      {/* TAB 2: Observer Admin (مشرف المراقبين) Settings */}
      {currentTab === 'admin' && (
      <>
      <div className="max-w-2xl bg-white rounded-3xl shadow-sm border border-slate-100 p-6 sm:p-8 space-y-8">
        <div className="flex items-center gap-3 pb-4 border-b border-slate-100">
          <div className="p-2.5 bg-indigo-50 text-indigo-600 rounded-xl shrink-0">
            <Settings size={20} />
          </div>
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">صلاحيات مشرف المراقبين</h2>
            <p className="text-xs sm:text-sm text-slate-500">إدارة التسجيل، النصاب الافتراضي، مواعيد إظهار القاعات، وتنبيهات المراقبين</p>
          </div>
        </div>
        <div className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl">
          <div className="flex items-center gap-4">
            <div className="p-3 bg-white rounded-xl shadow-sm">
              <Settings className="text-indigo-600" size={24} />
            </div>
            <div>
              <h3 className="font-bold text-slate-900">حالة التسجيل</h3>
              <p className="text-sm text-slate-500">فتح أو إغلاق إمكانية حجز الفترات للطلاب</p>
            </div>
          </div>
          <button
            onClick={() => setSettings({ ...settings, registration_open: !settings.registration_open })}
            className={`
              relative inline-flex h-8 w-14 items-center rounded-full transition-colors focus:outline-none
              ${settings.registration_open ? 'bg-indigo-600' : 'bg-slate-300'}
            `}
          >
            <span
              className={`
                inline-block h-6 w-6 transform rounded-full bg-white transition-transform
                ${settings.registration_open ? '-translate-x-7' : '-translate-x-1'}
              `}
            />
          </button>
        </div>

        <div className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl">
          <div className="flex items-center gap-4">
            <div className="p-3 bg-white rounded-xl shadow-sm">
              {settings.profiles_locked ? (
                <Lock className="text-red-600" size={24} />
              ) : (
                <Unlock className="text-emerald-600" size={24} />
              )}
            </div>
            <div>
              <h3 className="font-bold text-slate-900">قفل تعديل البيانات الشخصية</h3>
              <p className="text-sm text-slate-500">قفل الاسم، الصورة، بطاقة الجامعة والبيانات المعتمدة للمراقبين</p>
            </div>
          </div>
          <button
            id="profiles-locked-toggle"
            onClick={() => setSettings({ ...settings, profiles_locked: !settings.profiles_locked })}
            className={`
              relative inline-flex h-8 w-14 items-center rounded-full transition-colors focus:outline-none
              ${settings.profiles_locked ? 'bg-red-600' : 'bg-slate-300'}
            `}
          >
            <span
              className={`
                inline-block h-6 w-6 transform rounded-full bg-white transition-transform
                ${settings.profiles_locked ? '-translate-x-7' : '-translate-x-1'}
              `}
            />
          </button>
        </div>

        <div className="border-t border-slate-100 pt-6">
          <h3 className="font-bold text-slate-900 mb-4">شعار التطبيق</h3>
          <div className="flex items-center gap-6">
            <div className="relative w-24 h-24 bg-slate-50 rounded-2xl border-2 border-dashed border-slate-200 flex items-center justify-center overflow-hidden group">
              {settings.app_logo_url ? (
                <img src={settings.app_logo_url} alt="App Logo" className="w-full h-full object-contain" referrerPolicy="no-referrer" />
              ) : (
                <ImageIcon size={32} className="text-slate-300" />
              )}
              <label className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer">
                <Camera className="text-white" size={24} />
                <input type="file" className="hidden" accept="image/*" onChange={handleLogoUpload} disabled={uploadingLogo} />
              </label>
              {uploadingLogo && (
                <div className="absolute inset-0 bg-white/80 flex items-center justify-center">
                  <Loader2 className="animate-spin text-indigo-600" size={24} />
                </div>
              )}
            </div>
            <div className="flex-1">
              <p className="text-sm text-slate-500 leading-relaxed">
                هذا الشعار سيظهر في صفحة تسجيل الدخول وفي أعلى التطبيق لدى جميع المستخدمين.
              </p>
              <label className="mt-2 inline-block cursor-pointer text-indigo-600 text-sm font-bold hover:text-indigo-700">
                تغيير الشعار
                <input type="file" className="hidden" accept="image/*" onChange={handleLogoUpload} disabled={uploadingLogo} />
              </label>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-2">بداية فترة التسجيل</label>
            <input
              type="date"
              value={settings.registration_start}
              onChange={(e) => setSettings({ ...settings, registration_start: e.target.value })}
              className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-2">نهاية فترة التسجيل</label>
            <input
              type="date"
              value={settings.registration_end}
              onChange={(e) => setSettings({ ...settings, registration_end: e.target.value })}
              className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none"
            />
          </div>

          <div className="md:col-span-2 border-t border-slate-100 pt-6">
            <h3 className="font-bold text-slate-900 mb-4">فترة الامتحانات (للتقويم)</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-2">بداية الامتحانات</label>
                <input
                  type="date"
                  value={settings.exam_start}
                  onChange={(e) => setSettings({ ...settings, exam_start: e.target.value })}
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-2">نهاية الامتحانات</label>
                <input
                  type="date"
                  value={settings.exam_end}
                  onChange={(e) => setSettings({ ...settings, exam_end: e.target.value })}
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>
            </div>
          </div>



          <div className="md:col-span-2 border-t border-slate-100 pt-6">
            <label className="block text-sm font-medium text-slate-700 mb-2">عدد الساعات المطلوب من كل مراقب (افتراضي)</label>
            <div className="flex items-center gap-4">
              <input
                type="number"
                min="1"
                value={settings.default_required_hours}
                onChange={(e) => setSettings({ ...settings, default_required_hours: parseInt(e.target.value) || 0 })}
                className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none"
              />
              <span className="text-slate-500 font-medium">ساعة</span>
            </div>
            <p className="text-xs text-slate-400 mt-2">هذا الرقم سيطبق على جميع المراقبين الذين لم يتم تحديد ساعات خاصة بهم.</p>
          </div>

          {/* إعدادات البوابة العامة تبقى مرئية للأدمن والنائب الإداري ضمن التبويب العام؛ وتنفصل للسوبر أدمن والعميد في تبويب موظف الامتحانات */}
          {!isTopLevel && (
            <>
              <div className="md:col-span-2 border-t border-slate-100 pt-6">
                <div className="flex items-center justify-between bg-slate-50 p-5 rounded-3xl border border-slate-100">
                  <div className="space-y-1">
                    <span className="font-extrabold text-slate-800 text-sm block">إظهار البرنامج الامتحاني للعموم</span>
                    <span className="text-xs text-slate-400 block">عند التفعيل، يظهر برنامج الامتحانات والزر التلقائي لتوزيع الطلاب في البوابة الرئيسية للعامة (/).</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSettings({ ...settings, show_public_schedule: !settings.show_public_schedule })}
                    className={`relative inline-flex h-7 w-14 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                      settings.show_public_schedule ? 'bg-indigo-600' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                        settings.show_public_schedule ? '-translate-x-7' : '-translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>

              <div className="md:col-span-2 border-t border-slate-100 pt-6">
                <div className="flex items-center justify-between bg-slate-50 p-5 rounded-3xl border border-slate-100">
                  <div className="space-y-1">
                    <span className="font-extrabold text-slate-800 text-sm block">إظهار النتائج الامتحانية للعموم</span>
                    <span className="text-xs text-slate-400 block">عند التفعيل، يظهر قسم النتائج الامتحانية والبحث عن العلامات للطلاب في البوابة الرئيسية للعامة (/).</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSettings({ ...settings, show_public_results: !settings.show_public_results })}
                    className={`relative inline-flex h-7 w-14 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                      settings.show_public_results ? 'bg-indigo-600' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                        settings.show_public_results ? '-translate-x-7' : '-translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>

              <div className="md:col-span-2 border-t border-slate-100 pt-6">
                <label className="block text-sm font-bold text-slate-700 mb-2">توقيت إتاحة وعرض توزيع قاعات الطلاب قبل الامتحان (بالساعات)</label>
                <div className="flex items-center gap-4">
                  <input
                    type="number"
                    min="0"
                    value={settings.distribution_unlock_hours ?? 6}
                    onChange={(e) => setSettings({ ...settings, distribution_unlock_hours: parseInt(e.target.value) || 0 })}
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none font-medium"
                  />
                  <span className="text-slate-500 font-medium">ساعة</span>
                </div>
                <p className="text-xs text-slate-400 mt-2">
                  تحديد متى يفتح زر &quot;عرض القاعات&quot; للطلاب في الواجهة العامة قبل موعد المادة (مثلاً: قبل 6 ساعات).
                </p>
              </div>
            </>
          )}

          {/* التحكم بإظهار أماكن وقاعات المراقبة للمراقبين (محروس من الخادم) */}
          <div className="md:col-span-2 border-t border-slate-100 pt-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="p-2.5 bg-indigo-50 text-indigo-600 rounded-2xl shrink-0">
                  <ShieldCheck size={22} />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-slate-900">التحكم بإظهار أماكن وقاعات المراقبة للمراقبين</h3>
                  <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                    يطبق على جميع فئات المراقبين (طالب دراسات عليا، موظف، عضو هيئة فنية (أمين قاعة)، عضو هيئة تدريسية (مشرف قاعة)) ومحروس مباشرةً من الخادم بتوقيت السيرفر الحقيقي، بينما تبقى القاعات مرئية دائماً للإدارة ونائب العميد وموظف الامتحانات.
                  </p>
                </div>
              </div>
            </div>

            {/* 3-Mode Instant Visibility Selector */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => setSettings({ ...settings, observer_room_visibility_mode: 'auto' })}
                className={`p-4 rounded-2xl border-2 text-right transition-all flex items-start gap-3 ${
                  (settings.observer_room_visibility_mode || 'auto') === 'auto'
                    ? 'border-indigo-600 bg-indigo-50/70 text-indigo-950 shadow-sm'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Clock size={20} className={`shrink-0 mt-0.5 ${(settings.observer_room_visibility_mode || 'auto') === 'auto' ? 'text-indigo-600' : 'text-slate-400'}`} />
                <div className="min-w-0">
                  <p className="font-bold text-sm">تلقائي حسب الوقت</p>
                  <p className="text-[11px] opacity-80 mt-0.5 leading-snug">يُعلن عن القاعة قبل الامتحان بالساعات المحددة فقط</p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setSettings({ ...settings, observer_room_visibility_mode: 'show' })}
                className={`p-4 rounded-2xl border-2 text-right transition-all flex items-start gap-3 ${
                  settings.observer_room_visibility_mode === 'show'
                    ? 'border-emerald-600 bg-emerald-50/70 text-emerald-950 shadow-sm'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Eye size={20} className={`shrink-0 mt-0.5 ${settings.observer_room_visibility_mode === 'show' ? 'text-emerald-600' : 'text-slate-400'}`} />
                <div className="min-w-0">
                  <p className="font-bold text-sm">إظهار فوري للجميع</p>
                  <p className="text-[11px] opacity-80 mt-0.5 leading-snug">إظهار قاعات المراقبة فوراً مع تجاوز الوقت</p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setSettings({ ...settings, observer_room_visibility_mode: 'hide' })}
                className={`p-4 rounded-2xl border-2 text-right transition-all flex items-start gap-3 ${
                  settings.observer_room_visibility_mode === 'hide'
                    ? 'border-amber-600 bg-amber-50/70 text-amber-950 shadow-sm'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                <EyeOff size={20} className={`shrink-0 mt-0.5 ${settings.observer_room_visibility_mode === 'hide' ? 'text-amber-600' : 'text-slate-400'}`} />
                <div className="min-w-0">
                  <p className="font-bold text-sm">إخفاء فوري عن الجميع</p>
                  <p className="text-[11px] opacity-80 mt-0.5 leading-snug">حجب أماكن المراقبة فوراً حتى لو حان الموعد</p>
                </div>
              </button>
            </div>

            {/* Hours + Timezone Controls */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-slate-50 p-4 sm:p-5 rounded-3xl border border-slate-100">
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-2">
                  إظهار مكان المراقبة قبل الامتحان بـ (ساعة)
                </label>
                <div className="flex items-center gap-3">
                  <input
                    type="number"
                    min="0"
                    max="720"
                    value={settings.observer_room_unlock_hours ?? DEFAULT_OBSERVER_ROOM_UNLOCK_HOURS}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      setSettings({
                        ...settings,
                        observer_room_unlock_hours: isNaN(val) ? 0 : Math.max(0, Math.min(720, val)),
                      });
                    }}
                    className="w-full px-4 py-3 bg-white border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none font-bold text-slate-900"
                  />
                  <span className="text-slate-500 font-bold shrink-0">ساعة</span>
                </div>
                <p className="text-[11px] text-slate-400 mt-1.5">القيمة الافتراضية: ساعتان (2) قبل موعد بدء المادة.</p>
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-700 mb-2">
                  التوقيت المرجعي للامتحانات
                </label>
                <select
                  value={settings.exam_timezone_offset_minutes ?? DEFAULT_EXAM_TZ_OFFSET_MINUTES}
                  onChange={(e) => setSettings({ ...settings, exam_timezone_offset_minutes: parseInt(e.target.value, 10) })}
                  className="w-full px-4 py-3 bg-white border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none font-bold text-slate-900"
                >
                  <option value={180}>توقيت دمشق / الرياض / عمّان (UTC+3)</option>
                  <option value={120}>توقيت القاهرة / القدس / بيروت (UTC+2)</option>
                  <option value={240}>توقيت الخليج / الإمارات (UTC+4)</option>
                  <option value={60}>توقيت المغرب / الجزائر / تونس (UTC+1)</option>
                  <option value={0}>التوقيت العالمي (UTC+0)</option>
                </select>
                <p className="text-[11px] text-slate-400 mt-1.5">يُستخدم لحساب وقت فتح القاعة عالمياً دون التأثر بساعة جهاز المراقب.</p>
              </div>

              {/* Live Static Arabic Message Preview */}
              <div className="md:col-span-2 bg-white border border-amber-200 rounded-2xl p-4 flex items-start gap-3">
                <Lock size={18} className="text-amber-600 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <span className="text-[11px] font-bold text-amber-700 block mb-0.5">معاينة الرسالة التي ستظهر للمراقب قبل الإعلان:</span>
                  <p className="text-xs sm:text-sm font-bold text-slate-800 leading-relaxed break-words">
                    {settings.observer_room_visibility_mode === 'show'
                      ? 'وضع الإظهار الفوري مفعل — ستظهر القاعة المخصصة مباشرةً لكل مراقب.'
                      : getObserverRoomWaitMessage(
                          settings.observer_room_visibility_mode || 'auto',
                          settings.observer_room_unlock_hours ?? DEFAULT_OBSERVER_ROOM_UNLOCK_HOURS
                        )}
                  </p>
                </div>
              </div>
            </div>

            {/* Non-destructive Security Sync Action */}
            <div className="bg-indigo-50/60 border border-indigo-100 rounded-3xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <p className="text-sm font-extrabold text-indigo-950">تفعيل وتزامن الفصل الأمني للقاعات</p>
                <p className="text-xs text-indigo-800/80 leading-relaxed">
                  ينقل إعدادات القاعات إلى الخزينة المحمية للإدارة فقط، ويولّد تعيينات المراقبين المحروسة بتوقيت السيرفر لجميع المواد والحجوزات القائمة بأمان تام دون حذف أي سجل.
                </p>
              </div>
              <button
                type="button"
                disabled={syncingSecurity || saving}
                onClick={async () => {
                  setSyncingSecurity(true);
                  setMessage(null);
                  try {
                    const { slotsCount, assignmentsCount } = await syncAllSlotsSecurityData(settings);
                    await compileAndPublishSchedule();
                    setMessage({
                      type: 'success',
                      text: `تم تفعيل الفصل الأمني ومزامنة ${slotsCount} مادة و ${assignmentsCount} تعيين مراقب بنجاح!`,
                    });
                  } catch (err: any) {
                    console.error('Security sync error:', err);
                    setMessage({ type: 'error', text: err?.message || 'حدث خطأ أثناء تزامن بيانات القاعات.' });
                  } finally {
                    setSyncingSecurity(false);
                  }
                }}
                className="w-full sm:w-auto px-5 py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all shadow-sm disabled:opacity-50 shrink-0"
              >
                {syncingSecurity ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
                <span>{syncingSecurity ? 'جاري التزامن...' : 'مزامنة وتأمين القاعات الآن'}</span>
              </button>
            </div>

            {/* Invigilation Slot Swap System Settings */}
            <div className="bg-indigo-50/40 p-4 sm:p-5 rounded-3xl border border-indigo-100 space-y-4">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-indigo-600 text-white rounded-xl shadow-xs">
                  <ArrowLeftRight size={20} />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-bold text-slate-900">
                    إعدادات مبادلة فترات المراقبة بين المراقبين
                  </h3>
                  <p className="text-xs text-slate-500">
                    تحديد الحد الأقصى للمبادلات المسموحة لكل مراقب وأقل مهلة زمنية قبل الامتحان
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs sm:text-sm font-bold text-slate-700 mb-1.5">
                    الحد الأقصى لعدد المبادلات المسموحة لكل مراقب
                  </label>
                  <div className="flex items-center gap-3">
                    <input
                      type="number"
                      min="0"
                      max="50"
                      value={settings.swap_max_per_observer ?? 2}
                      onChange={(e) => {
                        const val = parseInt(e.target.value, 10);
                        setSettings({
                          ...settings,
                          swap_max_per_observer: isNaN(val) ? 0 : Math.max(0, Math.min(50, val)),
                        });
                      }}
                      className="w-full px-4 py-2.5 bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none font-bold text-slate-900 text-sm"
                    />
                    <span className="text-slate-500 text-xs font-bold shrink-0">مبادلة</span>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1">الافتراضي: مبادلتان (2) في الدورة الامتحانية الواحدة.</p>
                </div>

                <div>
                  <label className="block text-xs sm:text-sm font-bold text-slate-700 mb-1.5">
                    أقل مهلة زمنية للمبادلة قبل بدء الامتحان (بالساعات)
                  </label>
                  <div className="flex items-center gap-3">
                    <input
                      type="number"
                      min="1"
                      max="720"
                      value={settings.swap_min_hours_before_exam ?? 12}
                      onChange={(e) => {
                        const val = parseInt(e.target.value, 10);
                        const safeVal = isNaN(val) ? 1 : Math.max(1, Math.min(720, val));
                        setSettings({
                          ...settings,
                          swap_min_hours_before_exam: safeVal,
                        });
                      }}
                      className="w-full px-4 py-2.5 bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none font-bold text-slate-900 text-sm"
                    />
                    <span className="text-slate-500 text-xs font-bold shrink-0">ساعة</span>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1">الافتراضي: 12 ساعة قبل موعد بدء المادة.</p>
                </div>
              </div>

              {/* Integrity Warning Note */}
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs flex items-start gap-2.5 text-amber-900">
                <AlertCircle size={16} className="text-amber-600 shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <strong>قيد التكامل الأمني الصارم:</strong> يجب أن تكون مهلة المبادلة ({settings.swap_min_hours_before_exam ?? 12} ساعة) أكبر من أو تساوي وقت إعلان القاعات للمراقبين ({settings.observer_room_unlock_hours ?? 2} ساعة)، وذلك لمنع أي مبادلة بعد تسريب وتوزيع القاعات.
                </div>
              </div>
            </div>
          </div>



          {/* New fields for surplus trimming grace period */}
          <div className="md:col-span-2 border-t border-slate-100 pt-6 space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-2">مدة مهلة التعديل للمراقبين (بالساعات)</label>
              <div className="flex items-center gap-4">
                <input
                  type="number"
                  min="1"
                  value={settings.trim_hours_duration ?? 6}
                  onChange={(e) => setSettings({ ...settings, trim_hours_duration: parseInt(e.target.value) || 6 })}
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none"
                />
                <span className="text-slate-500 font-medium">ساعة</span>
              </div>
              <p className="text-xs text-slate-400 mt-2">الوقت المتاح للمراقبين لتخفيض ساعاتهم الزائدة بأنفسهم قبل الحذف التلقائي.</p>
            </div>

            <div className="pt-2">
              {settings.trim_hours_deadline ? (
                <div className="bg-amber-50 border border-amber-200 p-4 rounded-2xl space-y-3">
                  <div className="flex items-center gap-3 text-amber-800">
                    <AlertCircle size={20} className="shrink-0" />
                    <div>
                      <p className="font-bold text-sm">مهلة تقليص الساعات الزائدة نشطة حالياً</p>
                      <p className="text-xs mt-0.5 font-semibold text-slate-700">{timeLeft}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleCancelTrimmingGracePeriod}
                    className="w-full bg-rose-600 hover:bg-rose-700 text-white py-2 px-4 rounded-xl font-bold text-xs transition-colors"
                  >
                    إلغاء مهلة التقليص الحالية
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleStartTrimmingGracePeriod}
                  className="w-full bg-amber-500 hover:bg-amber-600 text-white py-3.5 px-4 rounded-2xl font-bold text-sm transition-colors flex items-center justify-center gap-2 shadow-sm"
                >
                  <span>⚠️ بدء مهلة تقليص الساعات الفائضة</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {message && (
          <div className={`p-4 rounded-2xl flex items-center gap-3 text-sm ${message.type === 'success' ? 'bg-emerald-50 text-emerald-600' : 'bg-red-50 text-red-600'}`}>
            {message.type === 'success' ? <CheckCircle size={18} /> : <AlertCircle size={18} />}
            <span>{message.text}</span>
          </div>
        )}

        <button
          onClick={handleSave}
          disabled={saving}
          className="w-full bg-indigo-600 text-white py-4 rounded-2xl font-bold hover:bg-indigo-700 transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
        >
          {saving ? <Loader2 className="animate-spin" size={20} /> : <Save size={20} />}
          <span>حفظ الإعدادات</span>
        </button>
      </div>

      </>
  )}

      {/* TAB 3: Vice Dean Settings (Super Admin & Vice Dean Only) */}
      {currentTab === 'vice_dean' && canManageViceDeanSettings && (
        <div className="max-w-3xl space-y-6">
          <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 sm:p-8 space-y-8">
            <div className="flex items-center gap-4">
              <div className="p-3 bg-emerald-50 text-emerald-600 rounded-xl shadow-sm shrink-0">
                <Award size={24} />
              </div>
              <div>
                <h2 className="text-xl sm:text-2xl font-bold text-slate-900">صلاحيات نائب العميد للشؤون الإدارية</h2>
                <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                  تحديد ساعات المراقبة حسب الرتبة، سعة إشراف الهيئة التدريسية (N)، وسياسة التوزيع المتوازن الأسبوعي
                </p>
              </div>
            </div>

            {/* Two-Column Rank Required Hours Table */}
            <div className="space-y-5">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">جدول ساعات المراقبة المطلوبة حسب الرتبة</h3>
                <p className="text-xs text-slate-500 mt-1">
                  تُطبَّق هذه الساعات تلقائياً وفورياً على جميع أعضاء كل رتبة ما لم يُحدَّد للمستخدم عدد ساعات يدوي مخصص في صفحة إدارة المراقبين.
                </p>
              </div>

              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                {/* Table Header */}
                <div className="grid grid-cols-12 bg-slate-100 px-4 py-3 text-xs font-extrabold text-slate-700 border-b border-slate-200">
                  <div className="col-span-8">الرتبة الأكاديمية / الفنية</div>
                  <div className="col-span-4 text-center">عدد الساعات</div>
                </div>

                {/* Top Section: Technical Staff */}
                <div className="bg-indigo-50/70 px-4 py-2.5 border-b border-slate-200">
                  <span className="text-xs font-extrabold text-indigo-900">أعضاء الهيئة الفنية (أمين قاعة)</span>
                </div>
                <div className="divide-y divide-slate-100">
                  {TECHNICAL_RANKS.map((rank) => (
                    <div key={rank} className="grid grid-cols-12 items-center px-4 py-3 gap-3 bg-white">
                      <div className="col-span-8 text-sm font-bold text-slate-800">{rank}</div>
                      <div className="col-span-4 flex items-center justify-center gap-2">
                        <input
                          type="number"
                          min="1"
                          step="0.5"
                          value={settings.rank_required_hours?.[rank] ?? settings.default_required_hours ?? 16}
                          onChange={(e) => handleRankHoursChange(rank, e.target.value)}
                          className="w-24 px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-center font-bold text-slate-900 focus:ring-2 focus:ring-emerald-500 outline-none"
                        />
                        <span className="text-xs text-slate-500 font-medium hidden sm:inline">ساعة</span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Bottom Section: Faculty Members */}
                <div className="bg-emerald-50/80 px-4 py-2.5 border-y border-slate-200">
                  <span className="text-xs font-extrabold text-emerald-900">أعضاء الهيئة التدريسية (مشرف قاعة)</span>
                </div>
                <div className="divide-y divide-slate-100">
                  {FACULTY_RANKS.map((rank) => (
                    <div key={rank} className="grid grid-cols-12 items-center px-4 py-3 gap-3 bg-white">
                      <div className="col-span-8 text-sm font-bold text-slate-800">{rank}</div>
                      <div className="col-span-4 flex items-center justify-center gap-2">
                        <input
                          type="number"
                          min="1"
                          step="0.5"
                          value={settings.rank_required_hours?.[rank] ?? settings.default_required_hours ?? 16}
                          onChange={(e) => handleRankHoursChange(rank, e.target.value)}
                          className="w-24 px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-center font-bold text-slate-900 focus:ring-2 focus:ring-emerald-500 outline-none"
                        />
                        <span className="text-xs text-slate-500 font-medium hidden sm:inline">ساعة</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Dynamic N: Max Rooms Per Faculty Supervisor */}
            <div className="border-t border-slate-100 pt-6 space-y-3">
              <div className="flex items-start gap-3">
                <div className="p-2.5 bg-blue-50 text-blue-600 rounded-xl shrink-0">
                  <Building2 size={20} />
                </div>
                <div className="space-y-1 flex-1 min-w-0">
                  <label className="block text-sm sm:text-base font-extrabold text-slate-900">
                    الحد الأقصى لعدد القاعات التي يشرف عليها عضو الهيئة التدريسية الواحد (N)
                  </label>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    يوزّع النظام المشرفين تلقائياً داخل كل نطاق مكاني معزول على حدة (المراسم وحدها، الأبهاء والأقبية معاً، القاعات وحدها، التوسعات وحدها) مع موازنة الباقي بين المشرفين (مثال عند N=3: توزيع 6→3+3، 5→3+2، 4→2+2، 7→3+2+2)، وتكون القاعة الأولى في كل مجموعة هي القاعة الرئيسية للتواجد الدائم فيها.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-4 bg-slate-50 p-4 rounded-2xl border border-slate-100">
                <input
                  type="number"
                  min="1"
                  max="50"
                  value={settings.faculty_rooms_per_supervisor ?? DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR}
                  onChange={(e) => {
                    const val = parseInt(e.target.value, 10);
                    setSettings({
                      ...settings,
                      faculty_rooms_per_supervisor: isNaN(val) ? 1 : Math.max(1, Math.min(50, val)),
                    });
                  }}
                  className="w-32 px-4 py-3 bg-white border border-slate-200 rounded-2xl text-center text-lg font-black text-slate-900 focus:ring-2 focus:ring-emerald-500 outline-none"
                />
                <span className="text-sm font-bold text-slate-700">قاعات لكل مشرف ضمن النطاق المكاني الواحد</span>
              </div>
            </div>

            {/* Independent Weekly Balance Distribution Switches */}
            <div className="border-t border-slate-100 pt-6 space-y-4">
              <div className="flex items-start gap-3">
                <div className="p-2.5 bg-amber-50 text-amber-600 rounded-xl shrink-0">
                  <Scale size={20} />
                </div>
                <div className="space-y-1">
                  <h3 className="text-sm sm:text-base font-extrabold text-slate-900">التوزيع المتوازن على أسابيع البرنامج الامتحاني</h3>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    تحسب الأسابيع الإدارية من الأحد إلى الخميس ابتداءً من تاريخ بداية الامتحانات، بسقف تراكمي: الأسبوع 1 (25%)، الأسبوع 2 (50%)، الأسبوع 3 (75%)، الأسبوع 4 فأكثر (100%). عند التفعيل يُسمح بفترة واحدة تعبر السقف، ثم يُرجى من العضو إكمال حجوزاته في الأسبوع التالي.
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between gap-4 p-4 bg-slate-50 rounded-2xl border border-slate-100">
                  <div className="min-w-0">
                    <h4 className="font-bold text-slate-900 text-sm">التوزيع المتوازن لأعضاء الهيئة التدريسية</h4>
                    <p className="text-xs text-slate-500 mt-0.5">تطبيق سقف الساعات التراكمي الأسبوعي على عضو هيئة تدريسية (مشرف قاعة)</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSettings({ ...settings, faculty_weekly_balance_enabled: !settings.faculty_weekly_balance_enabled })}
                    className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full transition-colors focus:outline-none ${
                      settings.faculty_weekly_balance_enabled ? 'bg-emerald-600' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-6 w-6 transform rounded-full bg-white transition-transform ${
                        settings.faculty_weekly_balance_enabled ? '-translate-x-7' : '-translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-4 p-4 bg-slate-50 rounded-2xl border border-slate-100">
                  <div className="min-w-0">
                    <h4 className="font-bold text-slate-900 text-sm">التوزيع المتوازن لأعضاء الهيئة الفنية</h4>
                    <p className="text-xs text-slate-500 mt-0.5">تطبيق سقف الساعات التراكمي الأسبوعي على عضو هيئة فنية (أمين قاعة)</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSettings({ ...settings, technical_weekly_balance_enabled: !settings.technical_weekly_balance_enabled })}
                    className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full transition-colors focus:outline-none ${
                      settings.technical_weekly_balance_enabled ? 'bg-emerald-600' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-6 w-6 transform rounded-full bg-white transition-transform ${
                        settings.technical_weekly_balance_enabled ? '-translate-x-7' : '-translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>
            </div>

            {message && (
              <div className={`p-4 rounded-2xl flex items-center gap-3 text-sm ${message.type === 'success' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-600'}`}>
                {message.type === 'success' ? <CheckCircle size={18} className="shrink-0" /> : <AlertCircle size={18} className="shrink-0" />}
                <span>{message.text}</span>
              </div>
            )}

            <button
              type="button"
              onClick={handleSaveViceDeanSettings}
              disabled={saving}
              className="w-full bg-emerald-600 text-white py-4 rounded-2xl font-bold hover:bg-emerald-700 transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {saving ? <Loader2 className="animate-spin" size={20} /> : <Save size={20} />}
              <span>حفظ صلاحيات النائب الإداري ومزامنة سعة المشرفين</span>
            </button>
          </div>

          {/* Vice Dean: Roles & Security Passwords Section */}
          {isViceDean && !isTopLevel && (
            <div className="space-y-5">
              <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 sm:p-8 space-y-6">
                <div className="flex items-center gap-4">
                  <div className="p-3 bg-indigo-50 text-indigo-600 rounded-xl shadow-sm shrink-0">
                    <Lock size={22} />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-slate-900">تحديد الأدوار وكلمات المرور الأمنية</h2>
                    <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                      ضبط كود إنشاء الحسابات الجديدة وكلمة سر العمليات الحساسة للموظفين والمشرفين
                    </p>
                  </div>
                </div>

                <div className="space-y-5">
                  <div>
                    <label className="block text-sm font-bold text-slate-700 mb-2">كود إنشاء الحسابات الجديدة</label>
                    <div className="relative">
                      <Lock size={18} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        placeholder="أدخل كود إنشاء الحسابات الجديدة..."
                        value={settings.security_code || ''}
                        onChange={(e) => setSettings({ ...settings, security_code: e.target.value })}
                        className="w-full pr-12 pl-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none font-sans font-medium text-slate-900"
                      />
                    </div>
                  </div>

                  <div className="border-t border-slate-100 pt-5">
                    <label className="block text-sm font-bold text-slate-700 mb-2">كلمة السر للعمليات الحساسة للموظفين والمشرفين</label>
                    <div className="relative">
                      <Shield size={18} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        placeholder="أدخل كلمة المرور الموحدة للعمليات الحساسة..."
                        value={settings.reset_password}
                        onChange={(e) => setSettings({ ...settings, reset_password: e.target.value })}
                        className="w-full pr-12 pl-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none font-medium text-slate-900"
                      />
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleSaveSecurityPasswords}
                  disabled={saving}
                  className="w-full bg-indigo-600 text-white py-3.5 rounded-2xl font-bold hover:bg-indigo-700 transition-colors flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
                >
                  {saving ? <Loader2 className="animate-spin" size={20} /> : <Save size={20} />}
                  <span>حفظ كلمات المرور الأمنية</span>
                </button>
              </div>

              {/* Collapsed Accordion: Manage Observer Admins */}
              <AccordionSection
                title="إدارة مشرفي المراقبين"
                subtitle="ترقية المراقبين أو سحب صلاحيات مشرفي المراقبين (الحد الأقصى: 5)"
                icon={<Shield size={22} />}
                iconBgClass="bg-indigo-50 text-indigo-600"
                badge={`${admins.length} / 5`}
                isOpen={Boolean(openAccordions.vd_admins)}
                onToggle={() => toggleAccordion('vd_admins')}
              >
                <div className="space-y-3">
                  <h3 className="font-bold text-slate-900 text-sm">ترقية مراقب إلى مشرف المراقبين</h3>
                  <div className="flex flex-col sm:flex-row gap-3">
                    <select
                      className="flex-1 px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none"
                      onChange={(e) => {
                        if (e.target.value) {
                          handlePromoteToAdmin(e.target.value);
                          e.target.value = '';
                        }
                      }}
                      defaultValue=""
                      disabled={saving || loadingAdmins}
                    >
                      <option value="" disabled>اختر مراقباً لترقيته...</option>
                      {activeStudents.map(student => (
                        <option key={student.uid} value={student.uid}>{student.name} ({student.email})</option>
                      ))}
                    </select>
                    <div className="px-4 py-3 bg-indigo-50 text-indigo-600 rounded-2xl font-bold flex items-center justify-center gap-2 shrink-0">
                      <UserPlus size={20} />
                      <span>{admins.length} / 5</span>
                    </div>
                  </div>
                </div>

                <div className="border-t border-slate-100 pt-4">
                  <h3 className="font-bold text-slate-900 text-sm mb-3">مشرفو المراقبين الحاليون</h3>
                  <div className="space-y-3">
                    {admins.length === 0 ? (
                      <p className="text-xs text-slate-400 text-center py-3 font-medium">لا يوجد مشرفو مراقبين حالياً.</p>
                    ) : (
                      admins.map(admin => (
                        <div key={admin.uid} className="flex items-center justify-between gap-3 p-4 bg-slate-50 rounded-2xl">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-10 h-10 rounded-full bg-white flex items-center justify-center text-indigo-600 font-bold border border-slate-100 shrink-0">
                              {admin.name?.charAt(0) || 'A'}
                            </div>
                            <div className="min-w-0">
                              <p className="font-bold text-slate-900 text-sm truncate">{admin.name}</p>
                              <p className="text-xs text-slate-500 truncate">{admin.email}</p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDemoteToStudent(admin.uid)}
                            className="p-2 text-rose-600 hover:bg-rose-50 rounded-xl transition-colors shrink-0"
                            title="سحب الصلاحية وتحويل لمراقب"
                          >
                            <UserMinus size={20} />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </AccordionSection>

              {/* Collapsed Accordion: Manage Exam Officers */}
              <AccordionSection
                title="إدارة موظفي الامتحانات"
                subtitle="ترقية المراقبين إلى موظفي امتحانات لتسهيل رفع القاعات والنتائج"
                icon={<Users size={22} />}
                iconBgClass="bg-purple-50 text-purple-600"
                badge={`${examOfficers.length}`}
                isOpen={Boolean(openAccordions.vd_officers)}
                onToggle={() => toggleAccordion('vd_officers')}
              >
                <div className="space-y-3">
                  <h3 className="font-bold text-slate-900 text-sm">ترقية مراقب إلى موظف امتحانات</h3>
                  <select
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-purple-500 outline-none"
                    onChange={(e) => {
                      if (e.target.value) {
                        handlePromoteToOfficer(e.target.value);
                        e.target.value = '';
                      }
                    }}
                    defaultValue=""
                    disabled={saving || loadingAdmins}
                  >
                    <option value="" disabled>اختر مراقباً لترقيته...</option>
                    {activeStudents.map(student => (
                      <option key={student.uid} value={student.uid}>{student.name} ({student.email})</option>
                    ))}
                  </select>
                </div>

                <div className="border-t border-slate-100 pt-4">
                  <h3 className="font-bold text-slate-900 text-sm mb-3">موظفو الامتحانات الحاليون</h3>
                  <div className="space-y-3">
                    {examOfficers.length === 0 ? (
                      <p className="text-xs text-slate-400 text-center py-3 font-medium">لا يوجد موظفو امتحانات حالياً.</p>
                    ) : (
                      examOfficers.map(officer => (
                        <div key={officer.uid} className="flex items-center justify-between gap-3 p-4 bg-slate-50 rounded-2xl">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-10 h-10 rounded-full bg-white flex items-center justify-center text-purple-600 font-bold border border-slate-100 shrink-0">
                              {officer.name?.charAt(0) || 'O'}
                            </div>
                            <div className="min-w-0">
                              <p className="font-bold text-slate-900 text-sm truncate">{officer.name}</p>
                              <p className="text-xs text-slate-500 truncate">{officer.email}</p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDemoteToStudent(officer.uid)}
                            className="p-2 text-rose-600 hover:bg-rose-50 rounded-xl transition-colors shrink-0"
                            title="سحب الصلاحية وتحويل لمراقب"
                          >
                            <UserMinus size={20} />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </AccordionSection>
            </div>
          )}
        </div>
      )}
</div>
);
}
