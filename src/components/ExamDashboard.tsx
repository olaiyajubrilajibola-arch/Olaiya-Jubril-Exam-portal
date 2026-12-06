import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  doc,
  getDocs,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  Lock,
  PauseCircle,
  Play,
  Plus,
  RotateCcw,
  Search,
  Timer,
  Users,
  XCircle,
} from 'lucide-react';
import { db } from '../firebase';
import {
  AssessmentType,
  Exam,
  ExamAttempt,
  ExamSession,
  getAssessmentTypeLabel,
  getExamMaxMarks,
  RosterStudent,
  UserProfile,
} from '../types';
import { formatDuration, formatTimestamp } from '../utils/schoolData';

interface ExamDashboardProps {
  profile: UserProfile;
  exams: Exam[];
  attempts: ExamAttempt[];
  rosters: RosterStudent[];
  examSessions: ExamSession[];
  initialExamId?: string | null;
  onNavigateToConverter?: () => void;
  onNavigateToBroadsheet?: (classId: string, subject: string) => void;
  onGradeAttempt?: (attempt: ExamAttempt) => void;
}

type ExamFilter = 'all' | 'published' | 'draft' | 'closed';
type CandidateFilter = 'all' | 'in_progress' | 'submitted' | 'closed_by_teacher' | 'not_started';

interface CandidateProgressRow {
  rowKey: string;
  examId: string;
  examTitle: string;
  subject: string;
  classId: string;
  assessmentType?: AssessmentType;
  maxMarks?: number;
  studentUid: string;
  studentName: string;
  admissionNo: string;
  status: 'in_progress' | 'submitted' | 'closed_by_teacher' | 'not_started';
  answeredCount: number;
  totalQuestions: number;
  currentQuestionIndex: number;
  flaggedCount: number;
  endsAtMs: number;
  startedAtMs: number;
  examScore: number | null;
  autoSubmitted: boolean;
  submissionReason?: string;
  closedReason: string;
  session?: ExamSession;
  attempt?: ExamAttempt;
  updatedAt?: unknown;
}

function formatRelativeTime(ts: unknown, nowMs: number): string {
  if (!ts) return 'Just now';
  if (
    typeof ts === 'object' &&
    ts !== null &&
    'toMillis' in ts &&
    typeof (ts as { toMillis: () => number }).toMillis === 'function'
  ) {
    const diffSec = Math.max(0, Math.floor((nowMs - (ts as { toMillis: () => number }).toMillis()) / 1000));
    if (diffSec < 10) return 'Just now';
    if (diffSec < 60) return `${diffSec}s ago`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    return formatTimestamp(ts);
  }
  return 'Just now';
}

export const ExamDashboard: React.FC<ExamDashboardProps> = ({
  profile,
  exams,
  attempts,
  rosters,
  examSessions,
  initialExamId,
  onNavigateToConverter,
  onNavigateToBroadsheet,
  onGradeAttempt,
}) => {
  const [examFilter, setExamFilter] = useState<ExamFilter>('all');
  const [selectedExamId, setSelectedExamId] = useState<string>(initialExamId || 'all');
  const [candidateFilter, setCandidateFilter] = useState<CandidateFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Modal state for manually closing a specific student's exam
  const [closingTarget, setClosingTarget] = useState<CandidateProgressRow | null>(null);
  const [closureReasonInput, setClosureReasonInput] = useState('Manually closed by teacher');

  // Modal state for closing an entire exam session
  const [closingExamTarget, setClosingExamTarget] = useState<Exam | null>(null);

  useEffect(() => {
    if (initialExamId) {
      setSelectedExamId(initialExamId);
    }
  }, [initialExamId]);

  // 1-second live tick for ticking candidate countdowns and relative sync timestamps
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const filteredExams = useMemo(() => {
    const sorted = [...exams].sort((a, b) => {
      const rank = { published: 0, draft: 1, closed: 2 };
      return rank[a.status] - rank[b.status];
    });
    if (examFilter === 'all') return sorted;
    return sorted.filter((e) => e.status === examFilter);
  }, [exams, examFilter]);

  const selectedExam = useMemo(
    () => (selectedExamId === 'all' ? null : exams.find((e) => e.id === selectedExamId) || null),
    [exams, selectedExamId]
  );

  // Per-exam live counts for the Exam Session Manager table
  const examStatsMap = useMemo(() => {
    const map = new Map<
      string,
      { inProgress: number; submitted: number; closedByTeacher: number }
    >();
    for (const exam of exams) {
      map.set(exam.id, { inProgress: 0, submitted: 0, closedByTeacher: 0 });
    }
    const recordedAttemptStudents = new Set<string>();
    for (const att of attempts) {
      recordedAttemptStudents.add(`${att.examId}__${att.studentUid}`);
      const bucket = map.get(att.examId);
      if (bucket) bucket.submitted += 1;
    }
    for (const sess of examSessions) {
      const bucket = map.get(sess.examId);
      if (!bucket) continue;
      const hasAttempt = recordedAttemptStudents.has(`${sess.examId}__${sess.studentUid}`);
      if (sess.status === 'in_progress' && !hasAttempt) {
        bucket.inProgress += 1;
      } else if (sess.status === 'closed_by_teacher' && !hasAttempt) {
        bucket.closedByTeacher += 1;
      } else if (sess.status === 'submitted' && !hasAttempt) {
        bucket.submitted += 1;
      }
    }
    return map;
  }, [exams, examSessions, attempts]);

  // Build merged real-time candidate progress rows
  const candidateRows = useMemo(() => {
    const targetExams = selectedExam
      ? [selectedExam]
      : exams.filter((e) => e.status === 'published' || examSessions.some((s) => s.examId === e.id));

    const targetExamIds = new Set(targetExams.map((e) => e.id));
    const examById = new Map(exams.map((e) => [e.id, e]));

    const rowsByKey = new Map<string, CandidateProgressRow>();

    // 1. Add enrolled class roster students as 'not_started' when viewing a specific exam
    if (selectedExam) {
      const classRoster = rosters.filter((r) => r.classId === selectedExam.classId && r.isActive);
      for (const student of classRoster) {
        const key = student.linkedUid
          ? `${selectedExam.id}__${student.linkedUid}`
          : `${selectedExam.id}__roster_${student.id}`;
        rowsByKey.set(key, {
          rowKey: key,
          examId: selectedExam.id,
          examTitle: selectedExam.title,
          subject: selectedExam.subject,
          classId: selectedExam.classId,
          assessmentType: selectedExam.assessmentType,
          maxMarks: getExamMaxMarks(selectedExam),
          studentUid: student.linkedUid || '',
          studentName: student.fullName,
          admissionNo: student.admissionNo,
          status: 'not_started',
          answeredCount: 0,
          totalQuestions: selectedExam.questionCount,
          currentQuestionIndex: 0,
          flaggedCount: 0,
          endsAtMs: 0,
          startedAtMs: 0,
          examScore: null,
          autoSubmitted: false,
          closedReason: '',
        });
      }
    }

    // 2. Overlay live examSessions
    for (const sess of examSessions) {
      if (!targetExamIds.has(sess.examId)) continue;
      const parentExam = examById.get(sess.examId);
      const key = `${sess.examId}__${sess.studentUid}`;
      // Remove any matching roster-only placeholder by admissionNo or studentName
      const normSessName = sess.studentName.trim().toLowerCase();
      for (const [existingKey, existingRow] of rowsByKey.entries()) {
        const matchAdNo =
          sess.admissionNo &&
          existingRow.admissionNo &&
          existingRow.admissionNo.toLowerCase() === sess.admissionNo.toLowerCase();
        const matchName =
          normSessName && existingRow.studentName.trim().toLowerCase() === normSessName;
        if (
          existingRow.examId === sess.examId &&
          existingRow.status === 'not_started' &&
          (matchAdNo || matchName) &&
          existingKey !== key
        ) {
          rowsByKey.delete(existingKey);
        }
      }

      rowsByKey.set(key, {
        rowKey: key,
        examId: sess.examId,
        examTitle: sess.examTitle,
        subject: sess.subject,
        classId: sess.classId,
        assessmentType: parentExam?.assessmentType,
        maxMarks: getExamMaxMarks(parentExam),
        studentUid: sess.studentUid,
        studentName: sess.studentName,
        admissionNo: sess.admissionNo,
        status: sess.status,
        answeredCount: sess.answeredCount,
        totalQuestions: sess.totalQuestions,
        currentQuestionIndex: sess.currentQuestionIndex,
        flaggedCount: sess.flaggedCount,
        endsAtMs: sess.endsAtMs,
        startedAtMs: sess.startedAtMs,
        examScore: null,
        autoSubmitted: false,
        closedReason: sess.closedReason,
        session: sess,
        updatedAt: sess.updatedAt,
      });
    }

    // 3. Overlay completed attempts (ensuring submitted score & reason always appear)
    for (const att of attempts) {
      if (!targetExamIds.has(att.examId)) continue;
      const key = `${att.examId}__${att.studentUid}`;
      const existing = rowsByKey.get(key);
      const parentExam = examById.get(att.examId);

      const normAttName = att.studentName.trim().toLowerCase();
      for (const [existingKey, existingRow] of rowsByKey.entries()) {
        const matchAdNo =
          att.admissionNo &&
          existingRow.admissionNo &&
          existingRow.admissionNo.toLowerCase() === att.admissionNo.toLowerCase();
        const matchName =
          normAttName && existingRow.studentName.trim().toLowerCase() === normAttName;
        if (
          existingRow.examId === att.examId &&
          existingRow.status === 'not_started' &&
          (matchAdNo || matchName) &&
          existingKey !== key
        ) {
          rowsByKey.delete(existingKey);
        }
      }

      rowsByKey.set(key, {
        rowKey: key,
        examId: att.examId,
        examTitle: att.examTitle || parentExam?.title || 'CBT Examination',
        subject: att.subject,
        classId: att.classId,
        assessmentType: att.assessmentType || parentExam?.assessmentType,
        maxMarks: att.maxMarks || getExamMaxMarks(parentExam),
        studentUid: att.studentUid,
        studentName: att.studentName,
        admissionNo: att.admissionNo,
        status: 'submitted',
        answeredCount: att.answers.filter((a) => String(a ?? '').trim().length > 0).length,
        totalQuestions: att.totalQuestions,
        currentQuestionIndex: existing?.currentQuestionIndex ?? att.totalQuestions,
        flaggedCount: existing?.flaggedCount ?? 0,
        endsAtMs: existing?.endsAtMs ?? 0,
        startedAtMs: existing?.startedAtMs ?? 0,
        examScore: att.examScore,
        autoSubmitted: Boolean(att.autoSubmitted),
        submissionReason: att.submissionReason,
        closedReason: existing?.closedReason || '',
        session: existing?.session,
        attempt: att,
        updatedAt: att.submittedAt,
      });
    }

    const orderRank: Record<CandidateProgressRow['status'], number> = {
      in_progress: 0,
      closed_by_teacher: 1,
      submitted: 2,
      not_started: 3,
    };

    return Array.from(rowsByKey.values()).sort((a, b) => {
      const rankDiff = orderRank[a.status] - orderRank[b.status];
      if (rankDiff !== 0) return rankDiff;
      return a.studentName.localeCompare(b.studentName);
    });
  }, [exams, examSessions, attempts, rosters, selectedExam]);

  const filteredCandidateRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return candidateRows.filter((row) => {
      if (candidateFilter !== 'all' && row.status !== candidateFilter) return false;
      if (!q) return true;
      return (
        row.studentName.toLowerCase().includes(q) ||
        row.admissionNo.toLowerCase().includes(q) ||
        row.examTitle.toLowerCase().includes(q) ||
        row.subject.toLowerCase().includes(q) ||
        row.classId.toLowerCase().includes(q)
      );
    });
  }, [candidateRows, candidateFilter, searchQuery]);

  // KPIs
  const activeExamsCount = useMemo(
    () => exams.filter((e) => e.status === 'published').length,
    [exams]
  );
  const inProgressCount = useMemo(
    () => candidateRows.filter((r) => r.status === 'in_progress').length,
    [candidateRows]
  );
  const submittedCount = useMemo(
    () => candidateRows.filter((r) => r.status === 'submitted').length,
    [candidateRows]
  );
  const closedByTeacherCount = useMemo(
    () => candidateRows.filter((r) => r.status === 'closed_by_teacher').length,
    [candidateRows]
  );

  const handleUpdateExamStatus = async (
    exam: Exam,
    nextStatus: 'draft' | 'published' | 'closed',
    closeActiveStudentSessions = false
  ) => {
    setBusyActionKey(`exam_status_${exam.id}`);
    setActionError(null);
    setActionNotice(null);
    try {
      const qSnap = await getDocs(
        query(collection(db, 'exams', exam.id, 'questions'), where('examId', '==', exam.id))
      );
      const batch = writeBatch(db);
      batch.update(doc(db, 'exams', exam.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      qSnap.docs.forEach((qd) => {
        batch.update(qd.ref, { examStatus: nextStatus });
      });

      let closedStudentCount = 0;
      if (closeActiveStudentSessions && nextStatus === 'closed') {
        const activeSessions = examSessions.filter(
          (s) => s.examId === exam.id && s.status === 'in_progress'
        );
        for (const sess of activeSessions) {
          batch.update(doc(db, 'examSessions', sess.id), {
            status: 'closed_by_teacher',
            closedBy: profile.uid,
            closedReason: 'Exam session closed by teacher',
            updatedAt: serverTimestamp(),
          });
          closedStudentCount++;
        }
      }

      await batch.commit();
      setClosingExamTarget(null);
      if (nextStatus === 'closed') {
        setActionNotice(
          `Closed "${exam.title}"${
            closedStudentCount > 0
              ? ` and ended ${closedStudentCount} active student session(s).`
              : '.'
          }`
        );
      } else if (nextStatus === 'published') {
        setActionNotice(`"${exam.title}" is now active and open to candidates.`);
      } else {
        setActionNotice(`"${exam.title}" moved to draft.`);
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : `Could not update status for "${exam.title}".`
      );
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleExtendExamTime = async (exam: Exam, extraMinutes: number) => {
    setBusyActionKey(`extend_exam_${exam.id}`);
    setActionError(null);
    setActionNotice(null);
    try {
      const nextDuration = Math.min(240, exam.durationMinutes + extraMinutes);
      const batch = writeBatch(db);
      batch.update(doc(db, 'exams', exam.id), {
        durationMinutes: nextDuration,
        updatedAt: serverTimestamp(),
      });

      const activeSessions = examSessions.filter(
        (s) => s.examId === exam.id && s.status === 'in_progress'
      );
      const now = Date.now();
      for (const sess of activeSessions) {
        const baseMs = Math.max(now, sess.endsAtMs);
        batch.update(doc(db, 'examSessions', sess.id), {
          endsAtMs: baseMs + extraMinutes * 60 * 1000,
          updatedAt: serverTimestamp(),
        });
      }

      await batch.commit();
      setActionNotice(
        `Added +${extraMinutes} min to "${exam.title}" (duration now ${nextDuration} min${
          activeSessions.length > 0 ? `, updated ${activeSessions.length} active timer(s)` : ''
        }).`
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : `Could not extend time for "${exam.title}".`
      );
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleConfirmCloseStudent = async () => {
    if (!closingTarget?.session) return;
    const sess = closingTarget.session;
    setBusyActionKey(`close_student_${sess.id}`);
    setActionError(null);
    setActionNotice(null);

    try {
      await updateDoc(doc(db, 'examSessions', sess.id), {
        status: 'closed_by_teacher',
        closedBy: profile.uid,
        closedReason: (closureReasonInput.trim() || 'Manually closed by teacher').slice(0, 300),
        updatedAt: serverTimestamp(),
      });

      setActionNotice(
        `Closed exam session for ${closingTarget.studentName}. Their client will lock and submit their current answers immediately.`
      );
      setClosingTarget(null);
      setClosureReasonInput('Manually closed by teacher');
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : `Could not close exam session for ${closingTarget.studentName}.`
      );
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleExtendStudentTime = async (row: CandidateProgressRow, extraMinutes: number) => {
    if (!row.session) return;
    const sess = row.session;
    setBusyActionKey(`extend_student_${sess.id}`);
    setActionError(null);
    setActionNotice(null);
    try {
      const baseMs = Math.max(Date.now(), sess.endsAtMs);
      await updateDoc(doc(db, 'examSessions', sess.id), {
        endsAtMs: baseMs + extraMinutes * 60 * 1000,
        updatedAt: serverTimestamp(),
      });
      setActionNotice(`Extended ${row.studentName}'s timer by +${extraMinutes} minutes.`);
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : `Could not extend timer for ${row.studentName}.`
      );
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleReopenStudentSession = async (row: CandidateProgressRow) => {
    if (!row.session) return;
    const sess = row.session;
    setBusyActionKey(`reopen_student_${sess.id}`);
    setActionError(null);
    setActionNotice(null);
    try {
      const nextEndsAtMs = Math.max(sess.endsAtMs, Date.now() + 10 * 60 * 1000);
      await updateDoc(doc(db, 'examSessions', sess.id), {
        status: 'in_progress',
        endsAtMs: nextEndsAtMs,
        closedBy: '',
        closedReason: '',
        updatedAt: serverTimestamp(),
      });
      setActionNotice(`Reopened ${row.studentName}'s exam session so they can resume.`);
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : `Could not reopen ${row.studentName}'s exam session.`
      );
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleCloseAllActiveForExam = async (exam: Exam) => {
    const activeSessions = examSessions.filter(
      (s) => s.examId === exam.id && s.status === 'in_progress'
    );
    if (activeSessions.length === 0) return;

    setBusyActionKey(`close_all_${exam.id}`);
    setActionError(null);
    setActionNotice(null);
    try {
      const batch = writeBatch(db);
      for (const sess of activeSessions) {
        batch.update(doc(db, 'examSessions', sess.id), {
          status: 'closed_by_teacher',
          closedBy: profile.uid,
          closedReason: 'Session ended for all active candidates by teacher',
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
      setActionNotice(
        `Manually closed ${activeSessions.length} active candidate session(s) for "${exam.title}".`
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not close active student sessions.'
      );
    } finally {
      setBusyActionKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Exam Session Dashboard & Live Monitor
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Manage active examination sessions, monitor real-time candidate progress, extend timers, or manually close exams for specific students.
          </p>
        </div>

        {onNavigateToConverter && (
          <button
            type="button"
            onClick={onNavigateToConverter}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            <Plus className="w-3.5 h-3.5" />
            Create CBT Exam
          </button>
        )}
      </div>

      {actionError && (
        <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {actionNotice && (
        <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{actionNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="text-xs font-medium text-emerald-700 hover:underline whitespace-nowrap shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 4-Column Real-Time KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Active Exams</p>
          <p className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {activeExamsCount}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            of {exams.length} total papers
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">In Progress Live</p>
          <p className="font-mono text-2xl font-bold text-blue-700 mt-1 tabular-nums">
            {inProgressCount}
          </p>
          <p className="text-xs text-slate-500 mt-1">
            {selectedExam ? selectedExam.classId : 'Across monitored exams'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Submitted & Graded</p>
          <p className="font-mono text-2xl font-bold text-emerald-700 mt-1 tabular-nums">
            {submittedCount}
          </p>
          <p className="text-xs text-slate-500 mt-1">Auto-scored CBT submissions</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Manually Closed</p>
          <p className="font-mono text-2xl font-bold text-red-700 mt-1 tabular-nums">
            {closedByTeacherCount}
          </p>
          <p className="text-xs text-slate-500 mt-1">Pending student sync</p>
        </div>
      </div>

      {/* Section 1: Exam Sessions Control Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              01. Examination Session Controls
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Select an exam below to filter the real-time student monitor, or control session availability and timing.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start sm:self-auto">
            {(
              [
                { key: 'all', label: 'All' },
                { key: 'published', label: 'Published' },
                { key: 'draft', label: 'Draft' },
                { key: 'closed', label: 'Closed' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setExamFilter(tab.key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  examFilter === tab.key
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {filteredExams.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No examinations match the selected filter. Create or publish a CBT exam to start monitoring sessions.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="py-3 px-5">Examination & Class</th>
                  <th className="py-3 px-4">Session Status</th>
                  <th className="py-3 px-4 text-right">Duration</th>
                  <th className="py-3 px-4 text-right">Live Activity</th>
                  <th className="py-3 px-5 text-right">Session Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 tabular-nums">
                {filteredExams.map((exam) => {
                  const stats = examStatsMap.get(exam.id) || {
                    inProgress: 0,
                    submitted: 0,
                    closedByTeacher: 0,
                  };
                  const isSelected = selectedExamId === exam.id;
                  const isBusy =
                    busyActionKey === `exam_status_${exam.id}` ||
                    busyActionKey === `extend_exam_${exam.id}`;

                  return (
                    <tr
                      key={exam.id}
                      className={`transition-colors ${
                        isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <td className="py-3.5 px-5">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedExamId((prev) => (prev === exam.id ? 'all' : exam.id))
                          }
                          className="text-left group"
                        >
                          <p className="font-semibold text-slate-900 group-hover:text-blue-700 transition-colors">
                            {exam.title}
                          </p>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {exam.classId} · {exam.subject} · {getAssessmentTypeLabel(exam.assessmentType)} · {getExamMaxMarks(exam)} Marks · {exam.questionCount} Qs
                          </p>
                        </button>
                      </td>
                      <td className="py-3.5 px-4">
                        {exam.status === 'published' ? (
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Active / Published
                          </span>
                        ) : exam.status === 'closed' ? (
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                            <Lock className="w-3.5 h-3.5" />
                            Closed
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
                            <PauseCircle className="w-3.5 h-3.5" />
                            Draft
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-slate-700">
                        {exam.durationMinutes} min
                      </td>
                      <td className="py-3.5 px-4 text-right text-xs text-slate-600">
                        <span className="font-semibold text-blue-700">{stats.inProgress} live</span>
                        <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                        <span className="font-semibold text-emerald-700">{stats.submitted} done</span>
                      </td>
                      <td className="py-3.5 px-5 text-right">
                        <div className="inline-flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedExamId((prev) => (prev === exam.id ? 'all' : exam.id))
                            }
                            className={`px-3 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 transition-colors ${
                              isSelected
                                ? 'bg-blue-700 border-blue-700 text-white'
                                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {isSelected ? 'Monitoring' : 'Monitor'}
                          </button>

                          {exam.status === 'published' && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy || exam.durationMinutes >= 240}
                                onClick={() => handleExtendExamTime(exam, 5)}
                                title="Add 5 minutes to exam and all active student timers"
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                              >
                                <Timer className="w-3.5 h-3.5" />
                                +5m
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleUpdateExamStatus(exam, 'draft')}
                                className="px-2.5 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 rounded-lg whitespace-nowrap shrink-0"
                              >
                                Pause
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setClosingExamTarget(exam)}
                                className="px-2.5 py-1.5 text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 rounded-lg whitespace-nowrap shrink-0"
                              >
                                Close Exam
                              </button>
                            </>
                          )}

                          {exam.status === 'draft' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleUpdateExamStatus(exam, 'published')}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                            >
                              <Play className="w-3 h-3" />
                              Activate
                            </button>
                          )}

                          {exam.status === 'closed' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleUpdateExamStatus(exam, 'published')}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Reopen
                            </button>
                          )}

                          {onNavigateToBroadsheet && (
                            <button
                              type="button"
                              onClick={() => onNavigateToBroadsheet(exam.classId, exam.subject)}
                              title="Open class broadsheet"
                              className="p-1.5 text-slate-500 hover:text-blue-700 rounded-lg"
                            >
                              <FileSpreadsheet className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 2: Real-Time Candidate Progress & Manual Student Closure */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base font-semibold text-slate-900">
                  02. Real-Time Student Progress
                </h2>
                <span className="text-xs text-slate-400" aria-hidden="true">·</span>
                <span className="text-xs font-medium text-blue-700">
                  {selectedExam
                    ? `${selectedExam.title} (${selectedExam.classId})`
                    : 'All Active & Monitored Sessions'}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Live progress syncs automatically as candidates answer questions. Close or extend any student&apos;s session individually.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedExam && (
                <button
                  type="button"
                  onClick={() => setSelectedExamId('all')}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                >
                  Show All Exams
                </button>
              )}
              {selectedExam && inProgressCount > 0 && (
                <button
                  type="button"
                  disabled={busyActionKey === `close_all_${selectedExam.id}`}
                  onClick={() => handleCloseAllActiveForExam(selectedExam)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  Close All Active ({inProgressCount})
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
              {(
                [
                  { key: 'all', label: `All (${candidateRows.length})` },
                  { key: 'in_progress', label: `In Progress (${inProgressCount})` },
                  { key: 'submitted', label: `Submitted (${submittedCount})` },
                  { key: 'closed_by_teacher', label: `Closed (${closedByTeacherCount})` },
                  ...(selectedExam
                    ? [
                        {
                          key: 'not_started' as const,
                          label: `Not Started (${
                            candidateRows.filter((r) => r.status === 'not_started').length
                          })`,
                        },
                      ]
                    : []),
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setCandidateFilter(tab.key)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    candidateFilter === tab.key
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative w-full md:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search student name or exam..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>
        </div>

        {filteredCandidateRows.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Users className="w-8 h-8 text-slate-400 mx-auto" />
            <h3 className="font-display text-sm font-semibold text-slate-900">
              No Candidate Sessions Found
            </h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {selectedExam
                ? `No students in ${selectedExam.classId} match this filter yet. Live sessions appear automatically as soon as students start "${selectedExam.title}".`
                : 'Live candidate rows appear automatically as students begin published CBT examinations.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="py-3 px-5">Student & Class</th>
                  {!selectedExam && <th className="py-3 px-4">Examination</th>}
                  <th className="py-3 px-4">Session Status</th>
                  <th className="py-3 px-4">Progress</th>
                  <th className="py-3 px-4 text-right">Time Left</th>
                  <th className="py-3 px-4 text-right">Score</th>
                  <th className="py-3 px-5 text-right">Invigilator Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 tabular-nums">
                {filteredCandidateRows.map((row) => {
                  const pct =
                    row.totalQuestions > 0
                      ? Math.round((row.answeredCount / row.totalQuestions) * 100)
                      : 0;
                  const remainingSec =
                    row.status === 'in_progress' && row.endsAtMs > 0
                      ? Math.max(0, Math.ceil((row.endsAtMs - nowMs) / 1000))
                      : 0;
                  const isTimeCritical = row.status === 'in_progress' && remainingSec <= 60;

                  return (
                    <tr key={row.rowKey} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-5">
                        <p className="font-semibold text-slate-900">{row.studentName}</p>
                        <p className="text-xs font-mono text-slate-500 mt-0.5">
                          {row.classId}
                        </p>
                      </td>

                      {!selectedExam && (
                        <td className="py-3.5 px-4">
                          <p className="font-medium text-slate-800">{row.examTitle}</p>
                          <p className="text-xs text-slate-500">
                            {row.subject} · {getAssessmentTypeLabel(row.assessmentType)}
                          </p>
                        </td>
                      )}

                      <td className="py-3.5 px-4">
                        {row.status === 'in_progress' ? (
                          <div>
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700">
                              <Clock className="w-3.5 h-3.5" />
                              In Progress
                            </span>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              Synced {formatRelativeTime(row.updatedAt, nowMs)}
                            </p>
                          </div>
                        ) : row.status === 'closed_by_teacher' ? (
                          <div>
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700">
                              <Lock className="w-3.5 h-3.5" />
                              Closed by Teacher
                            </span>
                            {row.closedReason && (
                              <p className="text-[11px] text-slate-500 mt-0.5 max-w-[180px] truncate">
                                {row.closedReason}
                              </p>
                            )}
                          </div>
                        ) : row.status === 'submitted' ? (
                          <div>
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {row.submissionReason === 'closed_by_teacher'
                                ? 'Closed & Graded'
                                : row.autoSubmitted
                                ? 'Auto-Submitted'
                                : 'Submitted'}
                            </span>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              {formatRelativeTime(row.updatedAt, nowMs)}
                            </p>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-500">Not Started</span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 min-w-[170px]">
                        {row.status === 'not_started' ? (
                          <span className="text-xs text-slate-400">0 / {row.totalQuestions}</span>
                        ) : (
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-mono font-medium text-slate-800">
                                {row.answeredCount}/{row.totalQuestions} ({pct}%)
                              </span>
                              {row.status === 'in_progress' && (
                                <span className="text-slate-500 font-mono">
                                  Q{Math.min(row.totalQuestions, row.currentQuestionIndex + 1)}
                                  {row.flaggedCount > 0 ? ` · ${row.flaggedCount} flagged` : ''}
                                </span>
                              )}
                            </div>
                            <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                              <div
                                className={`h-full transition-all duration-300 ${
                                  row.status === 'submitted'
                                    ? 'bg-emerald-600'
                                    : row.status === 'closed_by_teacher'
                                    ? 'bg-red-600'
                                    : 'bg-blue-700'
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-right font-mono text-xs">
                        {row.status === 'in_progress' ? (
                          <span
                            className={`font-semibold ${
                              isTimeCritical ? 'text-red-700' : 'text-slate-800'
                            }`}
                          >
                            {formatDuration(remainingSec)}
                          </span>
                        ) : row.attempt ? (
                          <span className="text-slate-500">
                            Used {formatDuration(row.attempt.durationUsedSeconds)}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-right font-mono font-semibold">
                        {row.examScore !== null ? (
                          <span className="text-slate-900">
                            {row.examScore.toFixed(1)}
                            <span className="text-xs font-normal text-slate-400">
                              {' '}
                              / {row.maxMarks || 70}
                            </span>
                          </span>
                        ) : (
                          <span className="text-slate-400 font-normal">—</span>
                        )}
                      </td>

                      <td className="py-3.5 px-5 text-right">
                        {row.status === 'in_progress' && row.session ? (
                          <div className="inline-flex items-center justify-end gap-2">
                            <button
                              type="button"
                              disabled={busyActionKey === `extend_student_${row.session.id}`}
                              onClick={() => handleExtendStudentTime(row, 5)}
                              title="Add 5 minutes to this student's countdown"
                              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                            >
                              +5m
                            </button>
                            <button
                              type="button"
                              disabled={busyActionKey === `close_student_${row.session.id}`}
                              onClick={() => {
                                setClosureReasonInput('Manually closed by teacher');
                                setClosingTarget(row);
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              Close Exam
                            </button>
                          </div>
                        ) : row.status === 'closed_by_teacher' && row.session ? (
                          <button
                            type="button"
                            disabled={busyActionKey === `reopen_student_${row.session.id}`}
                            onClick={() => handleReopenStudentSession(row)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            Reopen Session
                          </button>
                        ) : row.status === 'submitted' ? (
                          row.attempt && onGradeAttempt ? (
                            <button
                              type="button"
                              onClick={() => onGradeAttempt(row.attempt!)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg whitespace-nowrap shrink-0"
                            >
                              Grade / Edit Score
                            </button>
                          ) : (
                            <span className="text-xs text-slate-500">Recorded</span>
                          )
                        ) : (
                          <span className="text-xs text-slate-400">Awaiting Start</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Modal: Confirm Manual Closure for Specific Student */}
      {closingTarget && (
        <div className="fixed inset-0 bg-slate-950/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4">
            <div className="space-y-1">
              <h3 className="font-display text-lg font-bold text-slate-900">
                Close Exam for {closingTarget.studentName}?
              </h3>
              <p className="text-xs text-slate-500 font-mono">
                {closingTarget.classId} · {closingTarget.examTitle} ·{' '}
                {closingTarget.answeredCount}/{closingTarget.totalQuestions} answered
              </p>
            </div>

            <p className="text-sm text-slate-600">
              Closing this student&apos;s active session immediately locks their exam screen and automatically grades and records their current answers into the broadsheet.
            </p>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Closure Reason (shown on student notice)
              </label>
              <input
                type="text"
                maxLength={300}
                value={closureReasonInput}
                onChange={(e) => setClosureReasonInput(e.target.value)}
                placeholder="e.g., Examination hall time ended"
                className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={busyActionKey !== null}
                onClick={() => setClosingTarget(null)}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyActionKey !== null}
                onClick={handleConfirmCloseStudent}
                className="px-4 py-2 text-sm font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0"
              >
                {busyActionKey ? 'Closing Session...' : 'Close Student Exam'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Confirm Closing Entire Exam Session */}
      {closingExamTarget && (
        <div className="fixed inset-0 bg-slate-950/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-slate-900">
              Close Entire Exam Session?
            </h3>
            <p className="text-sm text-slate-600">
              Closing <span className="font-semibold text-slate-900">{closingExamTarget.title}</span> prevents any new students from starting and immediately ends{' '}
              <span className="font-mono font-semibold text-slate-900">
                {examStatsMap.get(closingExamTarget.id)?.inProgress || 0}
              </span>{' '}
              currently active student session(s).
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={busyActionKey !== null}
                onClick={() => setClosingExamTarget(null)}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyActionKey !== null}
                onClick={() => handleUpdateExamStatus(closingExamTarget, 'closed', true)}
                className="px-4 py-2 text-sm font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0"
              >
                {busyActionKey ? 'Closing Exam...' : 'Confirm & Close Exam'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
