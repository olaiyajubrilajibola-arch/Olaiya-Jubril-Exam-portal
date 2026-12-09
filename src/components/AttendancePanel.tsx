import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertCircle,
  BookOpen,
  CalendarCheck2,
  CheckCircle2,
  Download,
  Printer,
  Save,
  Search,
  Sparkles,
  UserPlus,
} from 'lucide-react';
import { db } from '../firebase';
import {
  AcademicClass,
  AttendanceRecord,
  AttendanceStatus,
  buildAttendanceId,
  buildRosterId,
  ExamAttempt,
  ExamSession,
  RosterStudent,
  sanitizeId,
  UserProfile,
} from '../types';
import {
  ATTENDANCE_STATUS_META,
  ATTENDANCE_STATUS_ORDER,
  downloadAttendanceCsv,
  getTodayDateKey,
  resolveStudentAttendanceKey,
} from '../utils/attendance';
import { ensureClassDocumentExists, groupClassesByCurriculum } from '../utils/schoolData';

interface AttendancePanelProps {
  profile: UserProfile;
  classList: AcademicClass[];
  selectedClassId: string;
  onChangeClassId: (code: string) => void;
  rosters: RosterStudent[];
  attempts: ExamAttempt[];
  examSessions: ExamSession[];
}

interface MergedAttendanceRow {
  recordId: string;
  studentKey: string;
  studentUid: string;
  studentName: string;
  status: AttendanceStatus;
  topicTaught: string;
  subject: string;
  notes: string;
  autoMarked: boolean;
  autoSource: string;
  existsInDb: boolean;
  hasActivityToday: boolean;
  activityTopicSuggestion: string;
  existingRecord?: AttendanceRecord;
}

function toDateKey(ts: unknown): string {
  if (!ts || typeof ts !== 'object') return '';
  if ('toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    return getTodayDateKey((ts as { toDate: () => Date }).toDate());
  }
  return '';
}

export const AttendancePanel: React.FC<AttendancePanelProps> = ({
  profile,
  classList,
  selectedClassId,
  onChangeClassId,
  rosters,
  attempts,
  examSessions,
}) => {
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayDateKey());
  const [selectedSubject, setSelectedSubject] = useState<string>('General');
  const [searchQuery, setSearchQuery] = useState('');
  const [classTopicDraft, setClassTopicDraft] = useState('');
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [autoMarking, setAutoMarking] = useState(false);
  const [addingStudent, setAddingStudent] = useState(false);
  const [newStudentName, setNewStudentName] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [edits, setEdits] = useState<
    Record<
      string,
      {
        status?: AttendanceStatus;
        topicTaught?: string;
        notes?: string;
        subject?: string;
      }
    >
  >({});

  const groupedClasses = useMemo(() => groupClassesByCurriculum(classList), [classList]);

  const currentClassSubjects = useMemo(() => {
    const found = classList.find((c) => c.code === selectedClassId);
    const list = found?.subjects || ['Mathematics', 'English Language', 'Science'];
    return ['General', ...list.filter((s) => s !== 'General')];
  }, [classList, selectedClassId]);

  useEffect(() => {
    setLoading(true);
    const attQuery = query(
      collection(db, 'attendance'),
      where('date', '==', selectedDate),
      where('classId', '==', selectedClassId)
    );
    const unsub = onSnapshot(
      attQuery,
      (snap) => {
        setRecords(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AttendanceRecord, 'id'>) }))
        );
        setLoading(false);
      },
      (err) => {
        console.error('Failed to sync attendance records:', err);
        setLoading(false);
      }
    );
    return () => unsub();
  }, [selectedDate, selectedClassId]);

  useEffect(() => {
    setEdits({});
    setStatusMessage(null);
    setErrorMessage(null);
  }, [selectedDate, selectedClassId]);

  const activityByStudent = useMemo(() => {
    const map = new Map<string, { subject: string; topic: string; uid: string; name: string }>();

    for (const sess of examSessions) {
      if (sess.classId !== selectedClassId) continue;
      const startedKey = sess.startedAtMs ? getTodayDateKey(new Date(sess.startedAtMs)) : toDateKey(sess.startedAt);
      const updatedKey = toDateKey(sess.updatedAt);
      if (startedKey !== selectedDate && updatedKey !== selectedDate) continue;

      const key = resolveStudentAttendanceKey(sess.studentUid, sess.studentName);
      map.set(key, {
        subject: sess.subject || 'General',
        topic: `${sess.subject}: ${sess.examTitle}`,
        uid: sess.studentUid,
        name: sess.studentName,
      });
    }

    for (const att of attempts) {
      if (att.classId !== selectedClassId) continue;
      if (toDateKey(att.submittedAt) !== selectedDate) continue;
      const key = resolveStudentAttendanceKey(att.studentUid, att.studentName);
      map.set(key, {
        subject: att.subject || 'General',
        topic: `${att.subject}: ${att.examTitle}`,
        uid: att.studentUid,
        name: att.studentName,
      });
    }

    return map;
  }, [examSessions, attempts, selectedClassId, selectedDate]);

  const mergedRows = useMemo<MergedAttendanceRow[]>(() => {
    const byStudentKey = new Map<string, MergedAttendanceRow>();
    const uidToKey = new Map<string, string>();
    const nameToKey = new Map<string, string>();

    const classRosters = rosters.filter((r) => r.classId === selectedClassId);
    for (const r of classRosters) {
      const studentKey = resolveStudentAttendanceKey(r.linkedUid || '', r.fullName);
      const recordId = buildAttendanceId(selectedDate, selectedClassId, studentKey);
      const activity =
        activityByStudent.get(studentKey) ||
        (r.linkedUid ? activityByStudent.get(sanitizeId(r.linkedUid)) : undefined);
      byStudentKey.set(studentKey, {
        recordId,
        studentKey,
        studentUid: r.linkedUid || sanitizeId(`stu_${r.fullName.trim().toLowerCase()}`),
        studentName: r.fullName,
        status: activity ? 'PR' : 'PR',
        topicTaught: activity?.topic || '',
        subject: activity?.subject || selectedSubject,
        notes: '',
        autoMarked: Boolean(activity),
        autoSource: activity ? 'cbt_exam' : 'manual',
        existsInDb: false,
        hasActivityToday: Boolean(activity),
        activityTopicSuggestion: activity?.topic || '',
      });
      if (r.linkedUid) uidToKey.set(r.linkedUid, studentKey);
      nameToKey.set(r.fullName.trim().toLowerCase(), studentKey);
    }

    for (const [, act] of activityByStudent.entries()) {
      const key = resolveStudentAttendanceKey(act.uid, act.name);
      const existingMatch =
        byStudentKey.get(key) ||
        (act.uid && uidToKey.get(act.uid) ? byStudentKey.get(uidToKey.get(act.uid)!) : undefined) ||
        byStudentKey.get(nameToKey.get(act.name.trim().toLowerCase()) || '');

      if (!existingMatch) {
        const recordId = buildAttendanceId(selectedDate, selectedClassId, key);
        byStudentKey.set(key, {
          recordId,
          studentKey: key,
          studentUid: act.uid,
          studentName: act.name,
          status: 'PR',
          topicTaught: act.topic,
          subject: act.subject,
          notes: '',
          autoMarked: true,
          autoSource: 'cbt_exam',
          existsInDb: false,
          hasActivityToday: true,
          activityTopicSuggestion: act.topic,
        });
        if (act.uid) uidToKey.set(act.uid, key);
        nameToKey.set(act.name.trim().toLowerCase(), key);
      }
    }

    for (const rec of records) {
      const normName = rec.studentName.trim().toLowerCase();
      const matchedKey = byStudentKey.has(rec.studentKey)
        ? rec.studentKey
        : (rec.studentUid && uidToKey.get(rec.studentUid)) || nameToKey.get(normName);

      if (matchedKey && matchedKey !== rec.studentKey) {
        byStudentKey.delete(matchedKey);
      }
      const act =
        activityByStudent.get(rec.studentKey) ||
        (rec.studentUid ? activityByStudent.get(sanitizeId(rec.studentUid)) : undefined);

      byStudentKey.set(rec.studentKey, {
        recordId: rec.id,
        studentKey: rec.studentKey,
        studentUid: rec.studentUid,
        studentName: rec.studentName,
        status: rec.status,
        topicTaught: rec.topicTaught || '',
        subject: rec.subject || selectedSubject,
        notes: rec.notes || '',
        autoMarked: rec.autoMarked,
        autoSource: rec.autoSource || (rec.autoMarked ? 'student_login' : 'manual'),
        existsInDb: true,
        hasActivityToday: Boolean(act) || rec.autoMarked,
        activityTopicSuggestion: act?.topic || rec.topicTaught || '',
        existingRecord: rec,
      });
    }

    return Array.from(byStudentKey.values()).sort((a, b) =>
      a.studentName.localeCompare(b.studentName)
    );
  }, [rosters, records, activityByStudent, selectedClassId, selectedDate, selectedSubject]);

  const effectiveRows = useMemo(() => {
    return mergedRows.map((row) => {
      const edit = edits[row.studentKey];
      return {
        ...row,
        status: edit?.status ?? row.status,
        topicTaught: edit?.topicTaught ?? row.topicTaught,
        notes: edit?.notes ?? row.notes,
        subject: edit?.subject ?? row.subject,
        isDirty: Boolean(edit),
      };
    });
  }, [mergedRows, edits]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return effectiveRows;
    return effectiveRows.filter(
      (r) =>
        r.studentName.toLowerCase().includes(q) ||
        r.topicTaught.toLowerCase().includes(q) ||
        r.status.toLowerCase().includes(q)
    );
  }, [effectiveRows, searchQuery]);

  const summaryCounts = useMemo(() => {
    const counts: Record<AttendanceStatus, number> = { PR: 0, AB: 0, RE: 0, LE: 0 };
    for (const r of effectiveRows) {
      counts[r.status] = (counts[r.status] || 0) + 1;
    }
    return counts;
  }, [effectiveRows]);

  const dirtyCount = useMemo(() => Object.keys(edits).length, [edits]);

  const setStudentEdit = (
    studentKey: string,
    patch: Partial<{
      status: AttendanceStatus;
      topicTaught: string;
      notes: string;
      subject: string;
    }>
  ) => {
    setEdits((prev) => ({
      ...prev,
      [studentKey]: {
        ...prev[studentKey],
        ...patch,
      },
    }));
  };

  const handleApplyClassTopic = (onlyEmpty: boolean) => {
    const clean = classTopicDraft.trim().slice(0, 300);
    if (!clean) {
      setErrorMessage('Enter a topic in the Class Topic Taught box first.');
      return;
    }
    setErrorMessage(null);
    setEdits((prev) => {
      const next = { ...prev };
      for (const row of effectiveRows) {
        if (onlyEmpty && row.topicTaught.trim()) continue;
        next[row.studentKey] = {
          ...next[row.studentKey],
          topicTaught: clean,
          subject: next[row.studentKey]?.subject ?? selectedSubject,
        };
      }
      return next;
    });
    setStatusMessage(
      onlyEmpty
        ? `Filled empty daily topic fields with "${clean}". Click Save Attendance to record.`
        : `Applied daily topic "${clean}" to all ${effectiveRows.length} student row(s). Click Save Attendance to record.`
    );
  };

  const handleSaveRows = async (targetRows: typeof effectiveRows) => {
    if (targetRows.length === 0) return;
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      await ensureClassDocumentExists(selectedClassId, profile.uid);
      const batch = writeBatch(db);
      const markerName = profile.displayName.trim().slice(0, 100) || 'Teacher';

      for (const row of targetRows) {
        const ref = doc(db, 'attendance', row.recordId);
        const edit = edits[row.studentKey];
        const statusChanged = edit?.status !== undefined && edit.status !== row.existingRecord?.status;
        const nextAutoMarked = statusChanged ? false : row.existingRecord ? row.autoMarked : false;
        const nextAutoSource = statusChanged ? 'manual' : row.autoSource || 'manual';

        const payload = {
          date: selectedDate,
          classId: selectedClassId,
          subject: (row.subject || selectedSubject || 'General').trim().slice(0, 80),
          studentKey: row.studentKey,
          studentUid: (row.studentUid || '').slice(0, 128),
          studentName: row.studentName.trim().slice(0, 100),
          status: row.status,
          topicTaught: row.topicTaught.trim().slice(0, 300),
          notes: row.notes.trim().slice(0, 300),
          autoMarked: nextAutoMarked,
          autoSource: nextAutoSource.slice(0, 80),
          markedBy: profile.uid,
          markedByName: markerName,
          updatedAt: serverTimestamp(),
        };

        if (row.existsInDb) {
          batch.update(ref, payload);
        } else {
          batch.set(ref, {
            ...payload,
            createdAt: serverTimestamp(),
          });
        }
      }

      await batch.commit();
      if (targetRows.length === effectiveRows.length || targetRows.every((r) => edits[r.studentKey])) {
        setEdits((prev) => {
          const next = { ...prev };
          targetRows.forEach((r) => delete next[r.studentKey]);
          return next;
        });
      }
      setStatusMessage(
        `Saved ${targetRows.length} attendance & daily topic record(s) for ${selectedClassId} (${selectedDate}).`
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to save attendance register changes.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleAutoMarkFromActivity = async () => {
    if (effectiveRows.length === 0) {
      setErrorMessage('Add or enroll students in this class before running auto-attendance.');
      return;
    }

    setAutoMarking(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      await ensureClassDocumentExists(selectedClassId, profile.uid);
      const batch = writeBatch(db);
      const markerName = profile.displayName.trim().slice(0, 100) || 'Teacher';
      let updatedCount = 0;

      for (const row of effectiveRows) {
        // Respect explicit manual teacher marks for AB/RE/LE or manually saved records unless missing
        if (row.existsInDb && !row.autoMarked && !row.hasActivityToday) {
          continue;
        }
        const nextStatus: AttendanceStatus = row.hasActivityToday
          ? 'PR'
          : row.existsInDb
            ? row.status
            : 'AB';
        const nextTopic = (
          row.topicTaught.trim() ||
          row.activityTopicSuggestion ||
          classTopicDraft.trim() ||
          (nextStatus === 'PR' ? `${selectedSubject} Class Session` : '')
        ).slice(0, 300);

        const ref = doc(db, 'attendance', row.recordId);
        const payload = {
          date: selectedDate,
          classId: selectedClassId,
          subject: (row.subject || selectedSubject || 'General').trim().slice(0, 80),
          studentKey: row.studentKey,
          studentUid: (row.studentUid || '').slice(0, 128),
          studentName: row.studentName.trim().slice(0, 100),
          status: nextStatus,
          topicTaught: nextTopic,
          notes: row.notes.trim().slice(0, 300),
          autoMarked: true,
          autoSource: row.hasActivityToday ? 'cbt_exam' : 'teacher_auto',
          markedBy: profile.uid,
          markedByName: markerName,
          updatedAt: serverTimestamp(),
        };

        if (row.existsInDb) {
          batch.update(ref, payload);
        } else {
          batch.set(ref, {
            ...payload,
            createdAt: serverTimestamp(),
          });
        }
        updatedCount++;
      }

      if (updatedCount > 0) {
        await batch.commit();
        setEdits({});
      }

      const activePresent = effectiveRows.filter((r) => r.hasActivityToday).length;
      setStatusMessage(
        `Auto-marked ${updatedCount} student(s) for ${selectedClassId} (${selectedDate}): ${activePresent} marked PR from portal/CBT activity${
          updatedCount - activePresent > 0
            ? `, ${updatedCount - activePresent} defaulted to AB (no portal activity yet)`
            : ''
        }.`
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to complete auto-attendance marking.'
      );
    } finally {
      setAutoMarking(false);
    }
  };

  const handleAddStudentToRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newStudentName.trim();
    if (clean.length < 2) return;

    setAddingStudent(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await ensureClassDocumentExists(selectedClassId, profile.uid);
      const normalizedKey = sanitizeId(clean.toLowerCase());
      const rosterId = buildRosterId(selectedClassId, `name_${normalizedKey}`);
      const studentUid = sanitizeId(`stu_${normalizedKey}`);
      await setDoc(doc(db, 'rosters', rosterId), {
        admissionNo: '',
        fullName: clean.slice(0, 100),
        classId: selectedClassId,
        linkedUid: studentUid,
        isActive: true,
        createdBy: profile.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setNewStudentName('');
      setStatusMessage(`Added ${clean} to ${selectedClassId} daily attendance register.`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not add student to register.');
    } finally {
      setAddingStudent(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Auto Attendance &amp; Daily Topic Register
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Students checking into the portal or taking CBT assessments are auto-marked Present (PR). Record PR, AB, RE, or LE alongside the daily topic taught for each student.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={autoMarking || effectiveRows.length === 0}
            onClick={() => void handleAutoMarkFromActivity()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {autoMarking ? 'Auto-Marking...' : 'Auto-Mark Activity'}
          </button>
          <button
            type="button"
            disabled={saving || effectiveRows.length === 0}
            onClick={() => void handleSaveRows(effectiveRows)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Save className="w-3.5 h-3.5" />
            {saving
              ? 'Saving...'
              : dirtyCount > 0
                ? `Save Changes (${dirtyCount})`
                : 'Save All Attendance'}
          </button>
          <button
            type="button"
            onClick={() =>
              downloadAttendanceCsv(selectedDate, selectedClassId, effectiveRows)
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
          >
            <Printer className="w-3.5 h-3.5" />
            Print
          </button>
        </div>
      </div>

      {errorMessage && (
        <div className="no-print p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {statusMessage && (
        <div className="no-print p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800 flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Status Legend + Live Counters */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-medium text-slate-500">Enrolled Students</p>
          <p className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {effectiveRows.length}
          </p>
        </div>
        {ATTENDANCE_STATUS_ORDER.map((code) => {
          const meta = ATTENDANCE_STATUS_META[code];
          return (
            <div key={code} className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700">{meta.label}</span>
                <span
                  className={`px-1.5 py-0.5 text-[11px] font-mono font-bold rounded border ${meta.badgeClass}`}
                >
                  {code}
                </span>
              </div>
              <p className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                {summaryCounts[code]}
              </p>
            </div>
          );
        })}
      </div>

      {/* Filters & Class Topic Quick-Fill */}
      <section className="no-print bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Date</label>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value || getTodayDateKey())}
              className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Class / Track</label>
            <select
              value={selectedClassId}
              onChange={(e) => onChangeClassId(e.target.value)}
              className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              {groupedClasses.map((group) => (
                <optgroup key={group.id} label={group.label}>
                  {group.classes.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} — {c.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Subject</label>
            <select
              value={selectedSubject}
              onChange={(e) => setSelectedSubject(e.target.value)}
              className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              {currentClassSubjects.map((subj) => (
                <option key={subj} value={subj}>
                  {subj}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Search Register</label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Student name, PR/AB, topic..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              />
            </div>
          </div>
        </div>

        <div className="pt-4 border-t border-slate-100 grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
          <div className="lg:col-span-6">
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Daily Class Topic Taught (Quick-Fill for Multiple Students)
            </label>
            <div className="flex flex-wrap sm:flex-nowrap gap-2">
              <input
                type="text"
                maxLength={300}
                value={classTopicDraft}
                onChange={(e) => setClassTopicDraft(e.target.value)}
                placeholder="e.g., Simultaneous Equations & Word Problems"
                className="flex-1 min-w-[200px] px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              />
              <button
                type="button"
                onClick={() => handleApplyClassTopic(true)}
                className="px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg whitespace-nowrap shrink-0"
              >
                Fill Empty
              </button>
              <button
                type="button"
                onClick={() => handleApplyClassTopic(false)}
                className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap shrink-0"
              >
                Apply to All
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => void handleAddStudentToRegister(e)}
            className="lg:col-span-6 flex flex-wrap sm:flex-nowrap gap-2 items-end"
          >
            <div className="flex-1 min-w-[180px]">
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Add Student to {selectedClassId} Register
              </label>
              <input
                type="text"
                value={newStudentName}
                onChange={(e) => setNewStudentName(e.target.value)}
                placeholder="Enter student full name..."
                className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              />
            </div>
            <button
              type="submit"
              disabled={addingStudent || newStudentName.trim().length < 2}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
            >
              <UserPlus className="w-3.5 h-3.5 text-blue-700" />
              {addingStudent ? 'Adding...' : 'Add Student'}
            </button>
          </form>
        </div>
      </section>

      {/* Register Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CalendarCheck2 className="w-4 h-4 text-blue-700" />
            <h2 className="font-display text-sm font-bold text-slate-900">
              {selectedClassId} Register · {selectedDate}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
            <span>
              <strong className="font-mono text-emerald-700">PR</strong> Present
            </span>
            <span>
              <strong className="font-mono text-red-700">AB</strong> Absent
            </span>
            <span>
              <strong className="font-mono text-amber-700">RE</strong> Rescheduled
            </span>
            <span>
              <strong className="font-mono text-indigo-700">LE</strong> Left
            </span>
          </div>
        </div>

        {loading ? (
          <div className="p-8 text-sm text-slate-500">Loading attendance register...</div>
        ) : filteredRows.length === 0 ? (
          <div className="p-10 text-center">
            <BookOpen className="w-8 h-8 text-slate-400 mx-auto mb-3" />
            <h3 className="font-display text-base font-semibold text-slate-900">
              No Students Found for {selectedClassId}
            </h3>
            <p className="text-sm text-slate-500 mt-1">
              Students automatically appear here when they sign into {selectedClassId}, or add them manually above.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="py-3 px-4">Student</th>
                  <th className="py-3 px-4">Attendance (PR / AB / RE / LE)</th>
                  <th className="py-3 px-4 min-w-[260px]">Daily Topic Taught (For This Student)</th>
                  <th className="py-3 px-4 min-w-[160px]">Notes (Optional)</th>
                  <th className="no-print py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredRows.map((row) => (
                  <tr
                    key={row.studentKey}
                    className={row.isDirty ? 'bg-blue-50/30' : 'hover:bg-slate-50/70'}
                  >
                    <td className="py-3.5 px-4 align-top">
                      <p className="font-semibold text-slate-900">{row.studentName}</p>
                      <div className="flex flex-wrap items-center gap-2 mt-1 text-xs">
                        {row.hasActivityToday ? (
                          <span className="text-emerald-700 font-medium">
                            Auto-detected today
                          </span>
                        ) : row.existsInDb ? (
                          <span className="text-slate-500">
                            {row.autoMarked ? 'Auto-marked' : 'Teacher marked'}
                          </span>
                        ) : (
                          <span className="text-amber-700">Not saved yet</span>
                        )}
                      </div>
                    </td>

                    <td className="py-3.5 px-4 align-top">
                      <div className="inline-flex items-center gap-1.5" role="group" aria-label={`Attendance status for ${row.studentName}`}>
                        {ATTENDANCE_STATUS_ORDER.map((code) => {
                          const meta = ATTENDANCE_STATUS_META[code];
                          const isSelected = row.status === code;
                          return (
                            <button
                              key={code}
                              type="button"
                              title={meta.label}
                              onClick={() => setStudentEdit(row.studentKey, { status: code })}
                              className={`px-2.5 py-1.5 text-xs font-mono font-bold rounded-md border transition-colors ${
                                isSelected ? meta.activeClass : meta.buttonClass
                              }`}
                            >
                              {code}
                            </button>
                          );
                        })}
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1">
                        {ATTENDANCE_STATUS_META[row.status].label}
                      </p>
                    </td>

                    <td className="py-3.5 px-4 align-top">
                      <input
                        type="text"
                        maxLength={300}
                        value={row.topicTaught}
                        onChange={(e) =>
                          setStudentEdit(row.studentKey, { topicTaught: e.target.value })
                        }
                        placeholder="Enter topic taught today to this student..."
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </td>

                    <td className="py-3.5 px-4 align-top">
                      <input
                        type="text"
                        maxLength={300}
                        value={row.notes}
                        onChange={(e) =>
                          setStudentEdit(row.studentKey, { notes: e.target.value })
                        }
                        placeholder="e.g., Rescheduled 4pm..."
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </td>

                    <td className="no-print py-3.5 px-4 align-top text-right">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSaveRows([row])}
                        className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 ${
                          row.isDirty || !row.existsInDb
                            ? 'text-white bg-blue-700 hover:bg-blue-800'
                            : 'text-slate-700 bg-white border border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        <Save className="w-3.5 h-3.5" />
                        Save
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
