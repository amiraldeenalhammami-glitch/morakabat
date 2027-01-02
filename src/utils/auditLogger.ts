import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { AuditLogEntry, UserRole } from '../types';

export interface LogActor {
  uid: string;
  name: string;
  email?: string;
  role: UserRole | string;
}

export async function logAuditEvent(
  actor: LogActor,
  action_type: AuditLogEntry['action_type'],
  summary: string,
  details?: Record<string, any>
): Promise<void> {
  try {
    const cleanDetails: Record<string, any> = {};
    if (details) {
      for (const [key, val] of Object.entries(details)) {
        if (val !== undefined) cleanDetails[key] = val;
      }
    }

    await addDoc(collection(db, 'audit_logs'), {
      timestamp: serverTimestamp(),
      actor_uid: actor.uid,
      actor_name: actor.name || 'مستخدم غير معروف',
      actor_email: actor.email || '',
      actor_role: actor.role || 'observer',
      action_type,
      summary,
      details: cleanDetails,
    });
  } catch (err) {
    // Fail-safe: don't block user operation if logging has transient error
    console.error('Failed to write audit log:', err);
  }
}
