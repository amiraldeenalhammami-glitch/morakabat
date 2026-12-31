import React, { useEffect, useState } from 'react';
import { collection, onSnapshot, query, where, doc, updateDoc, getDoc, deleteDoc, addDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { UserProfile, Booking, AppSettings, ExamSlot } from '../types';
import { handleFirestoreError, OperationType } from '../utils/errorHandlers';
import { Search, Mail, Phone, IdCard, Clock, Loader2, Edit2, Download, Trash2, ChevronDown, CheckCircle2, XCircle, MessageSquare, Save, Image as ImageIcon, Check, X } from 'lucide-react';
import SecurityConfirmModal from '../components/SecurityConfirmModal';
import NoteInputWithModal from '../components/NoteInputWithModal';
import { SlotRoomsConfig } from '../types';
import { extractRoomConfig, syncSlotSecurityData } from '../utils/observerRoomSecurity';
import {
  CANONICAL_OBSERVER_TYPES,
  getEffectiveRequiredHours,
  getObserverTypeDisplayLabel,
  getRanksForObserverType,
  getRequiredHoursSource,
  isSuperAdminUser,
  needsObserverRank,
  normalizeObserverType,
} from '../utils/observerRanks';
import { exportToExcel, ExcelRowInput } from '../utils/excelExport';

// Admin Note Input Component for better state management
const AdminNoteInput = ({ 
  initialValue, 
  onSave 
}: { 
  initialValue: string, 
  onSave: (val: string) => void 
}) => {
  return (
    <NoteInputWithModal
      initialValue={initialValue}
      onSave={onSave}
      placeholder="ملاحظة للمراقب..."
      label="ملاحظة الإدارة على المراقب"
      rows={2}
      iconOnly={true}
    />
  );
};

export default function AdminStudents() {
  const { user, profile, isSuperAdmin, isDean, isViceDean } = useAuth();
  const canManageObserverAdmins = isSuperAdmin || isDean || isViceDean;
  const [students, setStudents] = useState<UserProfile[]>([]);
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [slots, setSlots] = useState<ExamSlot[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [editingHours, setEditingHours] = useState<{ uid: string, hours: number, mode: 'default' | 'manual' } | null>(null);
  const [globalSettings, setGlobalSettings] = useState<AppSettings | null>(null);
  const [expandedStudent, setExpandedStudent] = useState<string | null>(null);
  const [updatingBooking, setUpdatingBooking] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'active' | 'pending' | 'frozen'>('active');
  const [updatingStatus, setUpdatingStatus] = useState<string | null>(null);
  const [deleteConfirmStudent, setDeleteConfirmStudent] = useState<string | null>(null);

  // Group notes states
  const [activeNote, setActiveNote] = useState('');
  const [frozenNote, setFrozenNote] = useState('');
  const [pendingNote, setPendingNote] = useState('');
  const [isSavingActive, setIsSavingActive] = useState(false);
  const [isSavingFrozen, setIsSavingFrozen] = useState(false);
  const [isSavingPending, setIsSavingPending] = useState(false);

  // Security code confirmation states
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

  useEffect(() => {
    if (!user?.uid) return;

    // Listen to group_notes in real-time
    const unsubscribeGroupNotes = onSnapshot(collection(db, 'group_notes'), (snapshot) => {
      snapshot.docs.forEach((doc) => {
        const id = doc.id;
        const data = doc.data();
        if (id === 'active') {
          setActiveNote(data.content || '');
        } else if (id === 'frozen') {
          setFrozenNote(data.content || '');
        } else if (id === 'pending') {
          setPendingNote(data.content || '');
        }
      });
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'group_notes');
    });

    return () => unsubscribeGroupNotes();
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) return;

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
          rank_required_hours: data.rank_required_hours,
          faculty_rooms_per_supervisor: data.faculty_rooms_per_supervisor,
          faculty_weekly_balance_enabled: data.faculty_weekly_balance_enabled,
          technical_weekly_balance_enabled: data.technical_weekly_balance_enabled,
        });
      }
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'settings/global');
    });

    return () => unsubscribeSettings();
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) return;

    const unsubscribeStudents = onSnapshot(query(collection(db, 'users')), (snapshot) => {
      const users = snapshot.docs.map(doc => ({ uid: doc.id, ...doc.data() } as UserProfile));
      setAllUsers(users);
      setStudents(users.filter(u => u.role === 'student' && !isSuperAdminUser(u)));
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'users');
    });

    const unsubscribeBookings = onSnapshot(collection(db, 'bookings'), (snapshot) => {
      setBookings(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Booking)));
      setLoading(false);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'bookings');
    });

    const unsubscribeSlots = onSnapshot(collection(db, 'exam_slots'), (snapshot) => {
      setSlots(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as ExamSlot)));
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'exam_slots');
    });

    return () => {
      unsubscribeStudents();
      unsubscribeBookings();
      unsubscribeSlots();
    };
  }, [user?.uid]);

  const studentIds = new Set(students.map(s => s.uid));
  const activeBookings = bookings.filter(b => {
    const slot = slots.find(s => s.id === b.slot_id);
    return slot && !slot.isDeleted;
  });
  const studentBookings = activeBookings.filter(b => studentIds.has(b.student_id));

  const handleDownloadCSV = async () => {
    const sortedStudents = [...students].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    let totalCompleted = 0;
    let totalRequired = 0;

    const rows: ExcelRowInput[] = sortedStudents.map((s) => {
      const hours = activeBookings
        .filter((b) => b.student_id === s.uid)
        .reduce((acc, curr) => acc + Math.abs(Number(curr.booked_hours || 0)), 0);
      const required = getEffectiveRequiredHours(s, globalSettings);
      totalCompleted += hours;
      totalRequired += required;
      return {
        kind: 'data',
        values: {
          name: s.name,
          university_id: s.university_id || '-',
          department: s.department || '-',
          observer_type: getObserverTypeDisplayLabel(s.observer_type),
          observer_rank: s.observer_rank || '-',
          email: s.email,
          phone: s.phone || '-',
          completed_hours: hours,
          required_hours: required,
        },
      };
    });

    if (sortedStudents.length > 0) {
      rows.push({
        kind: 'total',
        values: {
          name: `الإجمالي (${sortedStudents.length} مراقب)`,
          university_id: '',
          department: '',
          observer_type: '',
          observer_rank: '',
          email: '',
          phone: '',
          completed_hours: totalCompleted,
          required_hours: totalRequired,
        },
      });
    }

    await exportToExcel({
      fileName: 'البيانات_الشاملة_للمراقبين',
      sheetName: 'البيانات الشاملة',
      title: 'البيانات الشاملة للمراقبين وأعضاء الهيئتين الفنية والتدريسية',
      summaryText: `إجمالي المراقبين: ${sortedStudents.length}   |   إجمالي الساعات المنجزة: ${totalCompleted} ساعة   |   إجمالي الساعات المطلوبة: ${totalRequired} ساعة`,
      theme: 'navy',
      columns: [
        { header: 'الاسم', key: 'name', align: 'right', minWidth: 24, maxWidth: 38 },
        { header: 'الرقم الجامعي', key: 'university_id', align: 'center', minWidth: 16 },
        { header: 'القسم', key: 'department', align: 'right', minWidth: 18 },
        { header: 'الصفة', key: 'observer_type', align: 'center', minWidth: 26, isStatus: true },
        { header: 'الرتبة', key: 'observer_rank', align: 'center', minWidth: 18 },
        { header: 'البريد الإلكتروني', key: 'email', align: 'left', minWidth: 26 },
        { header: 'الهاتف', key: 'phone', align: 'center', minWidth: 15 },
        { header: 'الساعات المنجزة', key: 'completed_hours', align: 'center', minWidth: 16, numFmt: '0' },
        { header: 'الساعات المطلوبة', key: 'required_hours', align: 'center', minWidth: 16, numFmt: '0' },
      ],
      rows,
    });
  };

  const handleDownloadAttendanceReport = async () => {
    const sortedStudents = [...students].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    let sumRequired = 0;
    let sumBooked = 0;
    let sumAttended = 0;

    const rows: ExcelRowInput[] = sortedStudents.map((s) => {
      const statusType = getObserverTypeDisplayLabel(s.observer_type);
      const userBookings = activeBookings.filter((b) => b.student_id === s.uid);
      const bookedHours = userBookings.reduce((sum, b) => sum + Math.abs(Number(b.booked_hours || 0)), 0);
      const attendedBookings = userBookings.filter((b) => b.attendance_status === 'present');
      const attendedHours = attendedBookings.reduce((sum, b) => sum + Math.abs(Number(b.booked_hours || 0)), 0);
      const requiredHours = getEffectiveRequiredHours(s, globalSettings);
      const achievementRate = requiredHours > 0 ? `${Math.round((attendedHours / requiredHours) * 100)}%` : '0%';

      sumRequired += requiredHours;
      sumBooked += bookedHours;
      sumAttended += attendedHours;

      return {
        kind: 'data',
        values: {
          name: s.name,
          observer_type: statusType,
          observer_rank: s.observer_rank || '-',
          department: s.department || '-',
          email: s.email,
          phone: s.phone || '-',
          required_hours: requiredHours,
          booked_hours: bookedHours,
          attended_hours: attendedHours,
          achievement_rate: achievementRate,
        },
      };
    });

    const overallRate = sumRequired > 0 ? `${Math.round((sumAttended / sumRequired) * 100)}%` : '0%';

    if (sortedStudents.length > 0) {
      rows.push({
        kind: 'total',
        values: {
          name: `الإجمالي (${sortedStudents.length} مراقب)`,
          observer_type: '',
          observer_rank: '',
          department: '',
          email: '',
          phone: '',
          required_hours: sumRequired,
          booked_hours: sumBooked,
          attended_hours: sumAttended,
          achievement_rate: overallRate,
        },
      });
    }

    await exportToExcel({
      fileName: 'تقرير_المراقبات_والحضور',
      sheetName: 'تقرير المراقبات',
      title: 'تقرير المراقبات والحضور الفعلي',
      summaryText: `إجمالي المراقبين: ${sortedStudents.length}   |   المطلوب: ${sumRequired} ساعة   |   المحجوز: ${sumBooked} ساعة   |   الحضور الفعلي: ${sumAttended} ساعة   |   الإنجاز العام: ${overallRate}`,
      theme: 'emerald',
      columns: [
        { header: 'اسم المراقب', key: 'name', align: 'right', minWidth: 24, maxWidth: 38 },
        { header: 'الصفة', key: 'observer_type', align: 'center', minWidth: 26, isStatus: true },
        { header: 'الرتبة', key: 'observer_rank', align: 'center', minWidth: 18 },
        { header: 'القسم', key: 'department', align: 'right', minWidth: 18 },
        { header: 'البريد الإلكتروني', key: 'email', align: 'left', minWidth: 26 },
        { header: 'رقم الهاتف', key: 'phone', align: 'center', minWidth: 15 },
        { header: 'الساعات المطلوبة منه', key: 'required_hours', align: 'center', minWidth: 18, numFmt: '0' },
        { header: 'الساعات التي حجزها ضمن البرنامج', key: 'booked_hours', align: 'center', minWidth: 22, numFmt: '0' },
        { header: 'الساعات التي سجل حضور فيها بالفعل', key: 'attended_hours', align: 'center', minWidth: 22, numFmt: '0' },
        { header: 'نسبة الإنجاز', key: 'achievement_rate', align: 'center', minWidth: 14, isStatus: true },
      ],
      rows,
    });
  };

  const handleDeleteStudent = async (uid: string) => {
    try {
      await deleteDoc(doc(db, 'users', uid));
      // Also delete their bookings and resync affected slots
      const studentBookings = bookings.filter(b => b.student_id === uid);
      const affectedSlotIds = Array.from(new Set(studentBookings.map(b => b.slot_id)));
      for (const b of studentBookings) {
        await deleteDoc(doc(db, 'bookings', b.id));
      }
      for (const slotId of affectedSlotIds) {
        const slot = slots.find(s => s.id === slotId);
        if (!slot || slot.isDeleted) continue;
        try {
          const roomSnap = await getDoc(doc(db, 'slot_rooms', slotId));
          const roomConfig = roomSnap.exists() ? (roomSnap.data() as SlotRoomsConfig) : extractRoomConfig(slot);
          const remaining = bookings.filter(b => b.slot_id === slotId && b.student_id !== uid);
          await syncSlotSecurityData({
            slotId,
            slot,
            roomConfig,
            slotBookings: remaining,
            settings: globalSettings,
            stripLegacyFromExamSlot: false,
          });
        } catch (syncErr) {
          console.warn('Could not resync slot after student delete:', syncErr);
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `users/${uid}`);
    }
  };

  const handleSetAttendanceStatus = async (bookingId: string, status: 'present' | 'absent' | 'pending') => {
    setUpdatingBooking(bookingId);
    try {
      await updateDoc(doc(db, 'bookings', bookingId), {
        attendance_status: status,
        attended: status === 'present'
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `bookings/${bookingId}`);
    } finally {
      setUpdatingBooking(null);
    }
  };

  const handleUpdateNotes = async (bookingId: string, notes: string) => {
    try {
      await updateDoc(doc(db, 'bookings', bookingId), {
        admin_notes: notes
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `bookings/${bookingId}`);
    }
  };

  const handleUpdateHours = async () => {
    if (!editingHours) return;
    try {
      await updateDoc(doc(db, 'users', editingHours.uid), {
        required_hours: editingHours.hours,
        required_hours_mode: editingHours.mode
      });
      setEditingHours(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${editingHours.uid}`);
    }
  };

  const handleActivateStudent = async (student: UserProfile) => {
    if (student.requested_role === 'admin' && !canManageObserverAdmins) {
      alert('صلاحية الموافقة على طلبات مشرفي المراقبين مخصصة للسوبر أدمن والعميد ونائب العميد فقط.');
      return;
    }

    if (student.requested_role === 'admin') {
      const currentAdmins = allUsers.filter(u => u.role === 'admin' && !isSuperAdminUser(u)).length;
      if (currentAdmins >= 5) {
        alert('لا يمكن تجاوز الحد الأقصى وهو 5 مشرفي مراقبين');
        return;
      }
    }

    setUpdatingStatus(student.uid);
    try {
      await updateDoc(doc(db, 'users', student.uid), {
        status: 'active',
        role: student.requested_role === 'admin' ? 'admin' : 'student'
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${student.uid}`);
    } finally {
      setUpdatingStatus(null);
    }
  };

  const handleBulkActivatePending = async () => {
    const pendingList = students.filter(s => s.status === 'pending' || !s.status);
    if (pendingList.length === 0) {
      alert('لا توجد طلبات معلقة لتفعيلها.');
      return;
    }

    const finalToActivate = pendingList.filter(student => {
      if (student.requested_role === 'admin' && !canManageObserverAdmins) {
        return false;
      }
      return true;
    });

    if (finalToActivate.length === 0) {
      alert('لا توجد طلبات معلقة يمكنك تفعيلها (طلبات مشرفي المراقبين تتطلب السوبر أدمن أو العميد أو نائب العميد).');
      return;
    }

    const adminsToApprove = finalToActivate.filter(s => s.requested_role === 'admin');
    if (adminsToApprove.length > 0) {
      const currentAdminsCount = allUsers.filter(u => u.role === 'admin' && !isSuperAdminUser(u)).length;
      if (currentAdminsCount + adminsToApprove.length > 5) {
        alert('لا يمكن تجاوز الحد الأقصى وهو 5 مشرفي مراقبين. يرجى تفعيل الطلبات يدوياً.');
        return;
      }
    }

    setUpdatingStatus('bulk_activating');
    try {
      const promises = finalToActivate.map(student => 
        updateDoc(doc(db, 'users', student.uid), {
          status: 'active',
          role: student.requested_role === 'admin' ? 'admin' : 'student'
        }).catch(err => {
          handleFirestoreError(err, OperationType.UPDATE, `users/${student.uid}`);
        })
      );

      await Promise.all(promises);
      alert(`تم تفعيل جميع طلبات المراقبين بنجاح (إجمالي: ${finalToActivate.length} حساب).`);
    } catch (err) {
      console.error('Error in bulk activation:', err);
    } finally {
      setUpdatingStatus(null);
    }
  };

  const handleFreezeStudent = async (uid: string) => {
    setUpdatingStatus(uid);
    try {
      await updateDoc(doc(db, 'users', uid), {
        status: 'frozen'
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    } finally {
      setUpdatingStatus(null);
    }
  };

  const handleUpdateAdminNote = async (uid: string, note: string) => {
    try {
      await updateDoc(doc(db, 'users', uid), {
        admin_note: note
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    }
  };

  const handleUpdateObserverType = async (uid: string, type: string) => {
    try {
      const canonical = normalizeObserverType(type);
      const targetUser = students.find(s => s.uid === uid);
      const validRanks = getRanksForObserverType(canonical);
      const preservedRank = targetUser?.observer_rank && validRanks.includes(targetUser.observer_rank)
        ? targetUser.observer_rank
        : '';

      await updateDoc(doc(db, 'users', uid), {
        observer_type: canonical,
        observer_rank: preservedRank,
      });
      const userBookings = bookings.filter(b => b.student_id === uid);
      const affectedSlotIds = Array.from(new Set(userBookings.map(b => b.slot_id)));
      for (const b of userBookings) {
        await updateDoc(doc(db, 'bookings', b.id), {
          observer_type: canonical,
          observer_rank: preservedRank,
        });
      }
      // Recompute server-gated room assignments and supervisor capacities
      for (const slotId of affectedSlotIds) {
        const slot = slots.find(s => s.id === slotId);
        if (!slot || slot.isDeleted) continue;
        try {
          const roomSnap = await getDoc(doc(db, 'slot_rooms', slotId));
          const roomConfig = roomSnap.exists() ? (roomSnap.data() as SlotRoomsConfig) : extractRoomConfig(slot);
          const updatedSlotBookings = bookings
            .filter(b => b.slot_id === slotId)
            .map(b => (b.student_id === uid ? { ...b, observer_type: canonical as any, observer_rank: preservedRank } : b));
          await syncSlotSecurityData({
            slotId,
            slot,
            roomConfig,
            slotBookings: updatedSlotBookings,
            settings: globalSettings,
            stripLegacyFromExamSlot: false,
          });
        } catch (syncErr) {
          console.warn('Could not resync slot after observer_type change:', syncErr);
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    }
  };

  const handleUpdateObserverRank = async (uid: string, rank: string) => {
    try {
      await updateDoc(doc(db, 'users', uid), {
        observer_rank: rank,
      });
      const userBookings = bookings.filter(b => b.student_id === uid);
      for (const b of userBookings) {
        await updateDoc(doc(db, 'bookings', b.id), {
          observer_rank: rank,
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    }
  };

  const handleSaveGroupNote = async (status: 'active' | 'frozen' | 'pending', content: string) => {
    if (!profile) return;
    
    if (status === 'active') setIsSavingActive(true);
    if (status === 'frozen') setIsSavingFrozen(true);
    if (status === 'pending') setIsSavingPending(true);

    try {
      await setDoc(doc(db, 'group_notes', status), {
        content: content.trim(),
        admin_name: profile.name,
        admin_id: profile.uid,
        timestamp: serverTimestamp()
      });
      alert('تم حفظ الملاحظة الجماعية بنجاح');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `group_notes/${status}`);
    } finally {
      if (status === 'active') setIsSavingActive(false);
      if (status === 'frozen') setIsSavingFrozen(false);
      if (status === 'pending') setIsSavingPending(false);
    }
  };

  // Note: studentIds and studentBookings are defined at the top level of the component

  const filteredStudents = students.filter(s => {
    const matchesSearch = s.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
                         s.university_id?.includes(searchTerm);
    let matchesTab = false;
    if (activeTab === 'active') {
      matchesTab = s.status === 'active';
    } else if (activeTab === 'pending') {
      matchesTab = s.status === 'pending' || !s.status;
    } else if (activeTab === 'frozen') {
      matchesTab = s.status === 'frozen';
    }
    return matchesSearch && matchesTab;
  }).sort((a, b) => a.name.localeCompare(b.name, 'ar'));

  if (loading) {
    return <div className="flex items-center justify-center py-20"><Loader2 className="animate-spin text-indigo-600" size={40} /></div>;
  }

  return (
    <div className="space-y-8">
      <header className="flex justify-between items-center">
        <div>
          <h1 className="text-3xl font-bold text-slate-900">قائمة المراقبين</h1>
          <p className="text-slate-500 mt-1">عرض بيانات المراقبين ومتابعة ساعات المراقبة</p>
        </div>
        <div className="flex gap-3">
          <button
            onClick={handleDownloadAttendanceReport}
            className="bg-indigo-600 text-white px-6 py-3 rounded-2xl font-bold hover:bg-indigo-700 transition-colors flex items-center gap-2"
          >
            <Download size={20} />
            <span>تصدير تقرير المراقبات</span>
          </button>
          <button
            onClick={handleDownloadCSV}
            className="bg-emerald-600 text-white px-6 py-3 rounded-2xl font-bold hover:bg-emerald-700 transition-colors flex items-center gap-2"
          >
            <Download size={20} />
            <span>تصدير البيانات</span>
          </button>
        </div>
      </header>

      <div className="flex gap-4 border-b border-slate-200">
        <button
          onClick={() => setActiveTab('active')}
          className={`pb-4 px-2 font-bold transition-all relative ${activeTab === 'active' ? 'text-indigo-600' : 'text-slate-400 hover:text-slate-600'}`}
        >
          المراقبون النشطون
          {activeTab === 'active' && <div className="absolute bottom-0 left-0 right-0 h-1 bg-indigo-600 rounded-t-full" />}
        </button>
        <button
          onClick={() => setActiveTab('pending')}
          className={`pb-4 px-2 font-bold transition-all relative ${activeTab === 'pending' ? 'text-indigo-600' : 'text-slate-400 hover:text-slate-600'}`}
        >
          طلبات معلقة
          {students.filter(s => s.status === 'pending' || !s.status).length > 0 && (
            <span className="mr-2 bg-rose-500 text-white text-[10px] px-1.5 py-0.5 rounded-full">
              {students.filter(s => s.status === 'pending' || !s.status).length}
            </span>
          )}
          {activeTab === 'pending' && <div className="absolute bottom-0 left-0 right-0 h-1 bg-indigo-600 rounded-t-full" />}
        </button>
        <button
          onClick={() => setActiveTab('frozen')}
          className={`pb-4 px-2 font-bold transition-all relative ${activeTab === 'frozen' ? 'text-indigo-600' : 'text-slate-400 hover:text-slate-600'}`}
        >
          المراقبون المجمدون
          {students.filter(s => s.status === 'frozen').length > 0 && (
            <span className="mr-2 bg-amber-500 text-white text-[10px] px-1.5 py-0.5 rounded-full">
              {students.filter(s => s.status === 'frozen').length}
            </span>
          )}
          {activeTab === 'frozen' && <div className="absolute bottom-0 left-0 right-0 h-1 bg-indigo-600 rounded-t-full" />}
        </button>
      </div>

      <div className="flex flex-col md:flex-row gap-6 items-start md:items-end justify-between w-full">
        <div className="relative w-full md:max-w-md">
          <label className="block text-xs font-bold text-slate-500 mb-1 mr-2">البحث عن المراقبين</label>
          <div className="relative">
            <Search className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" size={20} />
            <input
              type="text"
              placeholder="بحث بالاسم أو الرقم الجامعي..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pr-12 pl-4 py-3 bg-white border border-slate-200 rounded-2xl shadow-sm focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
            />
          </div>
        </div>

        {activeTab === 'pending' && students.filter(s => s.status === 'pending' || !s.status).length > 0 && (
          <button
            onClick={() => requestSecurityConfirm(
              handleBulkActivatePending,
              'تفعيل كافة المراقبين المعلقين دفعة واحدة',
              `هل أنت متأكد من رغبتك في تفعيل كافة طلبات المراقبين المعلقة المتبقية في هذه القائمة دفعة واحدة؟ (إجمالي الطلبات: ${students.filter(s => s.status === 'pending' || !s.status).length})`
            )}
            disabled={updatingStatus !== null}
            className="w-full md:w-auto bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-3 rounded-2xl font-bold flex items-center justify-center gap-2 transition-all shadow-sm shadow-emerald-100 disabled:opacity-50 shrink-0"
          >
            {updatingStatus === 'bulk_activating' ? (
              <Loader2 size={18} className="animate-spin" />
            ) : (
              <CheckCircle2 size={18} />
            )}
            <span>تفعيل كافة المراقبين المعلقين ({students.filter(s => s.status === 'pending' || !s.status).length})</span>
          </button>
        )}
      </div>

      {/* Group Notes System */}
      <div className="bg-white p-6 rounded-3xl shadow-sm border border-slate-100 space-y-4">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <MessageSquare className="text-indigo-600" size={20} />
          <h2 className="text-sm font-bold text-slate-900">نظام الملاحظات الجماعية المخصصة (سريعة التحديث)</h2>
        </div>
        
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {/* Active Note */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="block text-[11px] font-bold text-emerald-600 bg-emerald-50 px-2.5 py-1 rounded-lg">ملاحظة المراقبين النشطين</label>
            </div>
            <NoteInputWithModal
              initialValue={activeNote}
              onSave={(val) => {
                setActiveNote(val);
                return handleSaveGroupNote('active', val);
              }}
              placeholder="اكتب ملاحظة للمراقبين النشطين..."
              label="ملاحظة جماعية للمراقبين النشطين"
              rows={2}
            />
          </div>

          {/* Frozen Note */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="block text-[11px] font-bold text-amber-600 bg-amber-50 px-2.5 py-1 rounded-lg">ملاحظة المراقبين المجمدين</label>
            </div>
            <NoteInputWithModal
              initialValue={frozenNote}
              onSave={(val) => {
                setFrozenNote(val);
                return handleSaveGroupNote('frozen', val);
              }}
              placeholder="اكتب ملاحظة للمراقبين المجمدين..."
              label="ملاحظة جماعية للمراقبين المجمدين"
              rows={2}
            />
          </div>

          {/* Pending Note */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="block text-[11px] font-bold text-rose-600 bg-rose-50 px-2.5 py-1 rounded-lg">ملاحظة المراقبين المعلقين</label>
            </div>
            <NoteInputWithModal
              initialValue={pendingNote}
              onSave={(val) => {
                setPendingNote(val);
                return handleSaveGroupNote('pending', val);
              }}
              placeholder="اكتب ملاحظة للمراقبين المعلقين..."
              label="ملاحظة جماعية للمراقبين المعلقين"
              rows={2}
            />
          </div>
        </div>
      </div>

      {/* Mobile Smart Cards View */}
      <div className="md:hidden space-y-3">
        {filteredStudents.map((student) => {
          const currentStudentBookings = studentBookings.filter(b => b.student_id === student.uid);
          const studentHours = currentStudentBookings.reduce((acc, curr) => acc + curr.booked_hours, 0);
          const required = getEffectiveRequiredHours(student, globalSettings);
          const hoursSource = getRequiredHoursSource(student, globalSettings);
          const canonicalType = normalizeObserverType(student.observer_type);
          const ranksList = getRanksForObserverType(canonicalType);
          const isExpanded = expandedStudent === student.uid;

          return (
            <div key={student.uid} className="bg-white rounded-2xl shadow-sm border border-slate-100 p-4 space-y-3.5">
              {/* Top: Avatar + Name + Email + Expand toggle */}
              <div className="flex items-start gap-3">
                <div className="w-11 h-11 rounded-full bg-indigo-50 flex items-center justify-center text-indigo-600 text-lg font-bold overflow-hidden border border-slate-100 shrink-0">
                  {student.profile_image_url ? (
                    <img src={student.profile_image_url} alt="" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                  ) : (
                    student.avatar_emoji || student.name.charAt(0)
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-bold text-slate-900 text-sm break-words leading-snug">{student.name}</span>
                    {student.status === 'pending' && student.requested_role === 'admin' && (
                      <span className="bg-indigo-100 text-indigo-700 text-[10px] px-1.5 py-0.5 rounded-full font-bold">طلب مشرف المراقبين</span>
                    )}
                    {student.status === 'pending' && student.requested_role === 'student' && (
                      <span className="bg-emerald-100 text-emerald-700 text-[10px] px-1.5 py-0.5 rounded-full font-bold">طلب مراقب</span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400 break-all mt-0.5" dir="ltr">{student.email}</p>
                  {(student.status === 'pending' || !student.status) && (
                    <div className="mt-1.5">
                      {student.email_verified ? (
                        <span className="inline-flex items-center gap-1 bg-emerald-50 text-emerald-700 text-[10px] px-2 py-0.5 rounded-lg font-bold border border-emerald-200">
                          <span className="w-1.5 h-1.5 bg-emerald-500 rounded-full shrink-0"></span>
                          <span>تم تأكيد الإيميل برمجياً</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 bg-rose-50 text-rose-700 text-[10px] px-2 py-0.5 rounded-lg font-bold border border-rose-200">
                          <span className="w-1.5 h-1.5 bg-rose-500 rounded-full shrink-0"></span>
                          <span>لم يتم تأكيد الإيميل بعد</span>
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <button
                  onClick={() => setExpandedStudent(isExpanded ? null : student.uid)}
                  className={`p-2 rounded-xl transition-transform shrink-0 ${isExpanded ? 'rotate-180 bg-indigo-100 text-indigo-600' : 'text-slate-400 bg-slate-50 hover:bg-slate-100'}`}
                  aria-label="عرض سجل الحجوزات"
                >
                  <ChevronDown size={18} />
                </button>
              </div>

              {/* University Info & Observer Type + Rank */}
              <div className="flex flex-col gap-2 pt-2 border-t border-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-slate-600 min-w-0">
                    <div className="flex items-center gap-1 font-medium">
                      <IdCard size={13} className="shrink-0 text-slate-400" />
                      <span className="break-words">{student.university_id || '-'}</span>
                    </div>
                    {student.department && (
                      <div className="text-[11px] text-slate-400 break-words mt-0.5">{student.department}</div>
                    )}
                  </div>
                  <div className="relative w-44 shrink-0">
                    <select
                      value={canonicalType}
                      onChange={async (e) => {
                        await handleUpdateObserverType(student.uid, e.target.value);
                      }}
                      className="w-full pr-2.5 pl-6 py-1.5 bg-indigo-50/70 border border-indigo-100 rounded-xl text-xs font-bold text-indigo-700 outline-none appearance-none text-right"
                    >
                      {CANONICAL_OBSERVER_TYPES.map((typeOption) => (
                        <option key={typeOption} value={typeOption}>{getObserverTypeDisplayLabel(typeOption)}</option>
                      ))}
                    </select>
                    <ChevronDown size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-indigo-600 pointer-events-none" />
                  </div>
                </div>
                {needsObserverRank(canonicalType) && (
                  <div className="relative w-full">
                    <select
                      value={student.observer_rank || ''}
                      onChange={async (e) => {
                        await handleUpdateObserverRank(student.uid, e.target.value);
                      }}
                      className={`w-full pr-2.5 pl-6 py-1.5 rounded-xl text-xs font-bold outline-none appearance-none text-right border ${
                        student.observer_rank
                          ? 'bg-emerald-50/70 border-emerald-200 text-emerald-800'
                          : 'bg-amber-50 border-amber-300 text-amber-800'
                      }`}
                    >
                      <option value="">اختر الرتبة...</option>
                      {ranksList.map((rank) => (
                        <option key={rank} value={rank}>{rank}</option>
                      ))}
                    </select>
                    <ChevronDown size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
                  </div>
                )}
              </div>

              {/* Student Note */}
              {student.student_note && (
                <div className="text-xs text-indigo-700 bg-indigo-50/70 border border-indigo-100 px-3 py-2 rounded-xl break-words">
                  <span className="font-bold text-indigo-500 ml-1">ملاحظة المراقب:</span>
                  {student.student_note}
                </div>
              )}

              {/* Hours Progress & Edit */}
              <div className="flex items-center justify-between gap-3 bg-slate-50 rounded-xl p-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-xs font-bold text-slate-900">{studentHours} / {required} ساعة</span>
                    <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md ${
                      hoursSource === 'manual'
                        ? 'bg-amber-50 text-amber-600 border border-amber-200'
                        : hoursSource === 'rank'
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-white text-slate-500 border border-slate-200'
                    }`}>
                      {hoursSource === 'manual' ? 'يدوي' : hoursSource === 'rank' ? 'حسب الرتبة' : 'افتراضي'}
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                    <div className="h-full bg-indigo-600" style={{ width: `${Math.min(100, (studentHours / required) * 100)}%` }} />
                  </div>
                </div>
                <button
                  onClick={() => setEditingHours({
                    uid: student.uid,
                    hours: student.required_hours || required,
                    mode: student.required_hours_mode || 'default'
                  })}
                  className="p-2 bg-white border border-slate-200 rounded-xl text-slate-500 hover:text-indigo-600 shrink-0"
                  title="تعديل الساعات"
                >
                  <Edit2 size={14} />
                </button>
              </div>

              {/* Actions Row (flex-wrap so buttons never clip) */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <div className="flex items-center gap-2">
                  <AdminNoteInput
                    initialValue={student.admin_note || ''}
                    onSave={(val) => handleUpdateAdminNote(student.uid, val)}
                  />
                  <span className="text-[11px] text-slate-500 font-medium">ملاحظة الأدمن</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {(student.status === 'pending' || !student.status || student.status === 'frozen') && (
                    <button
                      onClick={() => requestSecurityConfirm(
                        () => handleActivateStudent(student),
                        'تفعيل حساب المراقب',
                        `يرجى إدخال كلمة المرور الموحدة لتأكيد تفعيل حساب المراقب: ${student.name}`
                      )}
                      disabled={updatingStatus === student.uid}
                      className="flex items-center gap-1.5 bg-emerald-50 text-emerald-600 px-3 py-2 rounded-xl text-xs font-bold hover:bg-emerald-100 transition-all disabled:opacity-50"
                      title={`تفعيل كـ ${student.requested_role === 'admin' ? 'مشرف المراقبين' : 'مراقب'}`}
                    >
                      {updatingStatus === student.uid ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                      <span>تفعيل {student.requested_role === 'admin' ? '(مشرف المراقبين)' : ''}</span>
                    </button>
                  )}
                  {student.status === 'active' && (
                    <button
                      onClick={() => requestSecurityConfirm(
                        () => handleFreezeStudent(student.uid),
                        'تجميد حساب المراقب',
                        `يرجى إدخال كلمة المرور الموحدة لتأكيد تجميد حساب المراقب: ${student.name}`
                      )}
                      disabled={updatingStatus === student.uid}
                      className="p-2.5 bg-amber-50 text-amber-600 hover:bg-amber-100 rounded-xl transition-all disabled:opacity-50 inline-flex items-center justify-center"
                      title="تجميد المراقب"
                    >
                      {updatingStatus === student.uid ? <Loader2 size={15} className="animate-spin" /> : <XCircle size={15} />}
                    </button>
                  )}
                  <button
                    onClick={() => setDeleteConfirmStudent(student.uid)}
                    className="p-2.5 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-xl transition-all inline-flex items-center justify-center"
                    title="حذف المراقب نهائياً"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>

              {/* Expanded Bookings History */}
              {isExpanded && (
                <div className="pt-3 border-t border-slate-100 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="font-bold text-slate-700 text-xs">سجل فترات المراقبة والالتزام</h4>
                    {student.id_card_image_url && (
                      <a
                        href={student.id_card_image_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-indigo-600 hover:underline flex items-center gap-1"
                      >
                        <ImageIcon size={13} /> البطاقة الجامعية
                      </a>
                    )}
                  </div>
                  {currentStudentBookings.length > 0 ? (
                    currentStudentBookings.map((booking) => (
                      <div key={booking.id} className="bg-slate-50 rounded-xl p-3 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="font-bold text-slate-900 text-xs break-words">{booking.course_name}</p>
                            <p className="text-[11px] text-slate-500 mt-0.5">{booking.exam_date} • {booking.booked_hours} ساعة</p>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              onClick={() => handleSetAttendanceStatus(booking.id, 'present')}
                              disabled={updatingBooking === booking.id}
                              title="حاضر"
                              className={`p-1.5 rounded-lg border transition-colors ${
                                booking.attendance_status === 'present'
                                  ? 'bg-emerald-50 border-emerald-300 text-emerald-600'
                                  : 'bg-white border-slate-200 text-slate-400'
                              }`}
                            >
                              <Check size={12} />
                            </button>
                            <button
                              onClick={() => handleSetAttendanceStatus(booking.id, 'absent')}
                              disabled={updatingBooking === booking.id}
                              title="غائب"
                              className={`p-1.5 rounded-lg border transition-colors ${
                                booking.attendance_status === 'absent'
                                  ? 'bg-red-50 border-red-300 text-red-600'
                                  : 'bg-white border-slate-200 text-slate-400'
                              }`}
                            >
                              <X size={12} />
                            </button>
                            <button
                              onClick={() => handleSetAttendanceStatus(booking.id, 'pending')}
                              disabled={updatingBooking === booking.id}
                              title="قيد الانتظار"
                              className={`px-2 py-1 rounded-lg border text-[10px] font-bold transition-colors ${
                                booking.attendance_status === 'pending' || !booking.attendance_status
                                  ? 'bg-slate-200 border-slate-300 text-slate-700'
                                  : 'bg-white border-slate-200 text-slate-400'
                              }`}
                            >
                              انتظار
                            </button>
                          </div>
                        </div>
                        <NoteInputWithModal
                          initialValue={booking.admin_notes || ''}
                          onSave={(val) => handleUpdateNotes(booking.id, val)}
                          placeholder="إضافة ملاحظات للحجز..."
                          label="ملاحظة الإدارة على هذا الحجز"
                          rows={1}
                          inputClassName="bg-white border border-slate-200 rounded-xl"
                        />
                      </div>
                    ))
                  ) : (
                    <p className="text-center text-slate-400 text-xs py-3 italic">لا توجد حجوزات مسجلة لهذا المراقب بعد.</p>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {filteredStudents.length === 0 && (
          <div className="bg-white rounded-2xl border border-slate-100 p-8 text-center text-slate-400 text-sm">
            لا توجد حسابات مطابقة للبحث.
          </div>
        )}
      </div>

      {/* Desktop Table View */}
      <div className="hidden md:block bg-white rounded-3xl shadow-sm border border-slate-100 overflow-x-auto">
        <table className="w-full text-right">
          <thead>
            <tr className="bg-slate-50 text-slate-500 text-sm">
              <th className="px-6 py-4 font-medium">المراقب</th>
              <th className="px-6 py-4 font-medium text-center">ملاحظة المراقب</th>
              <th className="px-6 py-4 font-medium">البيانات الجامعية</th>
              <th className="px-6 py-4 font-medium">الساعات (منجز / مطلوب)</th>
              <th className="px-6 py-4 font-medium text-center w-24">ملاحظة الأدمن</th>
              <th className="px-6 py-4 font-medium">الإجراءات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredStudents.map((student) => {
              const currentStudentBookings = studentBookings.filter(b => b.student_id === student.uid);
              const studentHours = currentStudentBookings.reduce((acc, curr) => acc + curr.booked_hours, 0);
              const required = getEffectiveRequiredHours(student, globalSettings);
              const hoursSource = getRequiredHoursSource(student, globalSettings);
              const canonicalType = normalizeObserverType(student.observer_type);
              const ranksList = getRanksForObserverType(canonicalType);
              const isExpanded = expandedStudent === student.uid;

              return (
                <React.Fragment key={student.uid}>
                  <tr className={`hover:bg-slate-50 transition-colors ${isExpanded ? 'bg-slate-50' : ''}`}>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <button 
                          onClick={() => setExpandedStudent(isExpanded ? null : student.uid)}
                          className={`p-1 rounded-lg transition-transform ${isExpanded ? 'rotate-180 bg-indigo-100 text-indigo-600' : 'text-slate-400 hover:bg-slate-100'}`}
                        >
                          <ChevronDown size={20} />
                        </button>
                        <div className="w-10 h-10 rounded-full bg-indigo-50 flex items-center justify-center text-indigo-600 text-xl font-bold overflow-hidden border border-slate-100">
                          {student.profile_image_url ? (
                            <img src={student.profile_image_url} alt="" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                          ) : (
                            student.avatar_emoji || student.name.charAt(0)
                          )}
                        </div>
                        <div className="flex flex-col">
                          <span className="font-bold text-slate-900 flex items-center gap-2">
                            {student.name}
                            {student.status === 'pending' && student.requested_role === 'admin' && (
                              <span className="bg-indigo-100 text-indigo-700 text-[10px] px-1.5 py-0.5 rounded-full font-bold">طلب مشرف المراقبين</span>
                            )}
                            {student.status === 'pending' && student.requested_role === 'student' && (
                              <span className="bg-emerald-100 text-emerald-700 text-[10px] px-1.5 py-0.5 rounded-full font-bold">طلب مراقب</span>
                            )}
                          </span>
                          <span className="text-[10px] text-slate-400">{student.email}</span>
                          {(student.status === 'pending' || !student.status) && (
                            <div className="mt-1">
                              {student.email_verified ? (
                                <span className="inline-flex items-center gap-1 bg-emerald-50 text-emerald-700 text-[10px] px-2 py-0.5 rounded-lg font-bold border border-emerald-200">
                                  <span className="w-1.5 h-1.5 bg-emerald-500 rounded-full animate-pulse"></span>
                                  تم تأكيد الإيميل برمجياً
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 bg-rose-50 text-rose-700 text-[10px] px-2 py-0.5 rounded-lg font-bold border border-rose-200">
                                  <span className="w-1.5 h-1.5 bg-rose-500 rounded-full"></span>
                                  لم يتم تأكيد الإيميل من قبل المراقب بعد
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="max-w-[150px] mx-auto text-center">
                        {student.student_note ? (
                          <p className="text-xs text-indigo-600 bg-indigo-50 px-2 py-1 rounded-lg italic">"{student.student_note}"</p>
                        ) : (
                          <span className="text-[10px] text-slate-300">لا توجد ملاحظة</span>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex flex-col gap-2 text-right">
                        <div className="flex flex-col text-sm text-slate-600">
                          <span className="flex items-center gap-1 justify-end"><IdCard size={14} /> {student.university_id}</span>
                          <span className="text-xs text-slate-400">{student.department}</span>
                        </div>
                        <div className="relative w-44 self-end">
                          <select
                            value={canonicalType}
                            onChange={async (e) => {
                              await handleUpdateObserverType(student.uid, e.target.value);
                            }}
                            className="w-full pr-2 pl-6 py-1 bg-indigo-50/50 border border-indigo-100 rounded-lg text-xs font-bold text-indigo-700 outline-none transition-all appearance-none text-right"
                          >
                            {CANONICAL_OBSERVER_TYPES.map((typeOption) => (
                              <option key={typeOption} value={typeOption}>{getObserverTypeDisplayLabel(typeOption)}</option>
                            ))}
                          </select>
                          <ChevronDown size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-indigo-600 pointer-events-none" />
                        </div>
                        {needsObserverRank(canonicalType) && (
                          <div className="relative w-44 self-end">
                            <select
                              value={student.observer_rank || ''}
                              onChange={async (e) => {
                                await handleUpdateObserverRank(student.uid, e.target.value);
                              }}
                              className={`w-full pr-2 pl-6 py-1 rounded-lg text-[11px] font-bold outline-none transition-all appearance-none text-right border ${
                                student.observer_rank
                                  ? 'bg-emerald-50/70 border-emerald-200 text-emerald-800'
                                  : 'bg-amber-50 border-amber-300 text-amber-800'
                              }`}
                            >
                              <option value="">اختر الرتبة...</option>
                              {ranksList.map((rank) => (
                                <option key={rank} value={rank}>{rank}</option>
                              ))}
                            </select>
                            <ChevronDown size={11} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-2">
                        <div className="flex flex-col">
                          <span className="text-sm font-bold text-slate-900">{studentHours} / {required}</span>
                          <div className="w-24 h-1.5 bg-slate-100 rounded-full mt-1 overflow-hidden">
                            <div className="h-full bg-indigo-600" style={{ width: `${Math.min(100, (studentHours/required)*100)}%` }} />
                          </div>
                          <span className={`text-[9px] mt-1 font-bold px-1 py-0.5 rounded-md self-start ${
                            hoursSource === 'manual'
                              ? 'bg-amber-50 text-amber-600 border border-amber-200'
                              : hoursSource === 'rank'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-slate-50 text-slate-500 border border-slate-200'
                          }`}>
                            {hoursSource === 'manual' ? 'يدوي' : hoursSource === 'rank' ? 'حسب الرتبة' : 'افتراضي'}
                          </span>
                        </div>
                        <button 
                          onClick={() => setEditingHours({ 
                            uid: student.uid, 
                            hours: student.required_hours || required, 
                            mode: student.required_hours_mode || 'default' 
                          })}
                          className="p-1 text-slate-400 hover:text-indigo-600"
                        >
                          <Edit2 size={14} />
                        </button>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-center">
                      <AdminNoteInput 
                        initialValue={student.admin_note || ''} 
                        onSave={(val) => handleUpdateAdminNote(student.uid, val)} 
                      />
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-2">
                        {(student.status === 'pending' || !student.status || student.status === 'frozen') && (
                          <button 
                            onClick={() => requestSecurityConfirm(
                              () => handleActivateStudent(student),
                              'تفعيل حساب المراقب',
                              `يرجى إدخال كلمة المرور الموحدة لتأكيد تفعيل حساب المراقب: ${student.name}`
                            )}
                            disabled={updatingStatus === student.uid}
                            className="flex items-center gap-1.5 bg-emerald-50 text-emerald-600 px-3.5 py-2 rounded-xl text-xs font-bold hover:bg-emerald-100 transition-all disabled:opacity-50 whitespace-nowrap"
                            title={`تفعيل كـ ${student.requested_role === 'admin' ? 'مشرف المراقبين' : 'مراقب'}`}
                          >
                            {updatingStatus === student.uid ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                            <span>تفعيل {student.requested_role === 'admin' ? '(مشرف المراقبين)' : ''}</span>
                          </button>
                        )}
                        {student.status === 'active' && (
                          <button 
                            onClick={() => requestSecurityConfirm(
                              () => handleFreezeStudent(student.uid),
                              'تجميد حساب المراقب',
                              `يرجى إدخال كلمة المرور الموحدة لتأكيد تجميد حساب المراقب: ${student.name}`
                            )}
                            disabled={updatingStatus === student.uid}
                            className="p-2.5 bg-amber-50 text-amber-600 hover:bg-amber-100 rounded-xl transition-all disabled:opacity-50 inline-flex items-center justify-center"
                            title="تجميد المراقب"
                          >
                            {updatingStatus === student.uid ? <Loader2 size={15} className="animate-spin" /> : <XCircle size={15} />}
                          </button>
                        )}
                        <button 
                          onClick={() => setDeleteConfirmStudent(student.uid)}
                          className="p-2.5 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-xl transition-all inline-flex items-center justify-center"
                          title="حذف المراقب نهائياً"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                  
                  {isExpanded && (
                    <tr>
                      <td colSpan={6} className="px-6 py-4 bg-slate-50/50">
                        <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden animate-in slide-in-from-top-2 duration-200">
                          <div className="p-4 border-b border-slate-50 bg-slate-50/30 flex justify-between items-center">
                            <h4 className="font-bold text-slate-700 text-sm">سجل فترات المراقبة والالتزام</h4>
                            {student.id_card_image_url && (
                              <a 
                                href={student.id_card_image_url} 
                                target="_blank" 
                                rel="noopener noreferrer"
                                className="text-xs text-indigo-600 hover:underline flex items-center gap-1"
                              >
                                <ImageIcon size={14} /> عرض صورة البطاقة الجامعية
                              </a>
                            )}
                          </div>
                          <div className="divide-y divide-slate-50">
                            {currentStudentBookings.length > 0 ? (
                              currentStudentBookings.map((booking) => (
                                <div key={booking.id} className="p-4 flex flex-wrap items-center justify-between gap-4">
                                  <div className="flex items-center gap-4 min-w-[200px]">
                                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                                      booking.attendance_status === 'present' 
                                        ? 'bg-emerald-50 text-emerald-600' 
                                        : booking.attendance_status === 'absent'
                                        ? 'bg-red-50 text-red-600'
                                        : 'bg-slate-100 text-slate-400'
                                    }`}>
                                      {booking.attendance_status === 'present' ? (
                                        <CheckCircle2 size={20} />
                                      ) : booking.attendance_status === 'absent' ? (
                                        <XCircle size={20} />
                                      ) : (
                                        <Clock size={20} />
                                      )}
                                    </div>
                                    <div>
                                      <p className="font-bold text-slate-900">{booking.course_name}</p>
                                      <p className="text-xs text-slate-500">{booking.exam_date} • {booking.booked_hours} ساعة</p>
                                    </div>
                                  </div>
                                  
                                  <div className="flex items-center gap-6 flex-1">
                                    <div className="flex items-center gap-2">
                                      <span className="text-xs font-medium text-slate-500">حالة الالتزام:</span>
                                      <div className="flex items-center gap-1">
                                        <button
                                          onClick={() => handleSetAttendanceStatus(booking.id, 'present')}
                                          disabled={updatingBooking === booking.id}
                                          title="حاضر"
                                          className={`p-1 rounded-md border transition-colors ${
                                            booking.attendance_status === 'present' 
                                              ? 'bg-emerald-50 border-emerald-300 text-emerald-600' 
                                              : 'border-slate-200 text-slate-400 hover:bg-slate-50'
                                          }`}
                                        >
                                          <Check size={12} className="font-black" />
                                        </button>
                                        <button
                                          onClick={() => handleSetAttendanceStatus(booking.id, 'absent')}
                                          disabled={updatingBooking === booking.id}
                                          title="غائب"
                                          className={`p-1 rounded-md border transition-colors ${
                                            booking.attendance_status === 'absent' 
                                              ? 'bg-red-50 border-red-300 text-red-600' 
                                              : 'border-slate-200 text-slate-400 hover:bg-slate-50'
                                          }`}
                                        >
                                          <X size={12} className="font-black" />
                                        </button>
                                        <button
                                          onClick={() => handleSetAttendanceStatus(booking.id, 'pending')}
                                          disabled={updatingBooking === booking.id}
                                          title="قيد الانتظار"
                                          className={`px-1.5 py-0.5 rounded-md border text-[9px] font-bold transition-colors ${
                                            booking.attendance_status === 'pending' || !booking.attendance_status 
                                              ? 'bg-slate-100 border-slate-300 text-slate-600' 
                                              : 'border-slate-200 text-slate-400 hover:bg-slate-50'
                                          }`}
                                        >
                                          انتظار
                                        </button>
                                      </div>
                                    </div>
                                    
                                    <div className="flex-1">
                                      <NoteInputWithModal
                                        initialValue={booking.admin_notes || ''}
                                        onSave={(val) => handleUpdateNotes(booking.id, val)}
                                        placeholder="إضافة ملاحظات للحجز..."
                                        label="ملاحظة الإدارة على هذا الحجز"
                                        rows={1}
                                        inputClassName="bg-slate-50 border-none rounded-xl"
                                      />
                                    </div>
                                  </div>
                                </div>
                              ))
                            ) : (
                              <div className="p-8 text-center text-slate-400 text-sm italic">
                                لا توجد حجوزات مسجلة لهذا المراقب بعد.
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

      {/* Delete Confirmation Modal */}
      {deleteConfirmStudent && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-white w-full max-w-sm rounded-3xl shadow-2xl p-8 text-center">
            <div className="w-20 h-20 bg-red-50 text-red-600 rounded-full flex items-center justify-center mx-auto mb-6">
              <Trash2 size={40} />
            </div>
            <h2 className="text-2xl font-bold text-slate-900 mb-2">هل أنت متأكد؟</h2>
            <p className="text-slate-500 mb-8">سيتم حذف المراقب وجميع حجوزاته نهائياً من النظام. لا يمكن التراجع عن هذا الإجراء.</p>
            <div className="flex gap-3">
              <button 
                onClick={() => {
                  const uidToDelete = deleteConfirmStudent;
                  setDeleteConfirmStudent(null);
                  requestSecurityConfirm(
                    () => handleDeleteStudent(uidToDelete),
                    'تأكيد حذف المراقب نهائياً',
                    'يرجى إدخال كلمة المرور الموحدة لتأكيد عملية حذف المراقب وحجوزاته من النظام نهائياً.'
                  );
                }} 
                className="flex-1 bg-red-600 text-white py-3 rounded-xl font-bold hover:bg-red-700 transition-colors"
              >
                نعم، متأكد
              </button>
              <button 
                onClick={() => setDeleteConfirmStudent(null)} 
                className="flex-1 bg-slate-100 text-slate-600 py-3 rounded-xl font-bold hover:bg-slate-200 transition-colors"
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Hours Modal */}
      {editingHours && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-white w-full max-w-sm rounded-3xl shadow-2xl p-6 border border-slate-100 max-h-[calc(100vh-2rem)] overflow-y-auto">
            <h2 className="text-xl font-bold text-slate-900 mb-4 text-right">تعديل الساعات المطلوبة</h2>
            <div className="space-y-4 text-right">
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1.5 mr-1">نظام تحديد الساعات</label>
                <select
                  value={editingHours.mode}
                  onChange={(e) => {
                    const newMode = e.target.value as 'default' | 'manual';
                    setEditingHours({
                      ...editingHours,
                      mode: newMode,
                      hours: newMode === 'default' 
                        ? (globalSettings?.default_required_hours || 16) 
                        : (editingHours.hours || globalSettings?.default_required_hours || 16)
                    });
                  }}
                  className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none text-sm font-medium"
                >
                  <option value="default">تلقائي (حسب الرتبة / الافتراضي)</option>
                  <option value="manual">يدوي - Manual</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1.5 mr-1">عدد الساعات المطلوبة</label>
                <div className="relative">
                  <input
                    type="number"
                    disabled={editingHours.mode === 'default'}
                    value={
                      editingHours.mode === 'default'
                        ? getEffectiveRequiredHours(
                            { ...students.find(s => s.uid === editingHours.uid), required_hours_mode: 'default' },
                            globalSettings
                          )
                        : (isNaN(editingHours.hours) ? 0 : editingHours.hours)
                    }
                    onChange={(e) => setEditingHours({ ...editingHours, hours: parseInt(e.target.value) || 0 })}
                    className={`w-full pl-12 pr-4 py-2.5 border rounded-xl outline-none text-sm font-semibold text-right ${
                      editingHours.mode === 'default'
                        ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
                        : 'bg-slate-50 border-slate-200 text-slate-900 focus:ring-2 focus:ring-indigo-500'
                    }`}
                  />
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">ساعة</span>
                </div>
                {editingHours.mode === 'default' && (
                  <p className="text-[11px] text-slate-400 mt-1.5 mr-1 leading-relaxed">
                    يأخذ تلقائياً الساعات المحددة لرتبة المراقب من إعدادات النائب الإداري، أو القيمة العامة ({globalSettings?.default_required_hours} ساعة) في حال لم تكن له رتبة.
                  </p>
                )}
              </div>

              <div className="flex gap-3 pt-2">
                <button 
                  onClick={handleUpdateHours} 
                  className="flex-1 bg-indigo-600 text-white py-3 rounded-xl font-bold hover:bg-indigo-700 transition-colors"
                >
                  تحديث
                </button>
                <button 
                  onClick={() => setEditingHours(null)} 
                  className="flex-1 bg-slate-100 text-slate-600 py-3 rounded-xl font-bold hover:bg-slate-200 transition-colors"
                >
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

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
    </div>
  );
}
