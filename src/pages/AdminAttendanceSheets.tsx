import React, { useEffect, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { ExamSlot, Booking, AppSettings } from '../types';
import { handleFirestoreError, OperationType } from '../utils/errorHandlers';
import { exportAttendanceSheetToExcel } from '../utils/attendanceSheetExcel';
import { getSlotRooms } from '../utils/roomUtils';
import {
  FileText,
  Download,
  Search,
  Calendar,
  Clock,
  MapPin,
  Users,
  Loader2,
  CheckCircle2,
  Filter,
} from 'lucide-react';

export default function AdminAttendanceSheets() {
  const [slots, setSlots] = useState<ExamSlot[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedYear, setSelectedYear] = useState<string>('all');
  const [selectedDate, setSelectedDate] = useState<string>('all');
  const [successToast, setSuccessToast] = useState<string | null>(null);

  const yearNames = ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'ماجستير أكاديمي', 'ماجستير تأهيل وتخصص'];

  useEffect(() => {
    const unsubSlots = onSnapshot(
      collection(db, 'exam_slots'),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as ExamSlot))
          .filter((s) => !s.isDeleted)
          .sort((a, b) => (a.exam_date || '').localeCompare(b.exam_date || ''));
        setSlots(list);
        setLoading(false);
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'exam_slots')
    );

    const unsubBookings = onSnapshot(
      collection(db, 'bookings'),
      (snap) => {
        setBookings(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Booking)));
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'bookings')
    );

    const unsubSettings = onSnapshot(
      collection(db, 'settings'),
      (snap) => {
        const globalDoc = snap.docs.find((d) => d.id === 'global');
        if (globalDoc) setSettings(globalDoc.data() as AppSettings);
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'settings')
    );

    return () => {
      unsubSlots();
      unsubBookings();
      unsubSettings();
    };
  }, []);

  const handleDownload = async (slot: ExamSlot) => {
    try {
      setDownloadingId(slot.id);
      await exportAttendanceSheetToExcel(slot, bookings, settings);
      setSuccessToast(`تم تنزيل كشف تفقد: ${slot.course_name} بنجاح!`);
      setTimeout(() => setSuccessToast(null), 3500);
    } catch (err) {
      console.error('Error exporting attendance sheet:', err);
      alert('حدث خطأ أثناء تنزيل كشف التفقد. يرجى المحاولة ثانية.');
    } finally {
      setDownloadingId(null);
    }
  };

  const datesList = Array.from(new Set(slots.map((s) => s.exam_date).filter(Boolean))).sort();

  const filteredSlots = slots.filter((s) => {
    const matchesSearch =
      !searchQuery.trim() ||
      s.course_name.toLowerCase().includes(searchQuery.toLowerCase().trim());
    const matchesYear =
      selectedYear === 'all' || String(s.academic_year) === selectedYear;
    const matchesDate =
      selectedDate === 'all' || s.exam_date === selectedDate;
    return matchesSearch && matchesYear && matchesDate;
  });

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
        {/* Header Banner */}
        <div className="bg-white rounded-3xl p-6 sm:p-8 border border-slate-100 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="p-3.5 bg-emerald-50 text-emerald-600 rounded-2xl shrink-0">
              <FileText size={28} />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900">كشوفات التفقد اليدوي للطباعة</h1>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                توليد كشوف تفقد جاهزة للطباعة مقاس A4 أفقي توزع المراقبين والمشرفين حسب القاعات مع مساحات واسعة للتوقيع اليدوي
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 font-bold">
              {filteredSlots.length} مادة معروضة
            </span>
          </div>
        </div>

        {successToast && (
          <div className="p-4 bg-emerald-50 text-emerald-700 rounded-2xl flex items-center gap-3 text-sm font-medium border border-emerald-100">
            <CheckCircle2 size={20} className="shrink-0" />
            <span>{successToast}</span>
          </div>
        )}

        {/* Filter bar */}
        <div className="bg-white rounded-3xl p-5 border border-slate-100 shadow-sm space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* Search */}
            <div className="relative">
              <Search size={18} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="ابحث باسم المادة..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pr-11 pl-4 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-sm font-medium text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            {/* Year filter */}
            <div className="relative">
              <Filter size={18} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(e.target.value)}
                className="w-full pr-11 pl-4 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-sm font-medium text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500 appearance-none"
              >
                <option value="all">جميع السنوات الدراسية</option>
                {yearNames.map((name, i) => (
                  <option key={i + 1} value={String(i + 1)}>
                    السنة {name}
                  </option>
                ))}
              </select>
            </div>

            {/* Date filter */}
            <div className="relative">
              <Calendar size={18} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <select
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="w-full pr-11 pl-4 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-sm font-medium text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500 appearance-none"
              >
                <option value="all">جميع تواريخ الامتحان</option>
                {datesList.map((dt) => (
                  <option key={dt} value={dt}>
                    {dt}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Slots Cards List */}
        {loading ? (
          <div className="flex items-center justify-center py-24">
            <Loader2 className="animate-spin text-emerald-600" size={36} />
          </div>
        ) : filteredSlots.length === 0 ? (
          <div className="bg-white rounded-3xl p-12 text-center border border-slate-100 shadow-sm space-y-3">
            <FileText size={36} className="mx-auto text-slate-300" />
            <h3 className="text-base font-bold text-slate-800">لا توجد مواد مطابقة لخيارات البحث</h3>
            <p className="text-xs text-slate-400">تأكد من شروط الفلترة أو قم بإضافة مواد للبرنامج الامتحاني أولاً.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredSlots.map((slot) => {
              const slotBookings = bookings.filter((b) => b.slot_id === slot.id);
              const swappedCount = slotBookings.filter((b) => b.is_swapped).length;
              const rooms = getSlotRooms(slot);
              const roomsCount = rooms.length > 0 ? rooms.length : 1;
              const isDownloading = downloadingId === slot.id;

              return (
                <div
                  key={slot.id}
                  className="bg-white rounded-3xl p-5 sm:p-6 border border-slate-100 shadow-sm hover:shadow-md transition-shadow flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h2 className="text-base sm:text-lg font-bold text-slate-900 leading-snug">
                          {slot.course_name}
                        </h2>
                        <span className="text-xs text-slate-400 font-medium">
                          السنة {yearNames[(slot.academic_year || 1) - 1]}
                        </span>
                      </div>
                      {swappedCount > 0 && (
                        <span className="text-[11px] px-2.5 py-1 rounded-lg bg-rose-50 text-rose-700 font-bold border border-rose-100 shrink-0">
                          {swappedCount} مبادلة
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 pt-1">
                      <span className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1 rounded-xl">
                        <Calendar size={13} className="text-slate-400" />
                        <span>{slot.exam_date}</span>
                      </span>
                      <span className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1 rounded-xl">
                        <Clock size={13} className="text-slate-400" />
                        <span>{slot.start_time} - {slot.end_time || '-'}</span>
                      </span>
                      <span className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1 rounded-xl">
                        <MapPin size={13} className="text-slate-400" />
                        <span>{roomsCount} قاعة</span>
                      </span>
                      <span className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1 rounded-xl">
                        <Users size={13} className="text-slate-400" />
                        <span>{slotBookings.length} مراقب ومكلف</span>
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleDownload(slot)}
                    disabled={isDownloading}
                    className="w-full flex items-center justify-center gap-2 py-3 px-4 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white rounded-2xl font-bold text-sm shadow-sm transition-all disabled:opacity-50"
                  >
                    {isDownloading ? <Loader2 className="animate-spin" size={17} /> : <Download size={17} />}
                    <span>{isDownloading ? 'جاري تجهيز الكشف...' : 'تحميل كشف التفقد للطباعة (Excel)'}</span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
  );
}
