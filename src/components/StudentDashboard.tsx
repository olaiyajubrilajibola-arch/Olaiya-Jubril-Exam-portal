import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertCircle,
  BookOpen,
  CalendarCheck2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileCheck2,
  Flag,
  GraduationCap,
  Lock,
  LogOut,
  PenTool,
  Play,
  Printer,
  Shield,
  TrendingUp,
} from 'lucide-react';
import { db } from '../firebase';
import {
  AssessmentType,
  AttendanceRecord,
  BroadsheetEntry,
  buildBroadsheetId,
  buildExamSessionId,
  buildRosterId,
  computeGrade,
  Exam,
  ExamAttempt,
  ExamQuestion,
  ExamSession,
  getAssessmentTypeLabel,
  getExamMaxMarks,
  isExternalOtherExamType,
  isQuestionAnswerCorrect,
  roundScore,
  sanitizeId,
  SubmissionReason,
  UserProfile,
} from '../types';
import { ApiTokenGetter, apiFetchWithAuth, readApiJson } from '../utils/apiClient';
import { ATTENDANCE_STATUS_META, autoMarkStudentAttendance } from '../utils/attendance';
import { formatDuration, formatTimestamp } from '../utils/schoolData';
import { PrintableResultSlip } from './PrintableResultSlip';
import { StudentGradeTrendChart } from './StudentGradeTrendChart';
import { StudentWhiteboard } from './StudentWhiteboard';

interface StudentDashboardProps {
  profile: UserProfile;
  getApiToken?: ApiTokenGetter;
  onSignOut: () => Promise<void>;
  onSwitchToAdmin?: () => void;
}

type StudentTab = 'exams' | 'results' | 'trends' | 'attendance' | 'whiteboard' | 'profile';

export const StudentDashboard: React.FC<StudentDashboardProps> = ({
  profile,
  getApiToken,
  onSignOut,
  onSwitchToAdmin,
}) => {
  const [activeTab, setActiveTab] = useState<StudentTab>('exams');
  const [classFilter, setClassFilter] = useState<'my_class' | 'all'>('my_class');
  const [assessmentFilter, setAssessmentFilter] = useState<'all' | AssessmentType | 'other_mocks'>('all');
  const [exams, setExams] = useState<Exam[]>([]);
  const [attempts, setAttempts] = useState<ExamAttempt[]>([]);
  const [sessions, setSessions] = useState<ExamSession[]>([]);
  const [broadsheets, setBroadsheets] = useState<BroadsheetEntry[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [loading, setLoading] = useState(true);

  // Active CBT Runner State
  const [runningExam, setRunningExam] = useState<Exam | null>(null);
  const [runningQuestions, setRunningQuestions] = useState<ExamQuestion[]>([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<string[]>([]);
  const [flagged, setFlagged] = useState<boolean[]>([]);
  const [secondsRemaining, setSecondsRemaining] = useState(0);
  const [totalExamSeconds, setTotalExamSeconds] = useState(0);
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [submittingExam, setSubmittingExam] = useState(false);
  const [startingExamId, setStartingExamId] = useState<string | null>(null);
  const [examError, setExamError] = useState<string | null>(null);
  const [runnerNotice, setRunnerNotice] = useState<string | null>(null);
  const [submissionNotice, setSubmissionNotice] = useState<string | null>(null);
  const [showPassagePanel, setShowPassagePanel] = useState(true);
  const [passageLargeText, setPassageLargeText] = useState(false);
  const [showExamWhiteboard, setShowExamWhiteboard] = useState(false);
  const [whiteboardPages, setWhiteboardPages] = useState<Record<number, string>>({});
  const [studyWhiteboardUrl, setStudyWhiteboardUrl] = useState('');

  // Refs to ensure timer expiry & teacher closure always read latest answers and never double-submit
  const examEndTimeMsRef = useRef<number>(0);
  const answersRef = useRef<string[]>([]);
  const flaggedRef = useRef<boolean[]>([]);
  const currentIdxRef = useRef<number>(0);
  const autoSubmitTriggeredRef = useRef<boolean>(false);
  const sessionActiveRef = useRef<boolean>(false);
  const runningSessionTotalRef = useRef<number>(1);

  // Selected Result Slip View
  const [selectedAttempt, setSelectedAttempt] = useState<ExamAttempt | null>(null);
  const [selectedQuestions, setSelectedQuestions] = useState<ExamQuestion[]>([]);

  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  useEffect(() => {
    flaggedRef.current = flagged;
  }, [flagged]);

  useEffect(() => {
    currentIdxRef.current = currentIdx;
  }, [currentIdx]);

  useEffect(() => {
    const examsQuery = query(collection(db, 'exams'), where('status', '==', 'published'));
    const unsubExams = onSnapshot(
      examsQuery,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Exam, 'id'>) }));
        setExams(list);
        setLoading(false);
      },
      (err) => {
        console.error('Error syncing exams:', err);
        setLoading(false);
      }
    );

    const attemptsQuery = query(
      collection(db, 'attempts'),
      where('studentUid', '==', profile.uid)
    );
    const unsubAttempts = onSnapshot(
      attemptsQuery,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ExamAttempt, 'id'>),
        }));
        setAttempts(list);
      },
      (err) => {
        console.error('Error syncing attempts:', err);
      }
    );

    const sessionsQuery = query(
      collection(db, 'examSessions'),
      where('studentUid', '==', profile.uid)
    );
    const unsubSessions = onSnapshot(
      sessionsQuery,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ExamSession, 'id'>),
        }));
        setSessions(list);
      },
      (err) => {
        console.error('Error syncing exam sessions:', err);
      }
    );

    let uidBroadsheets: BroadsheetEntry[] = [];
    let nameBroadsheets: BroadsheetEntry[] = [];
    const syncBroadsheets = () => {
      const merged = new Map<string, BroadsheetEntry>();
      for (const b of nameBroadsheets) merged.set(b.id, b);
      for (const b of uidBroadsheets) merged.set(b.id, b);
      setBroadsheets(Array.from(merged.values()));
    };

    const broadsheetByUidQuery = query(
      collection(db, 'broadsheets'),
      where('studentUid', '==', profile.uid)
    );
    const unsubBroadsheetUid = onSnapshot(
      broadsheetByUidQuery,
      (snap) => {
        uidBroadsheets = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<BroadsheetEntry, 'id'>),
        }));
        syncBroadsheets();
      },
      (err) => {
        console.error('Error syncing broadsheets:', err);
      }
    );

    const broadsheetByNameQuery = query(
      collection(db, 'broadsheets'),
      where('studentName', '==', profile.displayName)
    );
    const unsubBroadsheetName = onSnapshot(
      broadsheetByNameQuery,
      (snap) => {
        nameBroadsheets = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<BroadsheetEntry, 'id'>),
        }));
        syncBroadsheets();
      },
      () => {
        // Ignore optional name query errors
      }
    );

    const unsubAttendance = onSnapshot(
      query(collection(db, 'attendance'), where('studentUid', '==', profile.uid)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<AttendanceRecord, 'id'>) }))
          .sort((a, b) => b.date.localeCompare(a.date));
        setAttendanceRecords(list);
      },
      () => {
        // Non-blocking attendance sync
      }
    );

    return () => {
      unsubExams();
      unsubAttempts();
      unsubSessions();
      unsubBroadsheetUid();
      unsubBroadsheetName();
      unsubAttendance();
    };
  }, [profile.uid, profile.displayName]);

  const attemptByExamId = useMemo(() => {
    const map = new Map<string, ExamAttempt>();
    for (const att of attempts) {
      map.set(att.examId, att);
    }
    return map;
  }, [attempts]);

  const sessionByExamId = useMemo(() => {
    const map = new Map<string, ExamSession>();
    for (const sess of sessions) {
      map.set(sess.examId, sess);
    }
    return map;
  }, [sessions]);

  const broadsheetBySubjectKey = useMemo(() => {
    const map = new Map<string, BroadsheetEntry>();
    for (const b of broadsheets) {
      map.set(`${b.classId}_${b.subject}`, b);
    }
    return map;
  }, [broadsheets]);

  const filteredExams = useMemo(() => {
    return exams.filter((e) => {
      if (classFilter === 'my_class' && profile.classId && e.classId !== profile.classId) {
        return false;
      }
      if (assessmentFilter !== 'all') {
        const effectiveType = e.assessmentType || 'termly_exam';
        if (assessmentFilter === 'other_mocks') {
          if (!isExternalOtherExamType(effectiveType)) return false;
        } else if (effectiveType !== assessmentFilter) {
          return false;
        }
      }
      return true;
    });
  }, [exams, classFilter, assessmentFilter, profile.classId]);

  const submitExamPayload = useCallback(
    async (
      exam: Exam,
      questions: ExamQuestion[],
      rawAnswers: string[],
      usedSeconds: number,
      reason: SubmissionReason,
      closureNote?: string
    ) => {
      const totalQuestions = questions.length;
      const maxMarks = getExamMaxMarks(exam);
      const assessmentType: AssessmentType = exam.assessmentType || 'termly_exam';
      const isTermlyExam = assessmentType === 'termly_exam';
      let correctCount = 0;

      const normalizedAnswers = questions.map((q, idx) => {
        const val = String(rawAnswers[idx] ?? '').slice(0, 2500);
        if (isQuestionAnswerCorrect(q, val)) {
          correctCount++;
        }
        return val;
      });

      let examScore = roundScore((correctCount / Math.max(1, totalQuestions)) * maxMarks);
      let gradedByAi = false;
      let aiFeedback = '';
      let itemPoints: number[] = questions.map((q, idx) =>
        isQuestionAnswerCorrect(q, normalizedAnswers[idx]) ? 1 : 0
      );
      let itemFeedbacks: string[] = [];

      const hasOpenOrUnmatchedAnswers = questions.some((q, idx) => {
        const val = normalizedAnswers[idx].trim();
        if (!val) return false;
        if (q.questionType === 'written') return true;
        return q.questionType === 'fill_in_gap' && !isQuestionAnswerCorrect(q, val);
      });

      if (exam.autoGrade !== false && hasOpenOrUnmatchedAnswers && getApiToken) {
        try {
          const res = await apiFetchWithAuth(
            '/api/auto-grade-cbt',
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                subject: exam.subject,
                classId: exam.classId,
                studentName: profile.displayName,
                comprehensionPassage: exam.comprehensionPassage || '',
                allowAiSemantic: true,
                maxMarks,
                items: questions.map((q, idx) => ({
                  index: idx,
                  questionType: q.questionType,
                  prompt: q.prompt,
                  options: q.options,
                  correctIndex: q.correctIndex,
                  acceptedAnswers: q.acceptedAnswers,
                  markingScheme: q.markingScheme || '',
                  studentAnswer: normalizedAnswers[idx],
                })),
              }),
            },
            getApiToken,
            80_000
          );

          if (res.ok) {
            const graded = await readApiJson<{
              correctCount?: number;
              examScore?: number;
              gradedByAi?: boolean;
              overallFeedback?: string;
              itemPoints?: number[];
              itemFeedbacks?: string[];
            }>(res);
            if (typeof graded.correctCount === 'number' && typeof graded.examScore === 'number') {
              correctCount = Math.max(0, Math.min(totalQuestions, roundScore(graded.correctCount)));
              examScore = Math.max(0, Math.min(maxMarks, roundScore(graded.examScore)));
              gradedByAi = Boolean(graded.gradedByAi);
              aiFeedback = String(graded.overallFeedback || '').slice(0, 800);
              if (Array.isArray(graded.itemPoints) && graded.itemPoints.length === totalQuestions) {
                itemPoints = graded.itemPoints;
              }
              if (Array.isArray(graded.itemFeedbacks) && graded.itemFeedbacks.length === totalQuestions) {
                itemFeedbacks = graded.itemFeedbacks.map((f) => String(f || '').slice(0, 260));
              }
            }
          }
        } catch {
          // Graceful fallback to deterministic exact auto-grading
        }
      }

      const attemptId = sanitizeId(`att_${exam.id}_${profile.uid}`);
      const attemptRef = doc(db, 'attempts', attemptId);
      const existingAttemptSnap = await getDoc(attemptRef);

      const sessionId = buildExamSessionId(exam.id, profile.uid);
      const sessionRef = doc(db, 'examSessions', sessionId);
      const existingSessionSnap = await getDoc(sessionRef);
      const existingSessionData = existingSessionSnap.exists()
        ? (existingSessionSnap.data() as Omit<ExamSession, 'id'>)
        : null;
      const sessionMaxQ = Math.max(1, existingSessionData?.totalQuestions ?? totalQuestions);

      if (existingAttemptSnap.exists()) {
        const alreadySaved = {
          id: existingAttemptSnap.id,
          ...(existingAttemptSnap.data() as Omit<ExamAttempt, 'id'>),
        } as ExamAttempt;
        if (
          existingSessionData &&
          (existingSessionData.status === 'in_progress' ||
            existingSessionData.status === 'closed_by_teacher')
        ) {
          try {
            const answeredCount = Math.min(
              sessionMaxQ,
              normalizedAnswers.filter((a) => a.trim().length > 0).length
            );
            const flaggedCount = Math.min(sessionMaxQ, flaggedRef.current.filter(Boolean).length);
            await updateDoc(sessionRef, {
              status: 'submitted',
              answeredCount,
              currentQuestionIndex: Math.min(currentIdxRef.current, sessionMaxQ),
              flaggedCount,
              answers: normalizedAnswers,
              updatedAt: serverTimestamp(),
            });
          } catch {
            // Non-blocking session status cleanup
          }
        }

        sessionActiveRef.current = false;
        setSelectedQuestions(questions);
        setSelectedAttempt(alreadySaved);
        setRunningExam(null);
        setRunningQuestions([]);
        setShowSubmitModal(false);
        setShowExamWhiteboard(false);
        setWhiteboardPages({});
        setRunnerNotice(null);
        setSubmissionNotice('Your previous submission for this exam was already recorded.');
        setActiveTab('results');
        return;
      }

      const attemptPayload: Omit<ExamAttempt, 'id'> = {
        examId: exam.id,
        examTitle: exam.title,
        subject: exam.subject,
        classId: exam.classId,
        term: exam.term,
        assessmentType,
        maxMarks,
        teacherId: exam.teacherId,
        studentUid: profile.uid,
        studentName: profile.displayName,
        admissionNo: profile.identifier || '',
        answers: normalizedAnswers,
        correctCount,
        totalQuestions,
        examScore,
        durationUsedSeconds: Math.max(0, Math.min(14400, Math.round(usedSeconds))),
        autoSubmitted: reason !== 'manual',
        submissionReason: reason,
        gradedByAi,
        ...(aiFeedback ? { aiFeedback } : {}),
        itemPoints,
        ...(itemFeedbacks.length > 0 ? { itemFeedbacks } : {}),
        status: 'submitted',
        submittedAt: serverTimestamp(),
      };

      const nameRosterId = buildRosterId(
        exam.classId,
        `name_${sanitizeId(profile.displayName.toLowerCase())}`
      );
      const legacyRosterId = profile.identifier
        ? buildRosterId(exam.classId, profile.identifier)
        : '';
      let studentKey = profile.uid;
      const nameRosterSnap = await getDoc(doc(db, 'rosters', nameRosterId));
      if (nameRosterSnap.exists()) {
        studentKey = nameRosterId;
      } else if (legacyRosterId) {
        const rosterSnap = await getDoc(doc(db, 'rosters', legacyRosterId));
        if (rosterSnap.exists()) {
          studentKey = legacyRosterId;
        }
      }

      const batch = writeBatch(db);
      batch.set(attemptRef, attemptPayload);

      if (
        existingSessionData &&
        (existingSessionData.status === 'in_progress' ||
          existingSessionData.status === 'closed_by_teacher')
      ) {
        const answeredCount = Math.min(
          sessionMaxQ,
          normalizedAnswers.filter((a) => a.trim().length > 0).length
        );
        const flaggedCount = Math.min(sessionMaxQ, flaggedRef.current.filter(Boolean).length);
        batch.update(sessionRef, {
          status: 'submitted',
          answeredCount,
          currentQuestionIndex: Math.min(currentIdxRef.current, sessionMaxQ),
          flaggedCount,
          answers: normalizedAnswers,
          updatedAt: serverTimestamp(),
        });
      }

      if (studentKey !== profile.uid) {
        const rosterRef = doc(db, 'rosters', studentKey);
        const rSnap = await getDoc(rosterRef);
        if (rSnap.exists() && !rSnap.data().linkedUid) {
          batch.update(rosterRef, {
            linkedUid: profile.uid,
            updatedAt: serverTimestamp(),
          });
        }
      }

      if (isTermlyExam) {
        const broadsheetExamScore = Math.max(
          0,
          Math.min(
            70,
            maxMarks === 70 ? examScore : roundScore((examScore / Math.max(1, maxMarks)) * 70)
          )
        );
        const broadsheetId = buildBroadsheetId(exam.classId, exam.subject, studentKey);
        const broadsheetRef = doc(db, 'broadsheets', broadsheetId);
        const existingBroadsheetSnap = await getDoc(broadsheetRef);

        if (existingBroadsheetSnap.exists()) {
          const prev = existingBroadsheetSnap.data() as BroadsheetEntry;
          const preservedTestScore = Math.max(0, Math.min(30, roundScore(prev.testScore || 0)));
          const newTotal = roundScore(broadsheetExamScore + preservedTestScore);
          batch.update(broadsheetRef, {
            studentUid: profile.uid,
            examScore: broadsheetExamScore,
            totalScore: newTotal,
            grade: computeGrade(newTotal),
            examId: exam.id,
            lastAttemptId: attemptId,
            examRecordedAuto: true,
            updatedBy: profile.uid,
            updatedAt: serverTimestamp(),
          });
        } else {
          const newBroadsheet: Omit<BroadsheetEntry, 'id'> = {
            classId: exam.classId,
            subject: exam.subject,
            term: exam.term,
            studentKey,
            studentUid: profile.uid,
            studentName: profile.displayName,
            admissionNo: profile.identifier || '',
            teacherId: exam.teacherId,
            examId: exam.id,
            lastAttemptId: attemptId,
            examScore: broadsheetExamScore,
            testScore: 0,
            totalScore: broadsheetExamScore,
            grade: computeGrade(broadsheetExamScore),
            examRecordedAuto: true,
            updatedBy: profile.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          batch.set(broadsheetRef, newBroadsheet);
        }
      }

      await batch.commit();

      void autoMarkStudentAttendance({
        studentUid: profile.uid,
        studentName: profile.displayName,
        classId: exam.classId || profile.classId || 'SS2',
        subject: exam.subject,
        topicTaught: `${exam.subject}: ${exam.title}`,
        autoSource: 'cbt_exam',
      });

      sessionActiveRef.current = false;
      const completedAttempt: ExamAttempt = {
        id: attemptId,
        ...attemptPayload,
        submittedAt: null,
      };
      setSelectedQuestions(questions);
      setSelectedAttempt(completedAttempt);
      setRunningExam(null);
      setRunningQuestions([]);
      setShowSubmitModal(false);
      setShowExamWhiteboard(false);
      setWhiteboardPages({});
      setRunnerNotice(null);
      if (reason === 'closed_by_teacher') {
        setSubmissionNotice(
          `Your exam session was closed by your teacher${closureNote ? ` (${closureNote})` : ''}. Your recorded answers have been automatically graded and saved.`
        );
      } else if (reason === 'time_expired') {
        setSubmissionNotice(
          'Your countdown timer reached 00:00 and your exam paper was automatically submitted.'
        );
      } else {
        setSubmissionNotice(null);
      }
      setActiveTab('results');
    },
    [profile, getApiToken]
  );

  const finalizeAndSubmitExam = useCallback(
    async (
      isAutoExpired = false,
      reasonOverride?: SubmissionReason,
      closureNote?: string
    ) => {
      if (!runningExam || submittingExam) return;
      setSubmittingExam(true);
      setExamError(null);
      sessionActiveRef.current = false;

      try {
        const reason: SubmissionReason =
          reasonOverride || (isAutoExpired ? 'time_expired' : 'manual');
        const remainingAtSubmit = Math.max(
          0,
          Math.ceil((examEndTimeMsRef.current - Date.now()) / 1000)
        );
        const durationUsedSeconds = isAutoExpired
          ? totalExamSeconds
          : Math.max(0, totalExamSeconds - remainingAtSubmit);

        await submitExamPayload(
          runningExam,
          runningQuestions,
          answersRef.current,
          durationUsedSeconds,
          reason,
          closureNote
        );
      } catch (err) {
        console.error('Exam submission error:', err);
        autoSubmitTriggeredRef.current = false;
        sessionActiveRef.current = true;
        setShowSubmitModal(false);
        setExamError(
          err instanceof Error
            ? `Could not save your exam submission yet (${err.message}). Your answers are still safe—please click Retry Submit.`
            : 'Could not save your exam submission yet. Please check your connection and click Retry Submit.'
        );
      } finally {
        setSubmittingExam(false);
      }
    },
    [runningExam, runningQuestions, submittingExam, totalExamSeconds, submitExamPayload]
  );

  // Wall-clock countdown timer that auto-submits immediately when time expires
  useEffect(() => {
    if (!runningExam || submittingExam) return;

    const tick = () => {
      const remaining = Math.max(0, Math.ceil((examEndTimeMsRef.current - Date.now()) / 1000));
      setSecondsRemaining(remaining);
      if (remaining <= 0 && !autoSubmitTriggeredRef.current) {
        autoSubmitTriggeredRef.current = true;
        void finalizeAndSubmitExam(true, 'time_expired');
      }
    };

    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [runningExam, submittingExam, finalizeAndSubmitExam]);

  // Listen in real time for teacher manual closure or timer extensions on this student's session & exam
  useEffect(() => {
    if (!runningExam || submittingExam) return;
    const sessionId = buildExamSessionId(runningExam.id, profile.uid);

    const unsubSession = onSnapshot(
      doc(db, 'examSessions', sessionId),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as Omit<ExamSession, 'id'>;
        if (typeof data.totalQuestions === 'number' && data.totalQuestions >= 1) {
          runningSessionTotalRef.current = data.totalQuestions;
        }
        if (data.status === 'closed_by_teacher' && !autoSubmitTriggeredRef.current) {
          autoSubmitTriggeredRef.current = true;
          void finalizeAndSubmitExam(true, 'closed_by_teacher', data.closedReason);
          return;
        }
        if (data.status === 'in_progress' && data.endsAtMs > examEndTimeMsRef.current + 1000) {
          examEndTimeMsRef.current = data.endsAtMs;
          const newTotal = Math.max(
            totalExamSeconds,
            Math.ceil((data.endsAtMs - data.startedAtMs) / 1000)
          );
          setTotalExamSeconds(newTotal);
          setRunnerNotice('Your teacher extended the time remaining on this exam session.');
        }
      },
      (err) => {
        console.error('Live exam session listener warning:', err);
        setRunnerNotice('Live session monitoring reconnecting. Your answers remain saved locally.');
      }
    );

    const unsubExam = onSnapshot(
      doc(db, 'exams', runningExam.id),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as Omit<Exam, 'id'>;
        if (data.status === 'closed' && !autoSubmitTriggeredRef.current) {
          autoSubmitTriggeredRef.current = true;
          void finalizeAndSubmitExam(
            true,
            'closed_by_teacher',
            'Examination closed by teacher'
          );
        }
      },
      () => {
        // Ignore transient exam doc listener warnings during teardown
      }
    );

    return () => {
      unsubSession();
      unsubExam();
    };
  }, [runningExam, submittingExam, profile.uid, totalExamSeconds, finalizeAndSubmitExam]);

  // Debounced live progress sync to examSessions so teachers can monitor real-time progress
  useEffect(() => {
    if (!runningExam || submittingExam || !sessionActiveRef.current) return;
    const sessionId = buildExamSessionId(runningExam.id, profile.uid);
    const totalQuestions = runningQuestions.length;
    if (totalQuestions === 0) return;

    const timer = window.setTimeout(() => {
      if (!sessionActiveRef.current) return;
      const sanitizedAnswers = runningQuestions.map((_, idx) =>
        String(answers[idx] ?? '').slice(0, 2500)
      );
      const sessionMaxQ = Math.max(1, runningSessionTotalRef.current || totalQuestions);
      const answeredCount = Math.min(
        sessionMaxQ,
        sanitizedAnswers.filter((a) => a.trim().length > 0).length
      );
      const flaggedCount = Math.min(sessionMaxQ, flagged.filter(Boolean).length);

      updateDoc(doc(db, 'examSessions', sessionId), {
        answeredCount,
        currentQuestionIndex: Math.min(currentIdx, sessionMaxQ),
        flaggedCount,
        answers: sanitizedAnswers,
        updatedAt: serverTimestamp(),
      }).catch(() => {
        // Session may have just been submitted or closed by teacher
      });
    }, 450);

    return () => window.clearTimeout(timer);
  }, [runningExam, runningQuestions, answers, currentIdx, flagged, submittingExam, profile.uid]);

  const handleStartExam = async (exam: Exam) => {
    setStartingExamId(exam.id);
    setExamError(null);
    setSubmissionNotice(null);
    setRunnerNotice(null);
    try {
      const qSnap = await getDocs(
        query(collection(db, 'exams', exam.id, 'questions'), where('examId', '==', exam.id))
      );
      const loadedQuestions = qSnap.docs
        .map((d) => {
          const raw = d.data() as Omit<ExamQuestion, 'id'>;
          return {
            ...raw,
            id: d.id,
            questionType:
              raw.questionType ||
              (raw.options && raw.options.length > 0
                ? 'obj'
                : raw.markingScheme
                ? 'written'
                : 'fill_in_gap'),
            acceptedAnswers: raw.acceptedAnswers || [],
            markingScheme: raw.markingScheme || '',
            options: raw.options || [],
          };
        })
        .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));

      if (loadedQuestions.length === 0) {
        setExamError('This exam has no questions published yet. Contact your subject teacher.');
        setStartingExamId(null);
        return;
      }

      const attemptId = sanitizeId(`att_${exam.id}_${profile.uid}`);
      const existingAttemptSnap = await getDoc(doc(db, 'attempts', attemptId));
      if (existingAttemptSnap.exists()) {
        const existingAttempt = {
          id: existingAttemptSnap.id,
          ...(existingAttemptSnap.data() as Omit<ExamAttempt, 'id'>),
        } as ExamAttempt;
        setSelectedQuestions(loadedQuestions);
        setSelectedAttempt(existingAttempt);
        setActiveTab('results');
        setStartingExamId(null);
        return;
      }

      const sessionId = buildExamSessionId(exam.id, profile.uid);
      const sessionSnap = await getDoc(doc(db, 'examSessions', sessionId));
      const existingSession = sessionSnap.exists()
        ? ({ id: sessionSnap.id, ...(sessionSnap.data() as Omit<ExamSession, 'id'>) } as ExamSession)
        : null;

      if (existingSession?.status === 'closed_by_teacher') {
        const usedSec = Math.max(
          0,
          Math.min(
            exam.durationMinutes * 60,
            Math.round((Date.now() - existingSession.startedAtMs) / 1000)
          )
        );
        await submitExamPayload(
          exam,
          loadedQuestions,
          existingSession.answers || [],
          usedSec,
          'closed_by_teacher',
          existingSession.closedReason
        );
        setStartingExamId(null);
        return;
      }

      if (
        existingSession &&
        existingSession.status === 'in_progress' &&
        existingSession.endsAtMs <= Date.now()
      ) {
        const usedSec = Math.max(
          0,
          Math.min(
            exam.durationMinutes * 60,
            Math.round((existingSession.endsAtMs - existingSession.startedAtMs) / 1000)
          )
        );
        await submitExamPayload(
          exam,
          loadedQuestions,
          existingSession.answers || [],
          usedSec,
          'time_expired'
        );
        setStartingExamId(null);
        return;
      }

      const durationSec = Math.max(60, exam.durationMinutes * 60);
      let initialAnswers = new Array(loadedQuestions.length).fill('');
      let initialIdx = 0;
      let endsAtMs = Date.now() + durationSec * 1000;
      let effectiveTotalSec = durationSec;

      if (existingSession && existingSession.status === 'in_progress') {
        runningSessionTotalRef.current = Math.max(1, existingSession.totalQuestions || loadedQuestions.length);
        initialAnswers = loadedQuestions.map((_, i) => String(existingSession.answers[i] ?? ''));
        initialIdx = Math.max(
          0,
          Math.min(loadedQuestions.length - 1, existingSession.currentQuestionIndex || 0)
        );
        endsAtMs = existingSession.endsAtMs;
        effectiveTotalSec = Math.max(
          durationSec,
          Math.ceil((existingSession.endsAtMs - existingSession.startedAtMs) / 1000)
        );
      } else {
        const nowMs = Date.now();
        endsAtMs = nowMs + durationSec * 1000;
        runningSessionTotalRef.current = loadedQuestions.length;
        await setDoc(doc(db, 'examSessions', sessionId), {
          examId: exam.id,
          examTitle: exam.title.slice(0, 160),
          subject: exam.subject.slice(0, 80),
          classId: exam.classId,
          term: exam.term.slice(0, 60),
          teacherId: exam.teacherId,
          studentUid: profile.uid,
          studentName: profile.displayName.slice(0, 100),
          admissionNo: (profile.identifier || '').slice(0, 40),
          status: 'in_progress',
          answeredCount: 0,
          totalQuestions: loadedQuestions.length,
          currentQuestionIndex: 0,
          flaggedCount: 0,
          answers: initialAnswers,
          startedAtMs: nowMs,
          endsAtMs,
          closedBy: '',
          closedReason: '',
          startedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      const remainingNow = Math.max(0, Math.ceil((endsAtMs - Date.now()) / 1000));
      examEndTimeMsRef.current = endsAtMs;
      autoSubmitTriggeredRef.current = false;
      sessionActiveRef.current = true;
      answersRef.current = initialAnswers;
      currentIdxRef.current = initialIdx;
      const initialFlagged = new Array(loadedQuestions.length).fill(false);
      flaggedRef.current = initialFlagged;

      setRunningExam(exam);
      setRunningQuestions(loadedQuestions);
      setCurrentIdx(initialIdx);
      setAnswers(initialAnswers);
      setFlagged(initialFlagged);
      setSecondsRemaining(remainingNow);
      setTotalExamSeconds(effectiveTotalSec);
      setShowPassagePanel(true);
      setShowExamWhiteboard(false);
      setWhiteboardPages({});
      setShowSubmitModal(false);

      void autoMarkStudentAttendance({
        studentUid: profile.uid,
        studentName: profile.displayName,
        classId: exam.classId || profile.classId || 'SS2',
        subject: exam.subject,
        topicTaught: `${exam.subject}: ${exam.title}`,
        autoSource: 'cbt_exam',
      });
    } catch (err) {
      console.error('Failed to start or resume exam session:', err);
      setExamError(
        err instanceof Error
          ? `Could not start exam session (${err.message}). Please try again.`
          : 'Could not start exam session. Please try again.'
      );
    } finally {
      setStartingExamId(null);
    }
  };

  const handleOpenResultSlip = async (attempt: ExamAttempt) => {
    setSelectedAttempt(attempt);
    try {
      const qSnap = await getDocs(
        query(
          collection(db, 'exams', attempt.examId, 'questions'),
          where('examId', '==', attempt.examId)
        )
      );
      setSelectedQuestions(
        qSnap.docs
          .map((d) => {
            const raw = d.data() as Omit<ExamQuestion, 'id'>;
            return {
              ...raw,
              id: d.id,
              questionType:
                raw.questionType ||
                (raw.options && raw.options.length > 0
                  ? 'obj'
                  : raw.markingScheme
                  ? 'written'
                  : 'fill_in_gap'),
              acceptedAnswers: raw.acceptedAnswers || [],
              markingScheme: raw.markingScheme || '',
              options: raw.options || [],
            };
          })
          .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
      );
    } catch {
      setSelectedQuestions([]);
    }
  };

  // --- Active CBT Exam Runner View ---
  if (runningExam && runningQuestions.length > 0) {
    const activeQuestion = runningQuestions[currentIdx];
    const isWrittenQuestion = activeQuestion.questionType === 'written';
    const isGapQuestion = activeQuestion.questionType === 'fill_in_gap';
    const hasPassage = Boolean(runningExam.comprehensionPassage?.trim());
    const activeMaxMarks = getExamMaxMarks(runningExam);
    const activeAssessmentLabel = getAssessmentTypeLabel(runningExam.assessmentType);
    const isTermlyPaper = !runningExam.assessmentType || runningExam.assessmentType === 'termly_exam';
    const answeredCount = answers.filter((a) => a.trim().length > 0).length;
    const isTimeLow = secondsRemaining < 300;
    const isTimeCritical = secondsRemaining <= 60;
    const progressPercent =
      totalExamSeconds > 0
        ? Math.max(0, Math.min(100, (secondsRemaining / totalExamSeconds) * 100))
        : 0;

    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <header className="bg-white border-b border-slate-200 sticky top-0 z-20">
          <div className="max-w-7xl mx-auto px-6 py-3.5 flex items-center justify-between gap-6">
            <div className="min-w-0">
              <p className="font-display text-base font-bold text-slate-900 truncate">
                {runningExam.title}
              </p>
              <p className="text-xs text-slate-500 truncate">
                {runningExam.subject} · {runningExam.classId} · {activeAssessmentLabel} · {activeMaxMarks} Marks · {runningExam.autoGrade !== false ? 'Auto-Graded' : 'CBT Paper'} · Auto-submits at 00:00
              </p>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowExamWhiteboard((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  showExamWhiteboard
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <PenTool className="w-3.5 h-3.5" />
                <span>{showExamWhiteboard ? 'Hide Whiteboard' : 'Whiteboard'}</span>
              </button>

              {hasPassage && (
                <button
                  type="button"
                  onClick={() => setShowPassagePanel((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>{showPassagePanel ? 'Hide Passage' : 'Read Passage'}</span>
                  {showPassagePanel ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
              )}

              <div
                aria-live="polite"
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border font-mono text-sm font-semibold tabular-nums ${
                  isTimeCritical
                    ? 'bg-red-600 border-red-700 text-white'
                    : isTimeLow
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-slate-50 border-slate-200 text-slate-900'
                }`}
              >
                <Clock className="w-4 h-4 shrink-0" />
                <span>{formatDuration(secondsRemaining)}</span>
                {isTimeCritical ? (
                  <span className="text-xs font-sans">Auto-Submitting Soon</span>
                ) : isTimeLow ? (
                  <span className="text-xs font-sans">Time Low</span>
                ) : null}
              </div>

              <button
                type="button"
                disabled={submittingExam}
                onClick={() => setShowSubmitModal(true)}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                {submittingExam ? 'Grading...' : 'Submit Exam'}
              </button>
            </div>
          </div>
          {/* Live Countdown Progress Bar */}
          <div className="w-full h-1 bg-slate-100 overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                isTimeLow ? 'bg-red-600' : 'bg-blue-700'
              }`}
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          {runnerNotice && (
            <div className="bg-blue-50 border-t border-blue-200 px-6 py-2 text-xs font-medium text-blue-800 flex items-center justify-between gap-4">
              <span>{runnerNotice}</span>
              <button
                type="button"
                onClick={() => setRunnerNotice(null)}
                className="text-blue-700 hover:underline whitespace-nowrap shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}
          {examError && (
            <div className="bg-red-50 border-t border-red-200 px-6 py-2.5 text-xs font-medium text-red-800 flex items-center justify-between gap-4">
              <span>{examError}</span>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  disabled={submittingExam}
                  onClick={() =>
                    finalizeAndSubmitExam(secondsRemaining <= 0, secondsRemaining <= 0 ? 'time_expired' : 'manual')
                  }
                  className="px-3 py-1 bg-red-600 text-white rounded-md hover:bg-red-700 disabled:opacity-60 font-semibold whitespace-nowrap"
                >
                  {submittingExam ? 'Retrying...' : 'Retry Submit'}
                </button>
                <button
                  type="button"
                  onClick={() => setExamError(null)}
                  className="text-red-700 hover:underline whitespace-nowrap"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}
        </header>

        <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Comprehension Passage Reader Pane */}
          {hasPassage && showPassagePanel && (
            <aside className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden lg:sticky lg:top-24">
              <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <BookOpen className="w-4 h-4 text-blue-700 shrink-0" />
                  <h2 className="font-display text-sm font-bold text-slate-900 truncate">
                    {runningExam.passageTitle?.trim() || 'Comprehension Passage'}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setPassageLargeText((prev) => !prev)}
                  className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-md whitespace-nowrap shrink-0"
                >
                  {passageLargeText ? 'Standard Text' : 'Larger Text'}
                </button>
              </div>
              <div
                className={`p-6 max-h-[42vh] lg:max-h-[calc(100vh-12rem)] overflow-y-auto whitespace-pre-wrap text-slate-800 leading-relaxed ${
                  passageLargeText ? 'text-base sm:text-lg leading-loose' : 'text-sm sm:text-base'
                }`}
              >
                {runningExam.comprehensionPassage}
              </div>
            </aside>
          )}

          {/* Question Stage */}
          <div className={`${hasPassage && showPassagePanel ? 'lg:col-span-7 space-y-6' : 'lg:col-span-8'}`}>
            <section className="bg-white border border-slate-200 rounded-xl p-8">
              <div className="flex items-center justify-between gap-4 pb-4 mb-6 border-b border-slate-100">
                <div className="flex items-center gap-3">
                  <span className="text-sm font-semibold text-slate-900 tabular-nums">
                    Question {currentIdx + 1} of {runningQuestions.length}
                  </span>
                  <span className="text-xs text-slate-400" aria-hidden="true">·</span>
                  <span className="text-xs font-medium text-slate-600">
                    {isWrittenQuestion
                      ? 'Written Response (Marking Scheme)'
                      : isGapQuestion
                      ? 'Fill in the Gap'
                      : 'Objective (OBJ)'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const next = [...flagged];
                    next[currentIdx] = !next[currentIdx];
                    setFlagged(next);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                    flagged[currentIdx]
                      ? 'bg-amber-50 border-amber-300 text-amber-800'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Flag className="w-3.5 h-3.5" />
                  {flagged[currentIdx] ? 'Flagged for Review' : 'Flag Question'}
                </button>
              </div>

              <p className="text-base sm:text-lg font-medium text-slate-900 leading-relaxed mb-6">
                {activeQuestion.prompt}
              </p>

              {isWrittenQuestion ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <label className="block text-xs font-semibold text-slate-700">
                      Write your full response / explanation below
                    </label>
                    <span className="text-xs font-mono text-slate-500 tabular-nums">
                      {(answers[currentIdx] || '').length} / 2,500
                    </span>
                  </div>
                  <textarea
                    rows={6}
                    maxLength={2500}
                    autoFocus
                    value={answers[currentIdx] || ''}
                    onChange={(e) => {
                      const next = [...answers];
                      next[currentIdx] = e.target.value;
                      answersRef.current = next;
                      setAnswers(next);
                    }}
                    placeholder="Explain your answer clearly in complete sentences or show key steps..."
                    className="w-full px-4 py-3 text-sm sm:text-base border border-slate-300 rounded-lg bg-white text-slate-900 leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  <p className="text-xs text-slate-500">
                    Evaluated fairly against the teacher&apos;s marking scheme for key concept correlation, with partial credit awarded for partially complete answers.
                  </p>
                </div>
              ) : isGapQuestion ? (
                <div className="space-y-3">
                  <label className="block text-xs font-semibold text-slate-700">
                    Enter your answer to fill the gap
                  </label>
                  <input
                    type="text"
                    maxLength={500}
                    autoFocus
                    value={answers[currentIdx] || ''}
                    onChange={(e) => {
                      const next = [...answers];
                      next[currentIdx] = e.target.value;
                      answersRef.current = next;
                      setAnswers(next);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && currentIdx < runningQuestions.length - 1) {
                        e.preventDefault();
                        setCurrentIdx((i) => i + 1);
                      }
                    }}
                    placeholder="Type your exact answer here..."
                    className="w-full px-4 py-3.5 text-base font-medium border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  <p className="text-xs text-slate-500">
                    {runningExam.autoGrade !== false
                      ? 'Answers are automatically graded upon submission (supports exact and equivalent comprehension phrasing).'
                      : 'Answers are graded automatically against the answer key (case-insensitive).'}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {activeQuestion.options.map((opt, optIdx) => {
                    const isSelected = answers[currentIdx] === String(optIdx);
                    return (
                      <button
                        key={optIdx}
                        type="button"
                        onClick={() => {
                          const next = [...answers];
                          next[currentIdx] = String(optIdx);
                          answersRef.current = next;
                          setAnswers(next);
                        }}
                        className={`w-full text-left px-4 py-3.5 rounded-lg border transition-colors flex items-start gap-3 ${
                          isSelected
                            ? 'border-blue-600 bg-blue-50 text-slate-900 ring-1 ring-blue-600'
                            : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-800'
                        }`}
                      >
                        <span
                          className={`w-6 h-6 rounded-md font-mono text-xs font-bold flex items-center justify-center shrink-0 mt-0.5 ${
                            isSelected
                              ? 'bg-blue-700 text-white'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {['A', 'B', 'C', 'D'][optIdx]}
                        </span>
                        <span className="text-sm sm:text-base">{opt}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="mt-8 pt-6 border-t border-slate-100 flex items-center justify-between gap-4">
                <button
                  type="button"
                  disabled={currentIdx === 0}
                  onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
                  className="px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  Previous
                </button>

                {currentIdx < runningQuestions.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => setCurrentIdx((i) => Math.min(runningQuestions.length - 1, i + 1))}
                    className="px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    Next Question
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowSubmitModal(true)}
                    className="px-5 py-2.5 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    Finish & Submit Exam
                  </button>
                )}
              </div>
            </section>

            {/* Collapsible Interactive Scratchpad Whiteboard per Question */}
            {showExamWhiteboard && (
              <StudentWhiteboard
                compact
                valueDataUrl={whiteboardPages[currentIdx] || ''}
                onChangeDataUrl={(url) =>
                  setWhiteboardPages((prev) => ({
                    ...prev,
                    [currentIdx]: url,
                  }))
                }
                title={`Rough Work Whiteboard — Question ${currentIdx + 1}`}
                subtitle="Sketch diagrams, show working steps, or draw shapes. Saved per question during your sitting."
                onClose={() => setShowExamWhiteboard(false)}
              />
            )}

            {/* Compact Question Navigator when Passage Split-View is Active */}
            {hasPassage && showPassagePanel && (
              <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Question Navigator
                  </h2>
                  <p className="text-xs text-slate-500 tabular-nums">
                    {answeredCount} of {runningQuestions.length} answered
                  </p>
                </div>

                <div className="grid grid-cols-6 sm:grid-cols-10 gap-2">
                  {runningQuestions.map((q, idx) => {
                    const isAnswered = (answers[idx] || '').trim().length > 0;
                    const isFlagged = flagged[idx];
                    const isCurrent = idx === currentIdx;
                    return (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() => setCurrentIdx(idx)}
                        className={`h-9 rounded-lg font-mono text-xs font-semibold transition-colors ${
                          isCurrent
                            ? 'ring-2 ring-slate-900 bg-slate-900 text-white'
                            : isFlagged
                            ? 'bg-amber-100 text-amber-900 border border-amber-300'
                            : isAnswered
                            ? 'bg-blue-100 text-blue-900 border border-blue-200'
                            : 'bg-slate-50 text-slate-600 border border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {idx + 1}
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
          </div>

          {/* Standard Sidebar Question Navigator when no passage or passage collapsed */}
          {(!hasPassage || !showPassagePanel) && (
            <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Question Navigator
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  {answeredCount} of {runningQuestions.length} answered
                </p>
              </div>

              <div className="grid grid-cols-5 gap-2">
                {runningQuestions.map((q, idx) => {
                  const isAnswered = (answers[idx] || '').trim().length > 0;
                  const isFlagged = flagged[idx];
                  const isCurrent = idx === currentIdx;
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => setCurrentIdx(idx)}
                      className={`h-10 rounded-lg font-mono text-xs font-semibold transition-colors relative ${
                        isCurrent
                          ? 'ring-2 ring-slate-900 bg-slate-900 text-white'
                          : isFlagged
                          ? 'bg-amber-100 text-amber-900 border border-amber-300'
                          : isAnswered
                          ? 'bg-blue-100 text-blue-900 border border-blue-200'
                          : 'bg-slate-50 text-slate-600 border border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>

              <div className="pt-4 border-t border-slate-100 grid grid-cols-2 gap-2 text-xs text-slate-600">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded bg-blue-100 border border-blue-200 inline-block" />
                  <span>Answered</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded bg-amber-100 border border-amber-300 inline-block" />
                  <span>Flagged</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded bg-slate-50 border border-slate-200 inline-block" />
                  <span>Unanswered</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded bg-slate-900 inline-block" />
                  <span>Current</span>
                </div>
              </div>
            </aside>
          )}
        </main>

        {showSubmitModal && (
          <div className="fixed inset-0 bg-slate-950/50 z-50 flex items-center justify-center p-4">
            <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4">
              <h3 className="font-display text-lg font-bold text-slate-900">
                Confirm Exam Submission
              </h3>
              <p className="text-sm text-slate-600 tabular-nums">
                You have answered <span className="font-semibold text-slate-900">{answeredCount}</span> out of{' '}
                <span className="font-semibold text-slate-900">{runningQuestions.length}</span> questions.
                Once submitted, your score out of {activeMaxMarks} will be automatically recorded
                {isTermlyPaper ? ' into the class broadsheet.' : ' to your assessment record.'}
              </p>
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  disabled={submittingExam}
                  onClick={() => setShowSubmitModal(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
                >
                  Continue Exam
                </button>
                <button
                  type="button"
                  disabled={submittingExam}
                  onClick={() => finalizeAndSubmitExam(false)}
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
                >
                  {submittingExam ? 'Grading & Recording...' : 'Confirm & Submit'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // --- Standard Student Workspace ---
  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Sidebar */}
      <aside className="no-print hidden md:flex w-64 bg-white border-r border-slate-200 flex-col justify-between p-5 shrink-0">
        <div>
          <div className="pb-5 mb-5 border-b border-slate-100">
            <span className="font-display text-lg font-bold text-slate-900 tracking-tight">
              Meridian CBT
            </span>
            <p className="text-xs text-slate-500 mt-1">
              Student Portal · {profile.classId || 'Unassigned'}
            </p>
          </div>

          <nav className="space-y-1">
            <button
              type="button"
              onClick={() => {
                setActiveTab('exams');
                setSelectedAttempt(null);
              }}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'exams'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <BookOpen className="w-4 h-4 shrink-0" />
              <span>Available Exams</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('results');
                setSelectedAttempt(null);
              }}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'results'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <FileCheck2 className="w-4 h-4 shrink-0" />
              <span>Results & Printing</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('trends');
                setSelectedAttempt(null);
              }}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'trends'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <TrendingUp className="w-4 h-4 shrink-0" />
              <span>Grade Trends</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('attendance');
                setSelectedAttempt(null);
              }}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'attendance'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <CalendarCheck2 className="w-4 h-4 shrink-0" />
              <span>Attendance &amp; Topics</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('whiteboard');
                setSelectedAttempt(null);
              }}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'whiteboard'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <PenTool className="w-4 h-4 shrink-0" />
              <span>Study Whiteboard</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('profile');
                setSelectedAttempt(null);
              }}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'profile'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <GraduationCap className="w-4 h-4 shrink-0" />
              <span>Candidate Profile</span>
            </button>
          </nav>
        </div>

        <div className="pt-4 border-t border-slate-100 space-y-2">
          {onSwitchToAdmin && (
            <button
              type="button"
              onClick={onSwitchToAdmin}
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap"
            >
              <Shield className="w-4 h-4 shrink-0" />
              <span>Return to Admin Console</span>
            </button>
          )}
          <button
            type="button"
            onClick={onSignOut}
            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="no-print bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-sm font-semibold text-slate-900 truncate">
              {profile.displayName}
            </span>
            <span className="text-xs text-slate-400" aria-hidden="true">·</span>
            <span className="text-xs text-slate-600 whitespace-nowrap">
              Class {profile.classId || 'All'}
            </span>
          </div>

          <div className="flex items-center gap-2 md:hidden">
            <button
              type="button"
              onClick={() => setActiveTab('exams')}
              className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-slate-100 text-slate-800"
            >
              Exams
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('results');
                setSelectedAttempt(null);
              }}
              className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-slate-100 text-slate-800 whitespace-nowrap shrink-0"
            >
              Results
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('trends');
                setSelectedAttempt(null);
              }}
              className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-slate-100 text-slate-800 whitespace-nowrap shrink-0"
            >
              Trends
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('attendance');
                setSelectedAttempt(null);
              }}
              className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-slate-100 text-slate-800 whitespace-nowrap shrink-0"
            >
              Attendance
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('whiteboard');
                setSelectedAttempt(null);
              }}
              className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-slate-100 text-slate-800 whitespace-nowrap shrink-0"
            >
              Draw
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="px-2.5 py-1.5 text-xs font-medium rounded-md bg-slate-100 text-slate-800 whitespace-nowrap shrink-0"
            >
              Exit
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 sm:p-8 max-w-6xl w-full mx-auto">
          {examError && (
            <div className="no-print mb-6 p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex items-center gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{examError}</span>
            </div>
          )}

          {submissionNotice && (
            <div className="no-print mb-6 p-4 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <Lock className="w-4 h-4 shrink-0 text-amber-700" />
                <span>{submissionNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setSubmissionNotice(null)}
                className="text-xs font-medium text-amber-800 hover:underline whitespace-nowrap shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {selectedAttempt ? (
            <PrintableResultSlip
              attempt={selectedAttempt}
              broadsheet={broadsheetBySubjectKey.get(
                `${selectedAttempt.classId}_${selectedAttempt.subject}`
              )}
              questions={selectedQuestions}
              exam={exams.find((e) => e.id === selectedAttempt.examId)}
              onBack={() => setSelectedAttempt(null)}
            />
          ) : activeTab === 'exams' ? (
            <div className="space-y-6">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">
                    Scheduled CBT Assessments
                  </h1>
                  <p className="text-sm text-slate-600 mt-1">
                    Take termly exams (/70 combined with 30-mark test), monthly assessments, weekly assignments, GCSE Mock Tests, NAT5 Mock Tests, and other exams.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto">
                  <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
                    {(
                      [
                        { id: 'all', label: 'All Types' },
                        { id: 'termly_exam', label: 'Termly' },
                        { id: 'monthly_assessment', label: 'Monthly' },
                        { id: 'weekly_assignment', label: 'Weekly' },
                        { id: 'gcse_mock', label: 'GCSE Mock' },
                        { id: 'nat5_mock', label: 'NAT5 Mock' },
                        { id: 'other_mocks', label: 'Other Exams' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setAssessmentFilter(opt.id)}
                        className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                          assessmentFilter === opt.id
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setClassFilter('my_class')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        classFilter === 'my_class'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      My Class ({profile.classId || 'All'})
                    </button>
                    <button
                      type="button"
                      onClick={() => setClassFilter('all')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        classFilter === 'all'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      All Classes
                    </button>
                  </div>
                </div>
              </div>

              {loading ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
                  Loading published assessments...
                </div>
              ) : filteredExams.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
                  <BookOpen className="w-8 h-8 text-slate-400 mx-auto mb-3" />
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    No Published CBT Assessments Found
                  </h2>
                  <p className="text-sm text-slate-500 mt-1">
                    {classFilter === 'my_class'
                      ? `No active assessments match your filter for ${profile.classId} yet. Switch to "All Classes" or clear the type filter.`
                      : 'Teachers have not published any assessments matching this filter yet.'}
                  </p>
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="py-3.5 px-5">Assessment & Subject</th>
                          <th className="py-3.5 px-4">Class</th>
                          <th className="py-3.5 px-4 text-right">Questions</th>
                          <th className="py-3.5 px-4 text-right">Duration</th>
                          <th className="py-3.5 px-4">Status</th>
                          <th className="py-3.5 px-5 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 tabular-nums">
                        {filteredExams.map((exam) => {
                          const completed = attemptByExamId.get(exam.id);
                          const liveSession = sessionByExamId.get(exam.id);
                          const examMaxMarks = getExamMaxMarks(exam);
                          const assessmentLabel = getAssessmentTypeLabel(exam.assessmentType);
                          const isClosedByTeacher =
                            !completed && liveSession?.status === 'closed_by_teacher';
                          const isInProgress =
                            !completed && liveSession?.status === 'in_progress';
                          return (
                            <tr key={exam.id} className="hover:bg-slate-50/70">
                              <td className="py-4 px-5">
                                <p className="font-semibold text-slate-900">{exam.title}</p>
                                <p className="text-xs text-slate-500 mt-0.5">
                                  {exam.subject} · {assessmentLabel} · {examMaxMarks} Marks · {exam.term}
                                  {exam.dueDate ? ` · Due ${exam.dueDate}` : ''}
                                  {exam.comprehensionPassage?.trim() ? ' · Includes Reading Passage' : ''}
                                </p>
                              </td>
                              <td className="py-4 px-4 font-mono text-xs text-slate-700">
                                {exam.classId}
                              </td>
                              <td className="py-4 px-4 text-right font-mono text-slate-700">
                                {exam.questionCount}
                              </td>
                              <td className="py-4 px-4 text-right font-mono text-slate-700">
                                {exam.durationMinutes} min
                              </td>
                              <td className="py-4 px-4">
                                {completed ? (
                                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    Completed ({completed.examScore}/{completed.maxMarks || examMaxMarks})
                                  </span>
                                ) : isClosedByTeacher ? (
                                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700">
                                    <Lock className="w-3.5 h-3.5" />
                                    Closed by Teacher
                                  </span>
                                ) : isInProgress ? (
                                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
                                    <Clock className="w-3.5 h-3.5" />
                                    In Progress ({liveSession.answeredCount}/{liveSession.totalQuestions})
                                  </span>
                                ) : (
                                  <span className="text-xs font-medium text-blue-700">
                                    Ready to Take
                                  </span>
                                )}
                              </td>
                              <td className="py-4 px-5 text-right">
                                {completed ? (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenResultSlip(completed)}
                                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                                  >
                                    <Printer className="w-3.5 h-3.5" />
                                    Print Result
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={startingExamId === exam.id}
                                    onClick={() => handleStartExam(exam)}
                                    className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0 ${
                                      isClosedByTeacher
                                        ? 'bg-slate-800 hover:bg-slate-900'
                                        : 'bg-blue-700 hover:bg-blue-800'
                                    }`}
                                  >
                                    {isClosedByTeacher ? (
                                      <>
                                        <FileCheck2 className="w-3.5 h-3.5" />
                                        {startingExamId === exam.id ? 'Finalizing...' : 'View Final Score'}
                                      </>
                                    ) : (
                                      <>
                                        <Play className="w-3.5 h-3.5" />
                                        {startingExamId === exam.id
                                          ? 'Loading...'
                                          : isInProgress
                                          ? 'Resume Exam'
                                          : 'Start Exam'}
                                      </>
                                    )}
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {(attempts.length > 0 || broadsheets.length > 0) && (
                <StudentGradeTrendChart
                  attempts={attempts}
                  broadsheets={broadsheets}
                  loading={loading}
                  onOpenAttemptSlip={handleOpenResultSlip}
                />
              )}
            </div>
          ) : activeTab === 'results' ? (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">
                  Examination Results & Printable Slips
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Review your automatically graded CBT scores (/70), teacher test scores (/30), and print official result slips.
                </p>
              </div>

              {(attempts.length > 0 || broadsheets.length > 0) && (
                <StudentGradeTrendChart
                  attempts={attempts}
                  broadsheets={broadsheets}
                  loading={loading}
                  onOpenAttemptSlip={handleOpenResultSlip}
                />
              )}

              {attempts.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
                  <FileCheck2 className="w-8 h-8 text-slate-400 mx-auto mb-3" />
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    No Completed Exams Yet
                  </h2>
                  <p className="text-sm text-slate-500 mt-1">
                    Submit a scheduled CBT exam to view and print your official result slip.
                  </p>
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="py-3.5 px-5">Subject & Assessment</th>
                          <th className="py-3.5 px-4">Class</th>
                          <th className="py-3.5 px-4 text-right">Test (/30)</th>
                          <th className="py-3.5 px-4 text-right">Assessment Score</th>
                          <th className="py-3.5 px-4 text-right">Total (/100)</th>
                          <th className="py-3.5 px-4 text-center">Grade</th>
                          <th className="py-3.5 px-5 text-right">Slip</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 tabular-nums">
                        {attempts.map((att) => {
                          const parentExam = exams.find((e) => e.id === att.examId);
                          const isTermly =
                            !att.assessmentType || att.assessmentType === 'termly_exam';
                          const attMax = att.maxMarks || getExamMaxMarks(parentExam);
                          const bs = broadsheetBySubjectKey.get(`${att.classId}_${att.subject}`);
                          const testScore = isTermly ? roundScore(bs?.testScore ?? 0) : 0;
                          const total = isTermly ? roundScore(att.examScore + testScore) : att.examScore;
                          const grade = isTermly ? computeGrade(total) : '—';
                          return (
                            <tr key={att.id} className="hover:bg-slate-50/70">
                              <td className="py-4 px-5">
                                <p className="font-semibold text-slate-900">{att.subject}</p>
                                <p className="text-xs text-slate-500 mt-0.5">
                                  {att.examTitle} · {getAssessmentTypeLabel(att.assessmentType)} · {formatTimestamp(att.submittedAt)}
                                </p>
                              </td>
                              <td className="py-4 px-4 font-mono text-xs text-slate-700">
                                {att.classId}
                              </td>
                              <td className="py-4 px-4 text-right font-mono text-slate-700">
                                {isTermly ? testScore.toFixed(1) : '—'}
                              </td>
                              <td className="py-4 px-4 text-right font-mono font-medium text-slate-900">
                                {att.examScore.toFixed(1)}{' '}
                                <span className="text-xs text-slate-400 font-normal">/ {attMax}</span>
                              </td>
                              <td className="py-4 px-4 text-right font-mono font-bold text-blue-700">
                                {isTermly ? total.toFixed(1) : '—'}
                              </td>
                              <td className="py-4 px-4 text-center font-mono font-bold text-slate-900">
                                {grade}
                              </td>
                              <td className="py-4 px-5 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleOpenResultSlip(att)}
                                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap shrink-0"
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                  View / Print
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : activeTab === 'trends' ? (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">
                  Academic Grade Trends (70/30 Breakdown)
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Track your subject performance trajectory and compare how your 70% CBT exams and 30% class tests contribute to each grade.
                </p>
              </div>

              <StudentGradeTrendChart
                attempts={attempts}
                broadsheets={broadsheets}
                loading={loading}
                onOpenAttemptSlip={handleOpenResultSlip}
                onNavigateToExams={() => setActiveTab('exams')}
              />
            </div>
          ) : activeTab === 'attendance' ? (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">
                  My Daily Attendance &amp; Topics Taught
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Your attendance check-ins (PR Present, AB Absent, RE Rescheduled, LE Left) and daily lesson topics recorded by your teachers.
                </p>
              </div>

              {attendanceRecords.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
                  <CalendarCheck2 className="w-8 h-8 text-slate-400 mx-auto mb-3" />
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    No Attendance Records Logged Yet
                  </h2>
                  <p className="text-sm text-slate-500 mt-1">
                    Attendance marks automatically when you enter the portal or take CBT assessments, and updates with your teacher&apos;s daily topic.
                  </p>
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="py-3.5 px-5">Date</th>
                          <th className="py-3.5 px-4">Class &amp; Subject</th>
                          <th className="py-3.5 px-4">Status</th>
                          <th className="py-3.5 px-4">Daily Topic Taught</th>
                          <th className="py-3.5 px-5">Notes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {attendanceRecords.map((rec) => {
                          const meta = ATTENDANCE_STATUS_META[rec.status] || ATTENDANCE_STATUS_META.PR;
                          return (
                            <tr key={rec.id} className="hover:bg-slate-50/70">
                              <td className="py-3.5 px-5 font-mono text-xs text-slate-900 whitespace-nowrap">
                                {rec.date}
                              </td>
                              <td className="py-3.5 px-4">
                                <p className="font-medium text-slate-900">{rec.classId}</p>
                                <p className="text-xs text-slate-500">{rec.subject || 'General'}</p>
                              </td>
                              <td className="py-3.5 px-4">
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 text-xs font-mono font-bold rounded border ${meta.badgeClass}`}
                                >
                                  {meta.shortLabel}
                                </span>
                              </td>
                              <td className="py-3.5 px-4 text-slate-800">
                                {rec.topicTaught || '—'}
                              </td>
                              <td className="py-3.5 px-5 text-xs text-slate-500">
                                {rec.notes || (rec.autoMarked ? 'Auto-marked' : 'Teacher recorded')}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : activeTab === 'whiteboard' ? (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">
                  Interactive Study Whiteboard
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Draw diagrams, practice equations, annotate formulas, switch paper styles, and download your rough-work sheets as PNGs.
                </p>
              </div>

              <StudentWhiteboard
                valueDataUrl={studyWhiteboardUrl}
                onChangeDataUrl={setStudyWhiteboardUrl}
                title="Personal Study Scratchpad"
                subtitle="Choose Pen, Highlighter, Line, Shapes, Text Note, or Ruled/Grid/Chalkboard backgrounds."
              />
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl p-8 max-w-2xl space-y-6">
              <div>
                <h1 className="font-display text-xl font-bold text-slate-900">
                  Candidate Profile
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Your name and class identity linked to your CBT exams and broadsheet records.
                </p>
              </div>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-6 text-sm border-t border-slate-100 pt-6">
                <div>
                  <dt className="text-xs text-slate-500">Full Name</dt>
                  <dd className="font-semibold text-slate-900 mt-1">{profile.displayName}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Class</dt>
                  <dd className="font-semibold text-slate-900 mt-1">{profile.classId || 'All Classes'}</dd>
                </div>
                {profile.email && (
                  <div>
                    <dt className="text-xs text-slate-500">Email</dt>
                    <dd className="text-slate-700 mt-1">{profile.email}</dd>
                  </div>
                )}
              </dl>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};
