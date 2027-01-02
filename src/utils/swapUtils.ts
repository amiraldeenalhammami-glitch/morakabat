import { doc, runTransaction, updateDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';
import {
  AppSettings,
  Booking,
  ExamSlot,
  SwapRequest,
  UserProfile,
} from '../types';
import {
  getEffectiveTzOffset,
  getSlotStartMs,
} from './observerRoomSecurity';
import { normalizeObserverType } from './observerRanks';
import { logAuditEvent } from './auditLogger';

export const DEFAULT_SWAP_MAX = 2;
export const DEFAULT_SWAP_MIN_HOURS = 12;

export function generateSwapCode(uid: string): string {
  if (!uid) return 'SW-0000';
  const clean = uid.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  const sub = clean.slice(-5).padStart(5, 'X');
  return `SW-${sub}`;
}

export function getRemainingSwaps(
  profile?: UserProfile | null,
  settings?: AppSettings | null
): number {
  if (!profile) return 0;
  const maxSwaps = settings?.swap_max_per_observer ?? DEFAULT_SWAP_MAX;
  const used = profile.swaps_used || 0;
  return Math.max(0, maxSwaps - used);
}

export function isSlotEligibleForSwap(
  slot: ExamSlot,
  settings?: AppSettings | null,
  serverOffsetMs = 0
): { eligible: boolean; hoursLeft?: number; reason?: string } {
  const minHours = settings?.swap_min_hours_before_exam ?? DEFAULT_SWAP_MIN_HOURS;
  const unlockHours = settings?.observer_room_unlock_hours ?? 2;
  const tzOffset = getEffectiveTzOffset(settings);

  try {
    const examStartMs = getSlotStartMs(slot, tzOffset);
    if (!examStartMs) {
      return { eligible: false, reason: 'توقيت بدء الامتحان غير صالح' };
    }

    const nowMs = Date.now() + serverOffsetMs;
    const diffMs = examStartMs - nowMs;
    const hoursLeft = diffMs / (1000 * 60 * 60);

    if (diffMs <= 0) {
      return { eligible: false, hoursLeft: 0, reason: 'انتهى وقت هذه المادة أو بدأ امتحانها بالفعل' };
    }

    if (hoursLeft < unlockHours) {
      return {
        eligible: false,
        hoursLeft,
        reason: `تم إعلان قاعات الامتحان للمراقبين بالفعل (قبل ${unlockHours} ساعة)، ولا يُسمح بالمبادلة بعدها حفاظاً على نزاهة الامتحان`,
      };
    }

    if (hoursLeft < minHours) {
      return {
        eligible: false,
        hoursLeft,
        reason: `تبقى أقل من المهلة المحددة للمبادلة (${minHours} ساعة قبل بدء الامتحان)`,
      };
    }

    return { eligible: true, hoursLeft };
  } catch {
    return { eligible: false, reason: 'تعذر حساب توقيت الامتحان' };
  }
}

export function checkSlotTimeOverlap(
  slotA: Pick<ExamSlot, 'exam_date' | 'start_time' | 'end_time'>,
  slotB: Pick<ExamSlot, 'exam_date' | 'start_time' | 'end_time'>
): boolean {
  if (slotA.exam_date !== slotB.exam_date) return false;
  if (!slotA.start_time || !slotA.end_time || !slotB.start_time || !slotB.end_time) return false;

  const toMins = (t: string) => {
    const parts = t.split(':').map((p) => parseInt(p, 10));
    return (parts[0] || 0) * 60 + (parts[1] || 0);
  };

  const startA = toMins(slotA.start_time);
  const endA = toMins(slotA.end_time);
  const startB = toMins(slotB.start_time);
  const endB = toMins(slotB.end_time);

  // Overlap if (StartA < EndB) and (EndA > StartB)
  return startA < endB && endA > startB;
}

export function hasConflictWithUserBookings(
  targetSlot: Pick<ExamSlot, 'exam_date' | 'start_time' | 'end_time'>,
  userBookings: Booking[],
  allSlots: ExamSlot[],
  exemptBookingId?: string
): boolean {
  for (const b of userBookings) {
    if (exemptBookingId && b.id === exemptBookingId) continue;
    const existingSlot = allSlots.find((s) => s.id === b.slot_id);
    if (!existingSlot || existingSlot.isDeleted) continue;
    if (checkSlotTimeOverlap(targetSlot, existingSlot)) {
      return true;
    }
  }
  return false;
}

export interface SwapExecutionParams {
  swapRequestId: string;
  offerId?: string;
  actor: { uid: string; name: string; role: string; email?: string };
  userA: { uid: string; name: string; email?: string; observer_type?: any; swaps_used?: number };
  userB: { uid: string; name: string; email?: string; observer_type?: any; swaps_used?: number };
  bookingA: Booking;
  bookingB: Booking;
  slotA: ExamSlot;
  slotB: ExamSlot;
  settings?: AppSettings | null;
}

export async function executeAtomicSwap(params: SwapExecutionParams): Promise<void> {
  const {
    swapRequestId,
    offerId,
    actor,
    userA,
    userB,
    bookingA,
    bookingB,
    slotA,
    slotB,
    settings,
  } = params;

  // Pre-validate canonical category match
  const canonA = normalizeObserverType(userA.observer_type);
  const canonB = normalizeObserverType(userB.observer_type);
  if (canonA !== canonB) {
    throw new Error('لا يُسمح بالمبادلة إلا بين زملاء من نفس التصنيف الوظيفي (هيئة فنية، هيئة تدريسية، موظفين، دراسات).');
  }

  // Pre-validate eligibility
  const eligA = isSlotEligibleForSwap(slotA, settings);
  if (!eligA.eligible) {
    throw new Error(`تعذر التبديل على مادة ${slotA.course_name}: ${eligA.reason}`);
  }
  const eligB = isSlotEligibleForSwap(slotB, settings);
  if (!eligB.eligible) {
    throw new Error(`تعذر التبديل على مادة ${slotB.course_name}: ${eligB.reason}`);
  }

  const bookingARef = doc(db, 'bookings', bookingA.id);
  const bookingBRef = doc(db, 'bookings', bookingB.id);
  const userARef = doc(db, 'users', userA.uid);
  const userBRef = doc(db, 'users', userB.uid);
  const swapReqRef = doc(db, 'swap_requests', swapRequestId);

  const nowIso = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const snapA = await tx.get(bookingARef);
    if (!snapA.exists()) throw new Error('حجز الطرف الأول لم يعد موجوداً');
    const snapB = await tx.get(bookingBRef);
    if (!snapB.exists()) throw new Error('حجز الطرف الثاني لم يعد موجوداً');

    const snapUserA = await tx.get(userARef);
    const snapUserB = await tx.get(userBRef);

    const maxSwaps = settings?.swap_max_per_observer ?? DEFAULT_SWAP_MAX;
    const usedA = snapUserA.data()?.swaps_used || 0;
    const usedB = snapUserB.data()?.swaps_used || 0;

    if (usedA >= maxSwaps) {
      throw new Error(`المراقب ${userA.name} استنفد الحد الأقصى للمبادلات (${maxSwaps})`);
    }
    if (usedB >= maxSwaps) {
      throw new Error(`المراقب ${userB.name} استنفد الحد الأقصى للمبادلات (${maxSwaps})`);
    }

    // Update booking A to belong to User B (transfers slotA to User B)
    tx.update(bookingARef, {
      student_id: userB.uid,
      student_name: userB.name,
      is_swapped: true,
      swapped_with: userA.name,
      swapped_at: nowIso,
    });

    // Update booking B to belong to User A (transfers slotB to User A)
    tx.update(bookingBRef, {
      student_id: userA.uid,
      student_name: userA.name,
      is_swapped: true,
      swapped_with: userB.name,
      swapped_at: nowIso,
    });

    // Increment swaps_used for both users
    tx.update(userARef, { swaps_used: usedA + 1 });
    tx.update(userBRef, { swaps_used: usedB + 1 });

    // Update swap request status
    const reqSnap = await tx.get(swapReqRef);
    if (reqSnap.exists()) {
      const data = reqSnap.data() as SwapRequest;
      const updatedOffers = (data.offers || []).map((o) =>
        offerId && o.id === offerId
          ? { ...o, status: 'accepted' as const }
          : { ...o, status: 'cancelled' as const }
      );
      tx.update(swapReqRef, {
        status: 'accepted',
        accepted_offer_id: offerId || null,
        offers: updatedOffers,
        updated_at: serverTimestamp(),
      });
    }
  });

  // Log to Audit Log
  await logAuditEvent(
    actor,
    'slot_swap',
    `تمت مبادلة فترة بين ${userA.name} (${slotA.course_name}) و ${userB.name} (${slotB.course_name})`,
    {
      userA_uid: userA.uid,
      userA_name: userA.name,
      userB_uid: userB.uid,
      userB_name: userB.name,
      slotA_id: slotA.id,
      slotA_name: slotA.course_name,
      slotB_id: slotB.id,
      slotB_name: slotB.course_name,
      bookingA_id: bookingA.id,
      bookingB_id: bookingB.id,
      swap_request_id: swapRequestId,
    }
  );
}
