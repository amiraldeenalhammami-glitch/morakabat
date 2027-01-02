export type UserRole = 'student' | 'admin' | 'vice_dean' | 'dean' | 'exam_officer';

// Includes canonical labels plus legacy values kept intact for non-destructive compatibility
export type ObserverType =
  | 'طالب دراسات عليا'
  | 'طالب دراسات'
  | 'موظف'
  | 'عضو هيئة فنية'
  | 'أمين قاعة'
  | 'عضو هيئة تدريسية'
  | 'دكتور مشرف';

export type CanonicalObserverType =
  | 'طالب دراسات عليا'
  | 'موظف'
  | 'عضو هيئة فنية'
  | 'عضو هيئة تدريسية';

export type TechnicalRank =
  | 'موظف تم ترقيته لمهمة أمين قاعة'
  | 'معاون قائم بالأعمال'
  | 'قائم بالأعمال'
  | 'مشرف على الأعمال'
  | 'مدير أعمال';

export type FacultyRank =
  | 'مدرس متمرن'
  | 'مدرس'
  | 'أستاذ مساعد'
  | 'أستاذ (بروفيسور)';

export type ObserverRank = TechnicalRank | FacultyRank;

export interface UserProfile {
  uid: string;
  name: string;
  email: string;
  phone?: string;
  university_id?: string;
  department?: string;
  role: UserRole;
  requested_role?: UserRole;
  avatar_emoji?: string;
  required_hours?: number;
  required_hours_mode?: 'default' | 'manual';
  status?: 'pending' | 'active' | 'frozen';
  admin_note?: string;
  student_note?: string;
  profile_image_url?: string;
  id_card_image_url?: string;
  observer_type?: ObserverType;
  observer_rank?: ObserverRank | string;
  email_verified?: boolean;
  swaps_used?: number;
  swap_code?: string;
}

export interface RoomRange {
  type: 'المرسم' | 'البهو' | 'القبو' | 'القاعات' | 'التوسع';
  from: number;
  to: number;
}

export type ObserverRoomVisibilityMode = 'auto' | 'show' | 'hide';

export interface SlotRoomsConfig {
  slot_id?: string;
  location?: string;
  observers_per_room?: number;
  has_studios?: boolean;
  studios_from?: number;
  studios_to?: number;
  has_lobbies?: boolean;
  lobbies_from?: number;
  lobbies_to?: number;
  has_basements?: boolean;
  basements_from?: number;
  basements_to?: number;
  has_halls?: boolean;
  halls_from?: number;
  halls_to?: number;
  has_expansions?: boolean;
  expansions_from?: number;
  expansions_to?: number;
  room_ranges?: RoomRange[];
  updated_at?: any;
}

export interface ObserverAssignment {
  id?: string;
  slot_id: string;
  student_id: string;
  room_name: string; // Primary room (first room in group for faculty supervisors)
  supervised_rooms?: string[]; // Full contiguous list of rooms assigned to a faculty supervisor
  assignment_role?: 'observer' | 'secretary' | 'supervisor';
  updated_at?: any;
}

export interface SlotStats {
  count: number; // Regular observers + technical staff secretaries
  supervisor_count?: number; // Independent count of booked faculty supervisors
  required_supervisors?: number; // Computed dynamically from zones & N (no room names leaked)
  secretary_count?: number;
  updated_at?: any;
}

export interface ExamSlot {
  id: string;
  course_name: string;
  exam_date: string;
  start_time: string;
  end_time: string;
  session_type: 'morning' | 'evening';
  required_invigilators: number;
  current_invigilators?: number; // Track current regular/technical bookings
  location?: string;
  academic_year: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  duration_hours?: number; // Duration of exam in hours (e.g. 1, 2, 3, 4, 5)
  exam_start_at?: any; // Firestore UTC Timestamp for server-side unlock checks
  isDeleted?: boolean;

  // Room config fields (stored in admin-only slot_rooms after security sync; kept optional for legacy fallback)
  observers_per_room?: number;
  has_studios?: boolean;
  studios_from?: number;
  studios_to?: number;
  has_lobbies?: boolean;
  lobbies_from?: number;
  lobbies_to?: number;
  has_basements?: boolean;
  basements_from?: number;
  basements_to?: number;
  has_halls?: boolean;
  halls_from?: number;
  halls_to?: number;
  has_expansions?: boolean;
  expansions_from?: number;
  expansions_to?: number;
  room_ranges?: RoomRange[];
  student_distribution?: { student_name: string; room: string; exam_number?: string }[];
  exam_results?: StudentExamResult[];
}

export interface Booking {
  id: string;
  student_id: string;
  slot_id: string;
  booked_hours: number;
  student_name: string;
  course_name: string;
  exam_date: string;
  attended?: boolean;
  attendance_status?: 'present' | 'absent' | 'pending';
  admin_notes?: string;
  createdAt?: string;
  observer_type?: ObserverType;
  observer_rank?: ObserverRank | string;
  is_swapped?: boolean;
  swapped_with?: string;
  swapped_at?: any;
}

export interface AppSettings {
  registration_open: boolean;
  registration_start: string;
  registration_end: string;
  exam_start: string;
  exam_end: string;
  default_required_hours: number;
  app_logo_url?: string;
  reset_password?: string;
  security_code?: string;
  profiles_locked?: boolean;
  trim_hours_duration?: number;
  trim_hours_deadline?: string | null;
  trim_hours_target?: number | null;
  trim_hours_started_at?: string | null;
  trim_hours_processed?: boolean;
  show_public_schedule?: boolean;
  show_public_results?: boolean;
  global_settings_version?: number;
  developer_fb_link?: string;
  distribution_unlock_hours?: number;
  observer_room_unlock_hours?: number;
  observer_room_visibility_mode?: ObserverRoomVisibilityMode;
  exam_timezone_offset_minutes?: number;

  // Swap settings
  swap_max_per_observer?: number;
  swap_min_hours_before_exam?: number;

  // Vice Dean for Administrative Affairs settings (also accessible to Super Admin)
  rank_required_hours?: Record<string, number>;
  faculty_rooms_per_supervisor?: number;
  faculty_weekly_balance_enabled?: boolean;
  technical_weekly_balance_enabled?: boolean;
}

export interface StudentExamResult {
  student_name: string;
  exam_number: string;
  course_name: string;
  practical_grade: number;
  theory_grade: number;
  final_score: number;
  status: string; // 'ناجح' | 'راسب'
}

export interface GroupNote {
  id: string;
  content: string;
  admin_name: string;
  admin_id: string;
  timestamp: any;
}

export interface SwapOffer {
  id: string;
  offered_by_id: string;
  offered_by_name: string;
  offered_booking_id: string;
  offered_slot_id: string;
  offered_slot_name: string;
  offered_slot_date: string;
  offered_slot_start: string;
  offered_slot_end: string;
  offered_slot_duration: number;
  created_at: any;
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled';
}

export interface SwapRequest {
  id: string;
  mode: 'public' | 'direct';
  from_student_id: string;
  from_student_name: string;
  from_observer_type?: ObserverType;
  from_canonical_type?: CanonicalObserverType;
  from_booking_id: string;
  from_slot_id: string;
  from_slot_name: string;
  from_slot_date: string;
  from_slot_start: string;
  from_slot_end: string;
  from_slot_duration: number;
  to_student_id?: string;
  to_student_name?: string;
  to_swap_code?: string;
  status: 'pending' | 'accepted' | 'cancelled' | 'rejected';
  offers?: SwapOffer[];
  accepted_offer_id?: string;
  created_at: any;
  updated_at?: any;
}

export interface ArchiveCycle {
  id: string;
  cycle_title: string;
  start_date?: string;
  end_date?: string;
  archived_at: any;
  archived_by_uid: string;
  archived_by_name: string;
  archived_by_email: string;
  slots_count: number;
  bookings_count: number;
  observers_count: number;
  total_hours: number;
  slots_snapshot: ExamSlot[];
  bookings_snapshot: Booking[];
  students_snapshot: UserProfile[];
  settings_snapshot?: Partial<AppSettings>;
}

export interface AuditLogEntry {
  id?: string;
  timestamp: any;
  actor_uid: string;
  actor_name: string;
  actor_email?: string;
  actor_role: string;
  action_type:
    | 'role_change'
    | 'rank_hours_change'
    | 'delete_booking'
    | 'delete_slot'
    | 'delete_student'
    | 'security_password_change'
    | 'swap_settings_change'
    | 'reset_program'
    | 'delete_archive'
    | 'slot_swap'
    | 'system_maintenance';
  summary: string;
  details?: Record<string, any>;
}
