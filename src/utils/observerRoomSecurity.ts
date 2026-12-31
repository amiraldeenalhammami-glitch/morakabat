import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  writeBatch,
  deleteField,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import { db } from '../firebase';
import {
  AppSettings,
  Booking,
  ExamSlot,
  ObserverRoomVisibilityMode,
  SlotRoomsConfig,
} from '../types';
import {
  getRequiredSupervisorsCount,
  getSlotDistributionAssignments,
} from './roomUtils';
import {
  getEffectiveRoomsPerSupervisor,
  isFacultyObserver,
  isTechnicalObserver,
} from './observerRanks';

/** Default timezone offset in minutes: Damascus / Riyadh UTC+3 */
export const DEFAULT_EXAM_TZ_OFFSET_MINUTES = 180;
export const DEFAULT_OBSERVER_ROOM_UNLOCK_HOURS = 2;
export const DEFAULT_OBSERVER_ROOM_MODE: ObserverRoomVisibilityMode = 'auto';

/**
 * List of sensitive room-configuration keys that must live in admin-only
 * `slot_rooms/{slotId}` and be stripped from public `exam_slots` / `publicSchedule`.
 */
export const ROOM_CONFIG_KEYS = [
  'location',
  'observers_per_room',
  'has_studios',
  'studios_from',
  'studios_to',
  'has_lobbies',
  'lobbies_from',
  'lobbies_to',
  'has_basements',
  'basements_from',
  'basements_to',
  'has_halls',
  'halls_from',
  'halls_to',
  'has_expansions',
  'expansions_from',
  'expansions_to',
  'room_ranges',
] as const;

export function getEffectiveTzOffset(settings?: Partial<AppSettings> | null): number {
  const raw = settings?.exam_timezone_offset_minutes;
  return typeof raw === 'number' && !isNaN(raw) ? raw : DEFAULT_EXAM_TZ_OFFSET_MINUTES;
}

export function getEffectiveUnlockHours(settings?: Partial<AppSettings> | null): number {
  const raw = settings?.observer_room_unlock_hours;
  if (typeof raw === 'number' && !isNaN(raw) && raw >= 0) return raw;
  return DEFAULT_OBSERVER_ROOM_UNLOCK_HOURS;
}

export function getEffectiveVisibilityMode(
  settings?: Partial<AppSettings> | null
): ObserverRoomVisibilityMode {
  const raw = settings?.observer_room_visibility_mode;
  if (raw === 'show' || raw === 'hide' || raw === 'auto') return raw;
  return DEFAULT_OBSERVER_ROOM_MODE;
}

/**
 * Converts a wall-clock exam date ("YYYY-MM-DD") and time ("HH:mm")
 * in the university's timezone into an exact UTC Date.
 */
export function parseExamDateTimeUTC(
  examDate?: string | null,
  timeStr?: string | null,
  tzOffsetMinutes: number = DEFAULT_EXAM_TZ_OFFSET_MINUTES
): Date | null {
  if (!examDate) return null;
  const dateParts = examDate.trim().split('-');
  if (dateParts.length !== 3) return null;

  const year = parseInt(dateParts[0], 10);
  const month = parseInt(dateParts[1], 10);
  const day = parseInt(dateParts[2], 10);
  if ([year, month, day].some((n) => isNaN(n))) return null;

  const timeParts = (timeStr || '00:00').trim().split(':');
  const hour = timeParts.length > 0 ? parseInt(timeParts[0], 10) : 0;
  const minute = timeParts.length > 1 ? parseInt(timeParts[1], 10) : 0;
  if (isNaN(hour) || isNaN(minute)) return null;

  const utcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0) - tzOffsetMinutes * 60 * 1000;
  const result = new Date(utcMs);
  return isNaN(result.getTime()) ? null : result;
}

/**
 * Builds a Firestore UTC Timestamp for `exam_start_at`.
 */
export function toExamStartTimestamp(
  examDate?: string | null,
  startTime?: string | null,
  tzOffsetMinutes: number = DEFAULT_EXAM_TZ_OFFSET_MINUTES
): Timestamp | null {
  const d = parseExamDateTimeUTC(examDate, startTime, tzOffsetMinutes);
  return d ? Timestamp.fromDate(d) : null;
}

/**
 * Reads an existing `exam_start_at` Firestore Timestamp into epoch ms,
 * falling back to wall-clock conversion if missing.
 */
export function getSlotStartMs(
  slot?: Partial<ExamSlot> | null,
  tzOffsetMinutes: number = DEFAULT_EXAM_TZ_OFFSET_MINUTES
): number | null {
  if (!slot) return null;
  const ts = slot.exam_start_at;
  if (ts && typeof ts.toMillis === 'function') {
    const ms = ts.toMillis();
    return isNaN(ms) ? null : ms;
  }
  if (ts && typeof ts.seconds === 'number') {
    return ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1e6);
  }
  const d = parseExamDateTimeUTC(slot.exam_date, slot.start_time, tzOffsetMinutes);
  return d ? d.getTime() : null;
}

export function getSlotEndMs(
  slot?: Partial<ExamSlot> | null,
  tzOffsetMinutes: number = DEFAULT_EXAM_TZ_OFFSET_MINUTES
): number | null {
  if (!slot) return null;
  const d = parseExamDateTimeUTC(slot.exam_date, slot.end_time || '23:59', tzOffsetMinutes);
  return d ? d.getTime() : null;
}

export function formatArabicHours(hours: number): string {
  const clean = Math.max(0, Number(hours) || 0);
  if (clean === 0) return 'وقت بدء الامتحان';
  if (clean === 1) return 'ساعة واحدة';
  if (clean === 2) return 'ساعتين';
  if (clean >= 3 && clean <= 10) return `${clean} ساعات`;
  return `${clean} ساعة`;
}

export function getObserverRoomWaitMessage(
  mode: ObserverRoomVisibilityMode,
  unlockHours: number
): string {
  if (mode === 'hide') {
    return 'تم حجز هذا التوقيت للمراقبة بنجاح — سيتم الإعلان عن مكان القاعة لاحقاً من قِبل الإدارة.';
  }
  if (unlockHours <= 0) {
    return 'تم حجز هذا التوقيت للمراقبة بنجاح — سيُعلن عن مكان القاعة عند وقت بدء الامتحان.';
  }
  return `تم حجز هذا التوقيت للمراقبة بنجاح — سيُعلن عن مكان القاعة قبل موعد الامتحان بـ ${formatArabicHours(unlockHours)}.`;
}

export function getObserverRoomShortBadge(
  mode: ObserverRoomVisibilityMode,
  unlockHours: number
): string {
  if (mode === 'hide') return 'يُعلن لاحقاً';
  if (unlockHours <= 0) return 'يُعلن عند البدء';
  return `يُعلن قبل ${formatArabicHours(unlockHours)}`;
}

/**
 * Fetches server time offset (serverMs - localDateNowMs) from the HTTP Date header
 * of a lightweight same-origin HEAD request. Uses zero Firestore writes.
 * Note: This is strictly for UI timing accuracy; Firestore Security Rules `request.time`
 * is always the authoritative gate that blocks/allows room access on the server.
 */
export async function fetchServerTimeOffsetMs(): Promise<number> {
  try {
    const startLocal = Date.now();
    const res = await fetch(`${window.location.origin}/manifest.json`, {
      method: 'HEAD',
      cache: 'no-store',
    });
    const endLocal = Date.now();
    const dateHeader = res.headers.get('date');
    if (!dateHeader) return 0;
    const serverMs = Date.parse(dateHeader);
    if (isNaN(serverMs)) return 0;
    const approxLocalAtResponse = Math.round((startLocal + endLocal) / 2);
    return serverMs - approxLocalAtResponse;
  } catch {
    return 0;
  }
}

/**
 * Extracts admin-only room configuration from a slot object.
 */
export function extractRoomConfig(slot: Partial<ExamSlot>): SlotRoomsConfig {
  return {
    location: slot.location ?? '',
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
    room_ranges: Array.isArray(slot.room_ranges) ? slot.room_ranges : [],
  };
}

export function hasAnyRoomConfigField(slot: Partial<ExamSlot>): boolean {
  return ROOM_CONFIG_KEYS.some((key) => key in slot && slot[key as keyof ExamSlot] !== undefined);
}

/**
 * Returns a copy of a slot object with all sensitive room-configuration fields removed.
 */
export function stripRoomConfigFields<T extends Record<string, any>>(slot: T): T {
  const cleaned = { ...slot };
  for (const key of ROOM_CONFIG_KEYS) {
    delete cleaned[key];
  }
  return cleaned;
}

/**
 * Builds a Firestore `deleteField()` payload for stripping legacy room config fields
 * from an `exam_slots` document AFTER safely copying them to `slot_rooms/{slotId}`.
 */
export function buildDeleteLegacyRoomFieldsPayload(): Record<string, any> {
  const payload: Record<string, any> = {};
  for (const key of ROOM_CONFIG_KEYS) {
    payload[key] = deleteField();
  }
  return payload;
}

/**
 * Merges a public `ExamSlot` with its admin-only `SlotRoomsConfig` (fallback to legacy slot fields).
 */
export function mergeSlotWithRooms(
  slot: ExamSlot,
  roomConfig?: SlotRoomsConfig | null
): ExamSlot {
  if (!roomConfig) return slot;
  return {
    ...slot,
    location: roomConfig.location ?? slot.location ?? '',
    observers_per_room: roomConfig.observers_per_room ?? slot.observers_per_room ?? 3,
    has_studios: roomConfig.has_studios ?? slot.has_studios ?? false,
    studios_from: roomConfig.studios_from ?? slot.studios_from ?? 1,
    studios_to: roomConfig.studios_to ?? slot.studios_to ?? 8,
    has_lobbies: roomConfig.has_lobbies ?? slot.has_lobbies ?? false,
    lobbies_from: roomConfig.lobbies_from ?? slot.lobbies_from ?? 1,
    lobbies_to: roomConfig.lobbies_to ?? slot.lobbies_to ?? 3,
    has_basements: roomConfig.has_basements ?? slot.has_basements ?? false,
    basements_from: roomConfig.basements_from ?? slot.basements_from ?? 1,
    basements_to: roomConfig.basements_to ?? slot.basements_to ?? 3,
    has_halls: roomConfig.has_halls ?? slot.has_halls ?? false,
    halls_from: roomConfig.halls_from ?? slot.halls_from ?? 1,
    halls_to: roomConfig.halls_to ?? slot.halls_to ?? 2,
    has_expansions: roomConfig.has_expansions ?? slot.has_expansions ?? false,
    expansions_from: roomConfig.expansions_from ?? slot.expansions_from ?? 1,
    expansions_to: roomConfig.expansions_to ?? slot.expansions_to ?? 6,
    room_ranges:
      roomConfig.room_ranges && roomConfig.room_ranges.length > 0
        ? roomConfig.room_ranges
        : slot.room_ranges || [],
  };
}

/**
 * Deterministic ID for an observer assignment document.
 * Allows direct single-document `getDoc` guarded by Firestore Security Rules.
 */
export function getAssignmentDocId(slotId: string, studentId: string): string {
  return `${slotId}_${studentId}`;
}

/**
 * Client-side pre-check purely to avoid unnecessary server fetches while locked.
 * NOTE: Firestore Security Rules (`request.time`) remain the authoritative gate.
 */
export function isClientEstimateUnlocked(
  slot: Partial<ExamSlot> | null | undefined,
  settings: Partial<AppSettings> | null | undefined,
  serverNowMs: number
): boolean {
  const mode = getEffectiveVisibilityMode(settings);
  if (mode === 'show') return true;
  if (mode === 'hide') return false;
  const unlockHours = getEffectiveUnlockHours(settings);
  const startMs = getSlotStartMs(slot, getEffectiveTzOffset(settings));
  if (startMs === null) return false;
  return serverNowMs >= startMs - unlockHours * 3600000;
}

/**
 * Fetches a single observer's room assignment from Firestore.
 * When locked, Firestore Security Rules reject the read with `permission-denied`,
 * ensuring zero room bytes ever reach the client network tab.
 */
export interface MyObserverRoomResult {
  unlocked: boolean;
  roomName: string | null;
  supervisedRooms: string[];
  assignmentRole: 'observer' | 'secretary' | 'supervisor' | null;
}

export async function fetchMyObserverRoom(
  slotId: string,
  studentId: string
): Promise<MyObserverRoomResult> {
  if (!slotId || !studentId) {
    return { unlocked: false, roomName: null, supervisedRooms: [], assignmentRole: null };
  }
  try {
    const ref = doc(db, 'observer_assignments', getAssignmentDocId(slotId, studentId));
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      return { unlocked: false, roomName: null, supervisedRooms: [], assignmentRole: null };
    }
    const data = snap.data();
    const roomName = typeof data?.room_name === 'string' && data.room_name.trim() !== ''
      ? data.room_name.trim()
      : null;
    const rawList = Array.isArray(data?.supervised_rooms)
      ? data.supervised_rooms.filter((x: any) => typeof x === 'string' && x.trim() !== '')
      : (roomName ? [roomName] : []);
    const assignmentRole =
      data?.assignment_role === 'supervisor' ||
      data?.assignment_role === 'secretary' ||
      data?.assignment_role === 'observer'
        ? data.assignment_role
        : null;
    return {
      unlocked: Boolean(roomName || rawList.length > 0),
      roomName,
      supervisedRooms: rawList,
      assignmentRole,
    };
  } catch (err: any) {
    const code = err?.code || '';
    // `permission-denied` is the expected server-side lock signal before reveal time
    if (code === 'permission-denied' || String(err?.message || '').toLowerCase().includes('permission')) {
      return { unlocked: false, roomName: null, supervisedRooms: [], assignmentRole: null };
    }
    console.warn('Could not fetch observer assignment:', err);
    return { unlocked: false, roomName: null, supervisedRooms: [], assignmentRole: null };
  }
}

/** Commit operations safely in chunks under Firestore's 500-op batch limit */
async function commitBatchOps(ops: Array<(batch: ReturnType<typeof writeBatch>) => void>) {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    const slice = ops.slice(i, i + CHUNK_SIZE);
    slice.forEach((op) => op(batch));
    await batch.commit();
  }
}

/**
 * Synchronizes security-separated room config, `exam_start_at` UTC timestamp,
 * public occupancy counter (`slot_stats`), and deterministic `observer_assignments`
 * for a single slot. Safe to call on every admin/officer slot or booking edit.
 */
export async function syncSlotSecurityData(params: {
  slotId: string;
  slot: ExamSlot;
  roomConfig: SlotRoomsConfig;
  slotBookings: Booking[];
  settings?: Partial<AppSettings> | null;
  stripLegacyFromExamSlot?: boolean;
}): Promise<{ assignedCount: number }> {
  const {
    slotId,
    slot,
    roomConfig,
    slotBookings,
    settings,
    stripLegacyFromExamSlot = true,
  } = params;

  const tzOffset = getEffectiveTzOffset(settings);
  const roomsPerSupervisor = getEffectiveRoomsPerSupervisor(settings);
  const examStartTs = toExamStartTimestamp(slot.exam_date, slot.start_time, tzOffset);
  const mergedSlot = mergeSlotWithRooms(slot, roomConfig);
  const assignmentsMap = getSlotDistributionAssignments(
    mergedSlot,
    slotBookings,
    roomsPerSupervisor
  );

  const regularCount = slotBookings.filter((b) => !isFacultyObserver(b.observer_type)).length;
  const supervisorCount = slotBookings.filter((b) => isFacultyObserver(b.observer_type)).length;
  const secretaryCount = slotBookings.filter((b) => isTechnicalObserver(b.observer_type)).length;
  const requiredSupervisors = getRequiredSupervisorsCount(mergedSlot, roomsPerSupervisor);

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];

  // 1. Save admin-only room configuration in `slot_rooms/{slotId}`
  ops.push((batch) => {
    batch.set(
      doc(db, 'slot_rooms', slotId),
      {
        ...extractRoomConfig(mergedSlot),
        slot_id: slotId,
        updated_at: serverTimestamp(),
      },
      { merge: true }
    );
  });

  // 2. Update public slot document with authoritative `exam_start_at` UTC Timestamp & regular count
  const slotUpdatePayload: Record<string, any> = {
    current_invigilators: regularCount,
  };
  if (examStartTs) {
    slotUpdatePayload.exam_start_at = examStartTs;
  }
  if (stripLegacyFromExamSlot) {
    Object.assign(slotUpdatePayload, buildDeleteLegacyRoomFieldsPayload());
  }
  ops.push((batch) => {
    batch.update(doc(db, 'exam_slots', slotId), slotUpdatePayload);
  });

  // 3. Update public numeric-only counters in `slot_stats/{slotId}` (ZERO room names leaked)
  ops.push((batch) => {
    batch.set(doc(db, 'slot_stats', slotId), {
      count: regularCount,
      supervisor_count: supervisorCount,
      required_supervisors: requiredSupervisors,
      secretary_count: secretaryCount,
      updated_at: serverTimestamp(),
    });
  });

  // 4. Write deterministic server-gated `observer_assignments` (including full supervised_rooms for faculty)
  const activeDocIds = new Set<string>();
  slotBookings.forEach((b) => {
    const computed = assignmentsMap[b.id] || {
      roomName: roomConfig.location?.trim() || 'القاعة العامة',
      supervisedRooms: [roomConfig.location?.trim() || 'القاعة العامة'],
      assignmentRole: isFacultyObserver(b.observer_type)
        ? 'supervisor'
        : isTechnicalObserver(b.observer_type)
        ? 'secretary'
        : 'observer',
    };
    const assignmentId = getAssignmentDocId(slotId, b.student_id);
    activeDocIds.add(assignmentId);

    ops.push((batch) => {
      batch.set(doc(db, 'observer_assignments', assignmentId), {
        slot_id: slotId,
        student_id: b.student_id,
        room_name: computed.roomName,
        supervised_rooms: computed.supervisedRooms,
        assignment_role: computed.assignmentRole,
        updated_at: serverTimestamp(),
      });
    });
  });

  // 5. Remove stale assignment documents for canceled bookings on this slot
  try {
    const existingSnap = await getDocs(
      query(collection(db, 'observer_assignments'), where('slot_id', '==', slotId))
    );
    existingSnap.docs.forEach((d) => {
      if (!activeDocIds.has(d.id)) {
        ops.push((batch) => {
          batch.delete(d.ref);
        });
      }
    });
  } catch (err) {
    console.warn('Could not clean stale observer assignments for slot:', slotId, err);
  }

  await commitBatchOps(ops);
  return { assignedCount: activeDocIds.size };
}

/**
 * Non-destructively migrates & synchronizes ALL active exam slots:
 * - Copies room configs into admin-only `slot_rooms/{slotId}`
 * - Writes `exam_start_at` UTC Timestamp on every `exam_slots/{slotId}`
 * - Strips leaked room-config fields from `exam_slots` ONLY AFTER copying to `slot_rooms`
 * - Builds/updates `observer_assignments/{slotId}_{studentId}` for all existing bookings
 * - Updates numeric `slot_stats/{slotId}` counts
 * Never deletes any `exam_slots`, `bookings`, or `users` documents.
 */
export async function syncAllSlotsSecurityData(settings?: Partial<AppSettings> | null): Promise<{
  slotsCount: number;
  assignmentsCount: number;
}> {
  const [slotsSnap, bookingsSnap, roomConfigsSnap] = await Promise.all([
    getDocs(collection(db, 'exam_slots')),
    getDocs(collection(db, 'bookings')),
    getDocs(collection(db, 'slot_rooms')),
  ]);

  const existingRoomsMap: Record<string, SlotRoomsConfig> = {};
  roomConfigsSnap.docs.forEach((d) => {
    existingRoomsMap[d.id] = d.data() as SlotRoomsConfig;
  });

  const allSlots = slotsSnap.docs.map((d) => ({ id: d.id, ...d.data() } as ExamSlot));
  const activeSlots = allSlots.filter((s) => !s.isDeleted);
  const allBookings = bookingsSnap.docs.map((d) => ({ id: d.id, ...d.data() } as Booking));

  let totalAssignments = 0;

  for (const slot of activeSlots) {
    // Prefer existing admin-only config unless legacy fields still exist on exam_slots
    const legacyConfig = extractRoomConfig(slot);
    const savedConfig = existingRoomsMap[slot.id];
    const hasLegacyRooms =
      (legacyConfig.room_ranges && legacyConfig.room_ranges.length > 0) ||
      Boolean(legacyConfig.has_studios) ||
      Boolean(legacyConfig.has_lobbies) ||
      Boolean(legacyConfig.has_basements) ||
      Boolean(legacyConfig.has_halls) ||
      Boolean(legacyConfig.has_expansions) ||
      Boolean(legacyConfig.location && legacyConfig.location.trim() !== '');

    const roomConfigToUse = hasLegacyRooms ? legacyConfig : (savedConfig || legacyConfig);
    const slotBookings = allBookings.filter((b) => b.slot_id === slot.id);

    const { assignedCount } = await syncSlotSecurityData({
      slotId: slot.id,
      slot,
      roomConfig: roomConfigToUse,
      slotBookings,
      settings,
      stripLegacyFromExamSlot: true,
    });
    totalAssignments += assignedCount;
  }

  return { slotsCount: activeSlots.length, assignmentsCount: totalAssignments };
}
