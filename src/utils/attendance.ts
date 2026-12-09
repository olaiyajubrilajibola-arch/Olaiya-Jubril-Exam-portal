import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import {
  AttendanceRecord,
  AttendanceStatus,
  buildAttendanceId,
  sanitizeId,
} from '../types';

export const ATTENDANCE_STATUS_META: Record<
  AttendanceStatus,
  {
    code: AttendanceStatus;
    label: string;
    shortLabel: string;
    buttonClass: string;
    activeClass: string;
    badgeClass: string;
  }
> = {
  PR: {
    code: 'PR',
    label: 'Present',
    shortLabel: 'PR · Present',
    buttonClass: 'border-slate-200 bg-white text-slate-700 hover:bg-emerald-50 hover:border-emerald-300',
    activeClass: 'border-emerald-600 bg-emerald-600 text-white shadow-sm',
    badgeClass: 'text-emerald-800 bg-emerald-50 border-emerald-200',
  },
  AB: {
    code: 'AB',
    label: 'Absent',
    shortLabel: 'AB · Absent',
    buttonClass: 'border-slate-200 bg-white text-slate-700 hover:bg-red-50 hover:border-red-300',
    activeClass: 'border-red-600 bg-red-600 text-white shadow-sm',
    badgeClass: 'text-red-800 bg-red-50 border-red-200',
  },
  RE: {
    code: 'RE',
    label: 'Rescheduled',
    shortLabel: 'RE · Rescheduled',
    buttonClass: 'border-slate-200 bg-white text-slate-700 hover:bg-amber-50 hover:border-amber-300',
    activeClass: 'border-amber-600 bg-amber-600 text-white shadow-sm',
    badgeClass: 'text-amber-800 bg-amber-50 border-amber-200',
  },
  LE: {
    code: 'LE',
    label: 'Left',
    shortLabel: 'LE · Left',
    buttonClass: 'border-slate-200 bg-white text-slate-700 hover:bg-indigo-50 hover:border-indigo-300',
    activeClass: 'border-indigo-700 bg-indigo-700 text-white shadow-sm',
    badgeClass: 'text-indigo-800 bg-indigo-50 border-indigo-200',
  },
};

export const ATTENDANCE_STATUS_ORDER: AttendanceStatus[] = ['PR', 'AB', 'RE', 'LE'];

export function getTodayDateKey(date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function resolveStudentAttendanceKey(
  studentUid: string,
  studentName: string
): string {
  if (studentUid && studentUid.trim()) {
    return sanitizeId(studentUid.trim());
  }
  return sanitizeId(`stu_${studentName.trim().toLowerCase()}`);
}

export async function autoMarkStudentAttendance(params: {
  studentUid: string;
  studentName: string;
  classId: string;
  subject?: string;
  topicTaught?: string;
  autoSource: 'student_login' | 'cbt_exam';
}): Promise<void> {
  const cleanClassId = sanitizeId(params.classId || 'SS2');
  const cleanUid = sanitizeId(params.studentUid || '');
  const cleanName = (params.studentName || '').trim().slice(0, 100);
  if (!cleanUid || !cleanName || cleanClassId.length < 2) return;

  const date = getTodayDateKey();
  const studentKey = resolveStudentAttendanceKey(cleanUid, cleanName);
  const recordId = buildAttendanceId(date, cleanClassId, studentKey);
  const ref = doc(db, 'attendance', recordId);

  try {
    const snap = await getDoc(ref);
    const nextSubject = (params.subject || 'General').trim().slice(0, 80);
    const nextTopic = (params.topicTaught || 'Portal Check-in').trim().slice(0, 300);

    if (!snap.exists()) {
      await setDoc(ref, {
        date,
        classId: cleanClassId,
        subject: nextSubject,
        studentKey,
        studentUid: cleanUid,
        studentName: cleanName,
        status: 'PR',
        topicTaught: nextTopic,
        notes: '',
        autoMarked: true,
        autoSource: params.autoSource,
        markedBy: cleanUid,
        markedByName: cleanName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return;
    }

    const existing = snap.data() as Partial<AttendanceRecord>;
    // Respect manual teacher overrides (AB, RE, LE or autoMarked === false)
    if (existing.autoMarked !== true || existing.status !== 'PR') {
      return;
    }

    // Upgrade generic portal check-in topic when starting/submitting an actual CBT assessment
    if (
      params.autoSource === 'cbt_exam' &&
      existing.studentUid === cleanUid
    ) {
      await updateDoc(ref, {
        subject: nextSubject,
        topicTaught: nextTopic,
        autoSource: 'cbt_exam',
        markedByName: cleanName,
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // Non-blocking best-effort auto-attendance check-in
  }
}

export function downloadAttendanceCsv(
  date: string,
  classId: string,
  rows: Array<{
    studentName: string;
    status: AttendanceStatus;
    topicTaught: string;
    subject: string;
    notes: string;
    autoMarked: boolean;
  }>
) {
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const headers = ['Date', 'Class', 'Student Name', 'Status Code', 'Status Label', 'Subject', 'Daily Topic Taught', 'Notes', 'Marking Mode'];
  const lines = [headers.map(esc).join(',')];

  for (const row of rows) {
    lines.push(
      [
        date,
        classId,
        row.studentName,
        row.status,
        ATTENDANCE_STATUS_META[row.status].label,
        row.subject,
        row.topicTaught,
        row.notes,
        row.autoMarked ? 'Automatic' : 'Teacher Marked',
      ]
        .map(esc)
        .join(',')
    );
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${classId}_attendance_${date}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
