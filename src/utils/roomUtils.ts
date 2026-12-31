import { ExamSlot, Booking } from '../types';
import {
  DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR,
  isEmployeeObserver,
  isFacultyObserver,
  isTechnicalObserver,
} from './observerRanks';

export type RoomZoneKey =
  | 'studios'
  | 'lobbies_basements'
  | 'halls'
  | 'expansions'
  | 'general';

export interface SlotRoomAssignmentResult {
  roomName: string; // Primary room (first room in group for faculty supervisors)
  supervisedRooms: string[]; // Full list for faculty supervisors (single-element array for others)
  assignmentRole: 'observer' | 'secretary' | 'supervisor';
}

export interface SupervisorZoneGroup {
  zone: RoomZoneKey;
  zoneLabel: string;
  rooms: string[];
  primaryRoom: string;
}

const ZONE_LABELS: Record<RoomZoneKey, string> = {
  studios: 'المراسم',
  lobbies_basements: 'الأبهاء والأقبية',
  halls: 'القاعات',
  expansions: 'التوسعات',
  general: 'القاعة العامة',
};

const ZONE_ORDER: RoomZoneKey[] = [
  'studios',
  'lobbies_basements',
  'halls',
  'expansions',
  'general',
];

/**
 * Maps a room name to its isolated spatial zone.
 * Lobbies (بهو) and Basements (قبو) intentionally share the same combined zone
 * because they occupy the same physical area.
 */
export function getRoomZone(roomName: string): RoomZoneKey {
  const clean = (roomName || '').trim();
  if (clean.startsWith('مرسم')) return 'studios';
  if (clean.startsWith('بهو') || clean.startsWith('قبو')) return 'lobbies_basements';
  if (clean.startsWith('قاعة')) return 'halls';
  if (clean.startsWith('توسع')) return 'expansions';
  return 'general';
}

export function getRoomZoneLabel(zone: RoomZoneKey): string {
  return ZONE_LABELS[zone];
}

export function getSlotRooms(slot: ExamSlot): string[] {
  const rooms: string[] = [];

  // Check if new dynamic room ranges exist
  if (slot.room_ranges && Array.isArray(slot.room_ranges) && slot.room_ranges.length > 0) {
    slot.room_ranges.forEach((range) => {
      const from = range.from !== undefined ? Number(range.from) : 1;
      const to = range.to !== undefined ? Number(range.to) : 1;
      const type = range.type;

      let prefix = '';
      if (type === 'المرسم') prefix = 'مرسم';
      else if (type === 'البهو') prefix = 'بهو';
      else if (type === 'القبو') prefix = 'قبو';
      else if (type === 'القاعات') prefix = 'قاعة';
      else if (type === 'التوسع') prefix = 'توسع';

      if (prefix && to >= from) {
        for (let i = from; i <= to; i++) {
          rooms.push(`${prefix} ${i}`);
        }
      }
    });
    return rooms;
  }

  const studios_from = slot.studios_from !== undefined ? Number(slot.studios_from) : 1;
  const studios_to = slot.studios_to !== undefined ? Number(slot.studios_to) : 8;
  const lobbies_from = slot.lobbies_from !== undefined ? Number(slot.lobbies_from) : 1;
  const lobbies_to = slot.lobbies_to !== undefined ? Number(slot.lobbies_to) : 3;
  const basements_from = slot.basements_from !== undefined ? Number(slot.basements_from) : 1;
  const basements_to = slot.basements_to !== undefined ? Number(slot.basements_to) : 3;
  const halls_from = slot.halls_from !== undefined ? Number(slot.halls_from) : 1;
  const halls_to = slot.halls_to !== undefined ? Number(slot.halls_to) : 2;
  const expansions_from = slot.expansions_from !== undefined ? Number(slot.expansions_from) : 1;
  const expansions_to = slot.expansions_to !== undefined ? Number(slot.expansions_to) : 6;

  if (slot.has_studios && studios_to >= studios_from) {
    for (let i = studios_from; i <= studios_to; i++) {
      rooms.push(`مرسم ${i}`);
    }
  }
  if (slot.has_lobbies && lobbies_to >= lobbies_from) {
    for (let i = lobbies_from; i <= lobbies_to; i++) {
      rooms.push(`بهو ${i}`);
    }
  }
  if (slot.has_basements && basements_to >= basements_from) {
    for (let i = basements_from; i <= basements_to; i++) {
      rooms.push(`قبو ${i}`);
    }
  }
  if (slot.has_halls && halls_to >= halls_from) {
    for (let i = halls_from; i <= halls_to; i++) {
      rooms.push(`قاعة ${i}`);
    }
  }
  if (slot.has_expansions && expansions_to >= expansions_from) {
    for (let i = expansions_from; i <= expansions_to; i++) {
      rooms.push(`توسع ${i}`);
    }
  }
  return rooms;
}

/**
 * Balanced contiguous partitioning of `M` rooms inside ONE zone with dynamic max `N`.
 * Examples for N = 3:
 * - M = 6 -> [3, 3]
 * - M = 5 -> [3, 2]
 * - M = 4 -> [2, 2] (balanced between last two supervisors instead of 3 & 1)
 * - M = 7 -> [3, 2, 2]
 * - M = 2 -> [2]
 */
export function partitionZoneRoomsBalanced(
  zoneRooms: string[],
  maxPerSupervisor: number = DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR
): string[][] {
  const n = Math.max(1, Math.floor(Number(maxPerSupervisor) || DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR));
  const m = zoneRooms.length;
  if (m === 0) return [];
  if (m <= n) return [zoneRooms.slice()];

  const groupCount = Math.ceil(m / n);
  const baseSize = Math.floor(m / groupCount);
  const remainder = m % groupCount;

  const groups: string[][] = [];
  let cursor = 0;
  for (let i = 0; i < groupCount; i++) {
    const size = baseSize + (i < remainder ? 1 : 0);
    groups.push(zoneRooms.slice(cursor, cursor + size));
    cursor += size;
  }
  return groups;
}

/**
 * Builds ordered, spatially isolated, balanced room groups for faculty supervisors.
 * Never mixes rooms from two different zones (except combined lobbies + basements).
 */
export function buildSupervisorRoomGroups(
  slot: ExamSlot,
  maxPerSupervisor: number = DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR
): SupervisorZoneGroup[] {
  const rooms = getSlotRooms(slot);
  if (rooms.length === 0) {
    const fallback = slot.location?.trim() || 'القاعة العامة';
    return [
      {
        zone: 'general',
        zoneLabel: ZONE_LABELS.general,
        rooms: [fallback],
        primaryRoom: fallback,
      },
    ];
  }

  // Group rooms by zone preserving room sequence inside each zone
  const byZone = new Map<RoomZoneKey, string[]>();
  rooms.forEach((room) => {
    const zone = getRoomZone(room);
    const list = byZone.get(zone) || [];
    list.push(room);
    byZone.set(zone, list);
  });

  // Sort zones consistently in architectural sequence
  const groups: SupervisorZoneGroup[] = [];
  ZONE_ORDER.forEach((zone) => {
    const zoneRooms = byZone.get(zone);
    if (!zoneRooms || zoneRooms.length === 0) return;
    const chunks = partitionZoneRoomsBalanced(zoneRooms, maxPerSupervisor);
    chunks.forEach((chunk) => {
      if (chunk.length > 0) {
        groups.push({
          zone,
          zoneLabel: ZONE_LABELS[zone],
          rooms: chunk,
          primaryRoom: chunk[0],
        });
      }
    });
  });

  return groups;
}

/**
 * Computes the independent number of faculty supervisors needed for a slot
 * strictly from its room zones and the dynamic Vice Dean setting `N`.
 */
export function getRequiredSupervisorsCount(
  slot: ExamSlot,
  maxPerSupervisor: number = DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR
): number {
  const rooms = getSlotRooms(slot);
  if (rooms.length === 0) return 0;
  return buildSupervisorRoomGroups(slot, maxPerSupervisor).length;
}

/**
 * Computes deterministic assignments for ALL bookings of a slot:
 * - Faculty supervisors (`عضو هيئة تدريسية` / legacy `دكتور مشرف`):
 *   Assigned independently to balanced zone-isolated room groups (`primaryRoom` = first room).
 * - Technical staff (`عضو هيئة فنية` / legacy `أمين قاعة`):
 *   1 secretary assigned FIRST to each room sequentially, then fills remaining regular seats if overflow.
 * - Regular observers (`موظف` then `طالب دراسات عليا`):
 *   1 employee per room where available, then fills remaining seats up to `observers_per_room`.
 */
export function getSlotDistributionAssignments(
  slot: ExamSlot,
  bookingsForSlot: Booking[],
  maxPerSupervisor: number = DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR
): Record<string, SlotRoomAssignmentResult> {
  const sortedBookings = [...bookingsForSlot].sort((a, b) => {
    const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (timeA !== timeB) return timeA - timeB;
    return a.id.localeCompare(b.id);
  });

  const assignments: Record<string, SlotRoomAssignmentResult> = {};

  // 1) Faculty supervisors (independent pool, spatially isolated balanced groups)
  const facultyBookings = sortedBookings.filter((b) => isFacultyObserver(b.observer_type));
  const supervisorGroups = buildSupervisorRoomGroups(slot, maxPerSupervisor);

  facultyBookings.forEach((b, idx) => {
    const group = supervisorGroups[idx];
    if (group && group.rooms.length > 0) {
      assignments[b.id] = {
        roomName: group.primaryRoom,
        supervisedRooms: group.rooms,
        assignmentRole: 'supervisor',
      };
    } else {
      assignments[b.id] = {
        roomName: 'إشراف احتياطي / إضافي',
        supervisedRooms: [],
        assignmentRole: 'supervisor',
      };
    }
  });

  // 2) Regular observers & technical staff secretaries
  const regularBookings = sortedBookings.filter((b) => !isFacultyObserver(b.observer_type));
  const rooms = getSlotRooms(slot);

  if (rooms.length === 0) {
    const fallback = slot.location?.trim() || 'القاعة العامة';
    regularBookings.forEach((b) => {
      assignments[b.id] = {
        roomName: fallback,
        supervisedRooms: [fallback],
        assignmentRole: isTechnicalObserver(b.observer_type) ? 'secretary' : 'observer',
      };
    });
    return assignments;
  }

  const limit = slot.observers_per_room !== undefined ? Number(slot.observers_per_room) : 3;
  const roomsState = rooms.map((name) => ({
    name,
    hasSecretary: false,
    hasEmployee: false,
    assignedBookings: [] as Booking[],
  }));

  regularBookings.forEach((b) => {
    const isTech = isTechnicalObserver(b.observer_type);
    const isEmp = isEmployeeObserver(b.observer_type);
    let assignedRoomName = '';

    if (isTech) {
      // First pass: one technical staff member (أمين قاعة) per room
      const targetRoom = roomsState.find((r) => !r.hasSecretary && r.assignedBookings.length < limit);
      if (targetRoom) {
        targetRoom.hasSecretary = true;
        targetRoom.assignedBookings.push(b);
        assignedRoomName = targetRoom.name;
      }
    } else if (isEmp) {
      const targetRoom = roomsState.find((r) => !r.hasEmployee && r.assignedBookings.length < limit);
      if (targetRoom) {
        targetRoom.hasEmployee = true;
        targetRoom.assignedBookings.push(b);
        assignedRoomName = targetRoom.name;
      }
    }

    if (!assignedRoomName) {
      const targetRoom = roomsState.find((r) => r.assignedBookings.length < limit);
      if (targetRoom) {
        targetRoom.assignedBookings.push(b);
        assignedRoomName = targetRoom.name;
      } else {
        assignedRoomName = 'احتياط / إضافي';
      }
    }

    assignments[b.id] = {
      roomName: assignedRoomName,
      supervisedRooms: [assignedRoomName],
      assignmentRole: isTech ? 'secretary' : 'observer',
    };
  });

  return assignments;
}

export function getObserverRoom(
  slot: ExamSlot,
  booking: Booking,
  bookingsForSlot: Booking[],
  maxPerSupervisor: number = DEFAULT_FACULTY_ROOMS_PER_SUPERVISOR
): string {
  const rooms = getSlotRooms(slot);
  if (rooms.length === 0 && !isFacultyObserver(booking.observer_type)) {
    return slot.location?.trim() || 'القاعة العامة';
  }
  const map = getSlotDistributionAssignments(slot, bookingsForSlot, maxPerSupervisor);
  return map[booking.id]?.roomName || 'غير محدد';
}
