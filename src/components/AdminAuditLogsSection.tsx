import React, { useEffect, useState } from 'react';
import { collection, query, orderBy, onSnapshot, limit } from 'firebase/firestore';
import { db } from '../firebase';
import { AuditLogEntry } from '../types';
import { handleFirestoreError, OperationType } from '../utils/errorHandlers';
import {
  ShieldAlert,
  Search,
  Filter,
  Clock,
  User,
  Activity,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  FileText,
} from 'lucide-react';

export default function AdminAuditLogsSection() {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterAction, setFilterAction] = useState<string>('all');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  useEffect(() => {
    const q = query(
      collection(db, 'audit_logs'),
      orderBy('timestamp', 'desc'),
      limit(150)
    );

    const unsub = onSnapshot(
      q,
      (snapshot) => {
        const list = snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...docSnap.data(),
        })) as AuditLogEntry[];
        setLogs(list);
        setLoading(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, 'audit_logs');
        setLoading(false);
      }
    );

    return () => unsub();
  }, []);

  const getActionBadge = (action: AuditLogEntry['action_type']) => {
    switch (action) {
      case 'reset_program':
        return <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-rose-100 text-rose-800 border border-rose-300">تصفير البرنامج</span>;
      case 'delete_archive':
        return <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-red-100 text-red-800 border border-red-300">حذف أرشيف</span>;
      case 'slot_swap':
        return <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-indigo-100 text-indigo-800 border border-indigo-300">مبادلة فترة</span>;
      case 'swap_settings_change':
        return <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-blue-100 text-blue-800 border border-blue-300">إعدادات المبادلة</span>;
      case 'role_change':
        return <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-800 border border-amber-300">تغيير صلاحية</span>;
      case 'rank_hours_change':
        return <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-300">تعديل نصاب الرتب</span>;
      case 'security_password_change':
        return <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-purple-100 text-purple-800 border border-purple-300">كلمة مرور العمليات</span>;
      default:
        return <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-slate-100 text-slate-700">{action}</span>;
    }
  };

  const filteredLogs = logs.filter((log) => {
    const matchesSearch =
      !searchQuery.trim() ||
      (log.actor_name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (log.summary || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (log.actor_email || '').toLowerCase().includes(searchQuery.toLowerCase());

    const matchesAction = filterAction === 'all' || log.action_type === filterAction;
    return matchesSearch && matchesAction;
  });

  return (
    <div className="space-y-4">
      {/* Search & Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="relative">
          <Search size={16} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            placeholder="بحث بالاسم، البريد، أو تفاصيل الحدث..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pr-10 pl-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-800 outline-none focus:ring-2 focus:ring-slate-700"
          />
        </div>

        <div className="relative">
          <Filter size={16} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
          <select
            value={filterAction}
            onChange={(e) => setFilterAction(e.target.value)}
            className="w-full pr-10 pl-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-800 outline-none focus:ring-2 focus:ring-slate-700 appearance-none"
          >
            <option value="all">جميع أنواع العمليات</option>
            <option value="slot_swap">مبادلات الفترات</option>
            <option value="swap_settings_change">تعديل إعدادات المبادلة</option>
            <option value="reset_program">تصفير البرنامج</option>
            <option value="delete_archive">حذف الأرشيف</option>
            <option value="role_change">تغيير الصلاحيات والأدوار</option>
            <option value="rank_hours_change">تعديل نصاب الرتب</option>
            <option value="security_password_change">تعديل كلمة مرور العمليات الحساسة</option>
          </select>
        </div>
      </div>

      {/* Logs Table / List */}
      {loading ? (
        <div className="py-12 text-center text-slate-400 flex items-center justify-center gap-2 text-xs">
          <RefreshCw size={16} className="animate-spin text-slate-600" />
          <span>جاري تحميل سجل التدقيق الأمني...</span>
        </div>
      ) : filteredLogs.length === 0 ? (
        <div className="py-10 text-center text-slate-400 bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-xs">
          لا توجد سجلات تدقيق مطابقة للبحث حالياً.
        </div>
      ) : (
        <div className="border border-slate-200 rounded-2xl overflow-hidden divide-y divide-slate-100 bg-white">
          {filteredLogs.map((log) => {
            const isExpanded = expandedLogId === log.id;
            const timeStr = log.timestamp?.toDate
              ? log.timestamp.toDate().toLocaleString('ar-SY', {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })
              : 'الآن';

            return (
              <div key={log.id} className="p-3.5 hover:bg-slate-50/70 transition-colors space-y-2">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {getActionBadge(log.action_type)}
                    <span className="text-xs font-bold text-slate-900">{log.actor_name}</span>
                    <span className="text-[11px] text-slate-400">({log.actor_role})</span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-slate-400">
                    <Clock size={12} />
                    <span>{timeStr}</span>
                  </div>
                </div>

                <div className="flex items-start justify-between gap-3">
                  <p className="text-xs text-slate-700 font-medium leading-relaxed flex-1">
                    {log.summary}
                  </p>
                  {log.details && Object.keys(log.details).length > 0 && (
                    <button
                      type="button"
                      onClick={() => setExpandedLogId(isExpanded ? null : log.id!)}
                      className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 shrink-0"
                    >
                      <span>{isExpanded ? 'إخفاء التفاصيل' : 'التفاصيل'}</span>
                      {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    </button>
                  )}
                </div>

                {isExpanded && log.details && (
                  <div className="p-3 bg-slate-50 rounded-xl text-[11px] font-mono text-slate-700 border border-slate-200/80 mt-2 overflow-x-auto" dir="ltr">
                    <pre className="whitespace-pre-wrap">{JSON.stringify(log.details, null, 2)}</pre>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
