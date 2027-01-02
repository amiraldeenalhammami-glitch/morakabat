import React, { useEffect, useState } from 'react';
import { collection, onSnapshot, query, orderBy, deleteDoc, doc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { ArchiveCycle } from '../types';
import { handleFirestoreError, OperationType } from '../utils/errorHandlers';
import { downloadArchiveZip } from '../utils/archiveZip';
import { logAuditEvent } from '../utils/auditLogger';
import SecurityConfirmModal from '../components/SecurityConfirmModal';
import {
  Archive,
  Download,
  Trash2,
  Calendar,
  Users,
  Clock,
  BookOpen,
  Loader2,
  ShieldAlert,
  FolderArchive,
  CheckCircle2,
} from 'lucide-react';

export default function AdminArchives() {
  const { user, profile, isSuperAdmin } = useAuth();
  const [archives, setArchives] = useState<ArchiveCycle[]>([]);
  const [loading, setLoading] = useState(true);
  const [zippingId, setZippingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ArchiveCycle | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    const q = query(collection(db, 'archives'), orderBy('archived_at', 'desc'));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() } as ArchiveCycle));
        setArchives(list);
        setLoading(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, 'archives');
        setLoading(false);
      }
    );
    return () => unsub();
  }, []);

  const handleDownloadZip = async (arch: ArchiveCycle) => {
    try {
      setZippingId(arch.id);
      await downloadArchiveZip(arch);
      setSuccessMsg(`تم تنزيل حزمة تقارير ${arch.cycle_title} بنجاح!`);
      setTimeout(() => setSuccessMsg(null), 4000);
    } catch (err) {
      console.error('Error generating zip:', err);
      alert('حدث خطأ أثناء تجميع ملفات الأرشيف. يرجى المحاولة مرة أخرى.');
    } finally {
      setZippingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || !isSuperAdmin) return;
    try {
      setDeleteLoading(true);
      await deleteDoc(doc(db, 'archives', deleteTarget.id));
      await logAuditEvent(
        {
          uid: user?.uid || '',
          name: profile?.name || 'السوبر أدمن',
          role: profile?.role || 'super_admin',
          email: user?.email || '',
        },
        'delete_archive',
        `قام السوبر أدمن بحذف أرشيف دورة: ${deleteTarget.cycle_title}`,
        { archive_id: deleteTarget.id, cycle_title: deleteTarget.cycle_title }
      );
      setSuccessMsg('تم حذف نسخة الأرشيف نهائياً.');
      setTimeout(() => setSuccessMsg(null), 4000);
      setDeleteTarget(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `archives/${deleteTarget.id}`);
    } finally {
      setDeleteLoading(false);
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
        {/* Header */}
        <div className="bg-white rounded-3xl p-6 sm:p-8 border border-slate-100 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="p-3.5 bg-indigo-50 text-indigo-600 rounded-2xl shrink-0">
              <FolderArchive size={28} />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900">أرشيف الدورات الامتحانية</h1>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                النسخ الكاملة المؤرشفة تلقائياً قبل عمليات تصفير البرنامج، مع إمكانية تنزيل حزم Excel كاملة بصيغة ZIP
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 font-bold">
              {archives.length} دورة مؤرشفة
            </span>
          </div>
        </div>

        {successMsg && (
          <div className="p-4 bg-emerald-50 text-emerald-700 rounded-2xl flex items-center gap-3 text-sm font-medium border border-emerald-100">
            <CheckCircle2 size={20} className="shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* Loading state */}
        {loading ? (
          <div className="flex items-center justify-center py-24">
            <Loader2 className="animate-spin text-indigo-600" size={36} />
          </div>
        ) : archives.length === 0 ? (
          <div className="bg-white rounded-3xl p-12 text-center border border-slate-100 shadow-sm space-y-4">
            <div className="w-16 h-16 mx-auto rounded-full bg-slate-50 flex items-center justify-center text-slate-400">
              <Archive size={32} />
            </div>
            <h3 className="text-lg font-bold text-slate-800">لا توجد دورات مؤرشفة بعد</h3>
            <p className="text-sm text-slate-400 max-w-md mx-auto">
              يقوم النظام تلقائياً بحفظ نسخة أرشيفية كاملة لجميع المواد والحجوزات والمراقبين والتقارير عند تنفيذ عملية «تصفير البرنامج الامتحاني».
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5">
            {archives.map((arch) => {
              const dateDisplay = arch.archived_at?.toDate
                ? arch.archived_at.toDate().toLocaleString('ar-SY', {
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : 'تاريخ غير محدد';

              const isZipping = zippingId === arch.id;

              return (
                <div
                  key={arch.id}
                  className="bg-white rounded-3xl p-6 sm:p-7 border border-slate-100 shadow-sm hover:shadow-md transition-shadow flex flex-col lg:flex-row lg:items-center justify-between gap-6"
                >
                  <div className="space-y-3 min-w-0">
                    <div className="flex flex-wrap items-center gap-3">
                      <h2 className="text-lg sm:text-xl font-black text-slate-900">{arch.cycle_title}</h2>
                      <span className="text-xs px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 font-bold">
                        مؤرشفة
                      </span>
                    </div>

                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-4">
                      <span className="flex items-center gap-1.5">
                        <Calendar size={14} className="text-slate-400" />
                        <span>تاريخ التصفير: {dateDisplay}</span>
                      </span>
                      {arch.archived_by_name && (
                        <span>بواسطة: <strong className="text-slate-700">{arch.archived_by_name}</strong></span>
                      )}
                    </div>

                    {/* Stats pills */}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-100 text-xs font-bold text-slate-700">
                        <BookOpen size={14} className="text-indigo-500" />
                        <span>{arch.slots_count || 0} مادة</span>
                      </div>
                      <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-100 text-xs font-bold text-slate-700">
                        <Users size={14} className="text-emerald-500" />
                        <span>{arch.observers_count || 0} مراقب</span>
                      </div>
                      <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-100 text-xs font-bold text-slate-700">
                        <Clock size={14} className="text-amber-500" />
                        <span>{arch.total_hours || 0} ساعة مراقبة</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 pt-4 lg:pt-0 border-t lg:border-t-0 border-slate-100 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleDownloadZip(arch)}
                      disabled={isZipping}
                      className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-5 py-3 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white rounded-2xl font-bold text-sm shadow-sm transition-all disabled:opacity-50"
                    >
                      {isZipping ? <Loader2 className="animate-spin" size={18} /> : <Download size={18} />}
                      <span>{isZipping ? 'جاري تجهيز حزمة ZIP...' : 'تحميل حزمة التقارير (.zip)'}</span>
                    </button>

                    {isSuperAdmin && (
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(arch)}
                        className="p-3 text-rose-600 hover:bg-rose-50 active:bg-rose-100 rounded-2xl transition-colors border border-rose-100 shrink-0"
                        title="حذف هذا الأرشيف (سوبر أدمن فقط)"
                      >
                        <Trash2 size={18} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Super Admin Security Confirmation Modal for deleting archive */}
        {deleteTarget && (
          <SecurityConfirmModal
            isOpen={Boolean(deleteTarget)}
            onClose={() => setDeleteTarget(null)}
            onConfirm={handleConfirmDelete}
            title="تأكيد حذف نسخة الأرشيف"
            description={`هل أنت متأكد من حذف نسخة أرشيف "${deleteTarget.cycle_title}" نهائياً من النظام؟ لا يمكن التراجع عن هذه العملية.`}
          />
        )}
      </div>
  );
}
