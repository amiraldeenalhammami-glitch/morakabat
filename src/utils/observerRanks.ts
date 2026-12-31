import {
  AppSettings,
  Booking,
  CanonicalObserverType,
  ExamSlot,
  FacultyRank,
  ObserverType,
  TechnicalRank,
  UserProfile,
} from '../types';

export const CANONICAL_OBSERVER_TYPES: CanonicalObserverType[] = [
  'طالب دراسات عليا',
  'موظف',
  'عضو هيئة فنية',
  'عضو هيئة تدريسية',
];

export const TECHNICAL_RANKS: TechnicalRank[] = [
  'موظف تم ترقيته لمهمة أمين قاعة',
  'معاون قائم بالأعمال',
  'قائم بالأعمال',
  'مشرف على الأعمال',
  'مدير أعمال',
];

export const FACULTY_RANKS: FacultyRank[] = [
  'مدرس متمرن',
  'مدرس',
  'أستاذ مساعد',
  'أستاذ (بروفيسور)',
];

export const DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR = 3;

export function getDefaultRankHours(defaultFallback = 16): Record<string, number> {
  const map: Record<string, number> = {};
  TECHNICAL_RANKS.forEach((rank) => {
    map[rank] = defaultFallback;
  });
  FACULTY_RANKS.forEach((rank) => {
    map[rank] = defaultFallback;
  });
  return map;
}

/**
 * Non-destructively maps legacy observer type strings to canonical labels
 * without deleting or mutating existing Firestore records.
 */
export function normalizeObserverType(type?: string | null): CanonicalObserverType {
  const raw = (type || '').trim();
  if (raw === 'عضو هيئة تدريسية' || raw === 'دكتور مشرف' || raw.includes('مشرف') || raw.includes('تدريسية')) {
    return 'عضو هيئة تدريسية';
  }
  if (raw === 'عضو هيئة فنية' || raw === 'أمين قاعة' || raw.includes('أمين قاعة') || raw.includes('فنية')) {
    return 'عضو هيئة فنية';
  }
  if (raw === 'موظف') {
    return 'موظف';
  }
  return 'طالب دراسات عليا';
}

export function isFacultyObserver(type?: string | null): boolean {
  return normalizeObserverType(type) === 'عضو هيئة تدريسية';
}

export function isTechnicalObserver(type?: string | null): boolean {
  return normalizeObserverType(type) === 'عضو هيئة فنية';
}

export function isEmployeeObserver(type?: string | null): boolean {
  return normalizeObserverType(type) === 'موظف';
}

export function isRegularObserver(type?: string | null): boolean {
  return !isFacultyObserver(type);
}

export function getRanksForObserverType(type?: string | null): string[] {
  if (isTechnicalObserver(type)) return TECHNICAL_RANKS;
  if (isFacultyObserver(type)) return FACULTY_RANKS;
  return [];
}

export function needsObserverRank(type?: string | null): boolean {
  return isTechnicalObserver(type) || isFacultyObserver(type);
}

export function getEffectiveRoomsPerSupervisor(settings?: Partial<AppSettings> | null): number {
  const raw = Number(settings?.faculty_rooms_per_supervisor);
  if (!isNaN(raw) && raw >= 1) return Math.floor(raw);
  return DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR;
}

/**
 * Resolves required hours with live sync priority:
 * 1) Per-user manual override (`required_hours_mode === 'manual'`)
 * 2) Rank-based hours from Vice Dean settings (for technical & faculty members)
 * 3) Global default required hours
 */
export function getEffectiveRequiredHours(
  profile?: Partial<UserProfile> | null,
  settings?: Partial<AppSettings> | null
): number {
  const globalDefault = Number(settings?.default_required_hours ?? 16);
  if (!profile) return globalDefault;

  if (profile.required_hours_mode === 'manual') {
    const manual = Number(profile.required_hours);
    if (!isNaN(manual) && manual > 0) return manual;
  }

  const canonical = normalizeObserverType(profile.observer_type);
  const rank = (profile.observer_rank || '').trim();
  if ((canonical === 'عضو هيئة فنية' || canonical === 'عضو هيئة تدريسية') && rank) {
    const configured = settings?.rank_required_hours?.[rank];
    if (configured !== undefined && configured !== null && !isNaN(Number(configured)) && Number(configured) > 0) {
      return Number(configured);
    }
  }

  return globalDefault;
}

export function getRequiredHoursSource(
  profile?: Partial<UserProfile> | null,
  settings?: Partial<AppSettings> | null
): 'manual' | 'rank' | 'default' {
  if (!profile) return 'default';
  if (profile.required_hours_mode === 'manual') return 'manual';
  const canonical = normalizeObserverType(profile.observer_type);
  const rank = (profile.observer_rank || '').trim();
  if (
    (canonical === 'عضو هيئة فنية' || canonical === 'عضو هيئة تدريسية') &&
    rank &&
    settings?.rank_required_hours?.[rank] !== undefined &&
    Number(settings.rank_required_hours[rank]) > 0
  ) {
    return 'rank';
  }
  return 'default';
}

export function getObserverTypeDisplayLabel(type?: string | null): string {
  const canonical = normalizeObserverType(type);
  if (canonical === 'عضو هيئة فنية') return 'عضو هيئة فنية (أمين قاعة)';
  if (canonical === 'عضو هيئة تدريسية') return 'عضو هيئة تدريسية (مشرف قاعة)';
  return canonical;
}

export const SUPER_ADMIN_UID = '44tKjSuzLiM8bjP5Ot4a51sQuH33';
export const SUPER_ADMIN_EMAIL = 'amiraldeenalhammami@ab3adacademy.com';

export function isSuperAdminUser(user?: { uid?: string | null; email?: string | null } | null): boolean {
  if (!user) return false;
  return user.uid === SUPER_ADMIN_UID || (user.email || '').trim().toLowerCase() === SUPER_ADMIN_EMAIL;
}

export function getRoleDisplayLabel(role?: string | null, isSuperAdmin = false): string {
  if (isSuperAdmin) return 'سوبر أدمن';
  if (role === 'dean') return 'العميد';
  if (role === 'vice_dean') return 'نائب العميد للشؤون الإدارية';
  if (role === 'admin') return 'مشرف المراقبين';
  if (role === 'exam_officer') return 'موظف امتحانات';
  return 'مراقب';
}

/** Parse "YYYY-MM-DD" into UTC midnight epoch ms (safe against local timezone shifts) */
function parseIsoDateUtcMs(dateStr?: string | null): number | null {
  if (!dateStr) return null;
  const parts = dateStr.trim().split('-');
  if (parts.length !== 3) return null;
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  const d = parseInt(parts[2], 10);
  if ([y, m, d].some((n) => isNaN(n))) return null;
  return Date.UTC(y, m - 1, d);
}

/**
 * Returns the 1-based administrative exam week index (weeks run Sunday -> Thursday).
 * Anchors Week 1 to the Sunday on or before `examStartDate` (or the earliest slot date).
 */
export function getExamWeekIndex(
  examDate: string,
  examStartDate?: string | null,
  fallbackDates?: string[]
): number {
  const targetMs = parseIsoDateUtcMs(examDate);
  if (targetMs === null) return 1;

  let anchorMs = parseIsoDateUtcMs(examStartDate);
  if (anchorMs === null && fallbackDates && fallbackDates.length > 0) {
    const valid = fallbackDates
      .map((d) => parseIsoDateUtcMs(d))
      .filter((n): n is number => n !== null);
    if (valid.length > 0) {
      anchorMs = Math.min(...valid);
    }
  }
  if (anchorMs === null) return 1;

  // Shift anchor back to the Sunday of Week 1 (getUTCDay(): 0 = Sunday .. 6 = Saturday)
  const anchorDayOfWeek = new Date(anchorMs).getUTCDay();
  const week1SundayMs = anchorMs - anchorDayOfWeek * 86400000;

  if (targetMs < week1SundayMs) return 1;
  const diffDays = Math.floor((targetMs - week1SundayMs) / 86400000);
  return Math.floor(diffDays / 7) + 1;
}

/** Cumulative weekly percentage cap: W1=25%, W2=50%, W3=75%, W4+=100% */
export function getWeeklyCumulativeFraction(weekIndex: number): number {
  if (weekIndex <= 1) return 0.25;
  if (weekIndex === 2) return 0.5;
  if (weekIndex === 3) return 0.75;
  return 1;
}

export function getWeeklyCumulativeCap(weekIndex: number, requiredHours: number): number {
  return requiredHours * getWeeklyCumulativeFraction(weekIndex);
}

export interface WeeklyBalanceCheckResult {
  allowed: boolean;
  message?: string;
  weekIndex?: number;
  capHours?: number;
  usedHours?: number;
}

/**
 * Checks whether booking `targetSlot` respects the Vice Dean's weekly balanced distribution rule.
 * - Independent switches: `faculty_weekly_balance_enabled` and `technical_weekly_balance_enabled`.
 * - Confirmed grace rule: allows ONE booking that crosses the cumulative cap if the member's
 *   cumulative hours up to that week (before the booking) are strictly BELOW the cap;
 *   blocks any further booking in that same week once usedHours >= cap.
 */
export function checkWeeklyBalanceEligibility(params: {
  profile: Partial<UserProfile>;
  settings: Partial<AppSettings> | null | undefined;
  targetSlot: ExamSlot;
  myBookings: Booking[];
  allSlots: ExamSlot[];
  requiredHours: number;
}): WeeklyBalanceCheckResult {
  const { profile, settings, targetSlot, myBookings, allSlots, requiredHours } = params;
  const canonical = normalizeObserverType(profile.observer_type);

  const isEnforced =
    (canonical === 'عضو هيئة تدريسية' && Boolean(settings?.faculty_weekly_balance_enabled)) ||
    (canonical === 'عضو هيئة فنية' && Boolean(settings?.technical_weekly_balance_enabled));

  if (!isEnforced) {
    return { allowed: true };
  }

  const allDates = allSlots.map((s) => s.exam_date).filter(Boolean);
  const weekIndex = getExamWeekIndex(targetSlot.exam_date, settings?.exam_start, allDates);
  const fraction = getWeeklyCumulativeFraction(weekIndex);

  // Week 4+ allows up to 100% (total quota check already governs this)
  if (fraction >= 1) {
    return { allowed: true, weekIndex };
  }

  const capHours = getWeeklyCumulativeCap(weekIndex, requiredHours);

  // Sum hours of all active bookings occurring in weeks <= target weekIndex
  const usedHours = myBookings.reduce((sum, b) => {
    const bWeek = getExamWeekIndex(b.exam_date, settings?.exam_start, allDates);
    if (bWeek <= weekIndex) {
      return sum + Math.abs(Number(b.booked_hours || 0));
    }
    return sum;
  }, 0);

  // Strictly blocked if already at or above the cumulative cap for this week
  if (usedHours >= capHours - 1e-6) {
    const pct = Math.round(fraction * 100);
    const nextWeek = weekIndex + 1;
    const capDisplay = Number.isInteger(capHours) ? capHours : capHours.toFixed(1);
    const usedDisplay = Number.isInteger(usedHours) ? usedHours : usedHours.toFixed(1);
    return {
      allowed: false,
      weekIndex,
      capHours,
      usedHours,
      message: `شكراً لك! لقد أكملت الحد المسموح به لهذا الأسبوع (${pct}% من نصابك — ${capDisplay} ساعة، وحجزت ${usedDisplay} ساعة). يرجى التفضّل بإكمال بقية حجوزاتك في الأسبوع التالي (${nextWeek}).`,
    };
  }

  // Grace rule: strictly below cap -> allow this single booking even if it crosses the cap
  return { allowed: true, weekIndex, capHours, usedHours };
}

function parseTimeToMinutes(timeStr?: string | null): number | null {
  if (!timeStr) return null;
  const parts = timeStr.trim().split(':');
  if (parts.length < 2) return null;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (isNaN(h) || isNaN(m)) return null;
  return h * 60 + m;
}

/**
 * Checks whether `targetSlot` overlaps in time with any existing active booking of the user
 * on the same `exam_date`. Applies equally to ALL observer categories.
 */
export function checkTimeConflict(
  targetSlot: ExamSlot,
  myBookings: Booking[],
  allSlots: ExamSlot[]
): { conflict: boolean; conflictingSlot?: ExamSlot; message?: string } {
  const newStart = parseTimeToMinutes(targetSlot.start_time);
  const newEnd = parseTimeToMinutes(targetSlot.end_time);
  if (newStart === null || newEnd === null) return { conflict: false };

  for (const b of myBookings) {
    if (b.slot_id === targetSlot.id) continue;
    const bookedSlot = allSlots.find((s) => s.id === b.slot_id);
    if (!bookedSlot || bookedSlot.isDeleted) continue;
    if ((bookedSlot.exam_date || '').trim() !== (targetSlot.exam_date || '').trim()) continue;

    const exStart = parseTimeToMinutes(bookedSlot.start_time);
    const exEnd = parseTimeToMinutes(bookedSlot.end_time);
    if (exStart === null || exEnd === null) continue;

    if (newStart < exEnd && newEnd > exStart) {
      return {
        conflict: true,
        conflictingSlot: bookedSlot,
        message: `عذراً، لديك حجز آخر يتداخل مع هذه الفترة الزمنية (مادة «${bookedSlot.course_name}» يوم ${bookedSlot.exam_date} من ${bookedSlot.start_time} إلى ${bookedSlot.end_time}). يرجى اختيار فترة مختلفة أو تعديل حجزك السابق.`,
      };
    }
  }

  return { conflict: false };
}

export function formatObserverTypeWithRank(
  type?: ObserverType | string | null,
  rank?: string | null
): string {
  const displayLabel = getObserverTypeDisplayLabel(type);
  const cleanRank = (rank || '').trim();
  if (needsObserverRank(type) && cleanRank) {
    return `${displayLabel} — ${cleanRank}`;
  }
  return displayLabel;
}
