import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertCircle,
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Download,
  FileSpreadsheet,
  Link2,
  PenLine,
  PlusCircle,
  Printer,
  Save,
  Search,
  Sparkles,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  AcademicClass,
  AiTestGradingResult,
  BroadsheetEntry,
  buildBroadsheetId,
  computeGrade,
  Exam,
  ExamAttempt,
  ExamQuestion,
  getAssessmentTypeLabel,
  getExamMaxMarks,
  getGradeRemark,
  isQuestionAnswerCorrect,
  normalizeGapAnswer,
  RosterStudent,
  roundScore,
  UserProfile,
} from '../types';
import { downloadBroadsheetCsv, groupClassesByCurriculum } from '../utils/schoolData';

export interface LinkedAcademicRecordRow {
  entryId: string;
  studentKey: string;
  studentUid: string;
  admissionNo: string;
  studentName: string;
  examScore: number;
  testScore: number;
  totalScore: number;
  examRecordedAuto: boolean;
  examId: string;
  lastAttemptId: string;
  teacherId: string;
  testRemarks: string;
  testGradedByAi: boolean;
  existsInDb: boolean;
  linkedSourceLabel: string;
  linkedAttempt?: ExamAttempt;
  existingEntry?: BroadsheetEntry;
}

interface TestScoreGradingPanelProps {
  profile: UserProfile;
  classList: AcademicClass[];
  selectedClassId: string;
  selectedSubject: string;
  onChangeClassId: (code: string) => void;
  onChangeSubject: (subject: string) => void;
  getApiToken: () => Promise<string | null>;
  exams?: Exam[];
  attempts: ExamAttempt[];
  rosters?: RosterStudent[];
  allBroadsheets?: BroadsheetEntry[];
  mergedRows: LinkedAcademicRecordRow[];
  examScoreEdits?: Record<string, string>;
  testScoreEdits: Record<string, string>;
  testRemarkEdits: Record<string, string>;
  onEditExamScore?: (studentKey: string, val: string) => void;
  onEditTestScore: (studentKey: string, val: string) => void;
  onEditTestRemark: (studentKey: string, val: string) => void;
  onClearEdits: (keys?: string[]) => void;
  onAddStudentToRoster: (name: string) => Promise<void>;
  addingRoster: boolean;
  initialMode?: 'test_script' | 'cbt_review';
  initialExamId?: string | null;
  initialAttemptId?: string | null;
  presetNonce?: number;
}

export const TestScoreGradingPanel: React.FC<TestScoreGradingPanelProps> = ({
  profile,
  classList,
  selectedClassId,
  selectedSubject,
  onChangeClassId,
  onChangeSubject,
  getApiToken,
  exams = [],
  attempts,
  rosters = [],
  allBroadsheets = [],
  mergedRows,
  examScoreEdits = {},
  testScoreEdits,
  testRemarkEdits,
  onEditExamScore = () => {},
  onEditTestScore,
  onEditTestRemark,
  onClearEdits,
  onAddStudentToRoster,
  addingRoster,
  initialMode,
  initialExamId,
  initialAttemptId,
  presetNonce,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [savingBatch, setSavingBatch] = useState(false);
  const [savingRowKey, setSavingRowKey] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Enroll student & Bulk paste toggles
  const [newStudentName, setNewStudentName] = useState('');
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [bulkText, setBulkText] = useState('');

  // Grading Workbench state
  const [aiMode, setAiMode] = useState<'test_script' | 'cbt_review'>(initialMode || 'test_script');
  const [aiTargetStudentKey, setAiTargetStudentKey] = useState<string>('');
  const [rawMaxMarks, setRawMaxMarks] = useState<number>(30);
  const [rubricText, setRubricText] = useState('');
  const [studentResponseText, setStudentResponseText] = useState('');
  const [scriptFile, setScriptFile] = useState<{
    name: string;
    mimeType: string;
    base64: string;
  } | null>(null);
  const [gradingAi, setGradingAi] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<AiTestGradingResult | null>(null);
  const [overrideAiScore, setOverrideAiScore] = useState<string>('');
  const [overrideAiRemark, setOverrideAiRemark] = useState<string>('');
  const [applyingAi, setApplyingAi] = useState(false);

  // CBT Manual & Auto Grading state
  const [cbtExamFilter, setCbtExamFilter] = useState<string>(initialExamId || 'all');
  const [selectedAttemptId, setSelectedAttemptId] = useState<string>(initialAttemptId || '');
  const [cbtQuestions, setCbtQuestions] = useState<ExamQuestion[]>([]);
  const [cbtExamDoc, setCbtExamDoc] = useState<Exam | null>(null);
  const [loadingCbtQuestions, setLoadingCbtQuestions] = useState(false);
  const [showPassagePreview, setShowPassagePreview] = useState(false);
  const [questionTypeFilter, setQuestionTypeFilter] = useState<'all' | 'open'>('all');
  const [manualPoints, setManualPoints] = useState<number[]>([]);
  const [manualFeedbacks, setManualFeedbacks] = useState<string[]>([]);
  const [manualOverallFeedback, setManualOverallFeedback] = useState<string>('');
  const [manualGradedByAi, setManualGradedByAi] = useState<boolean>(false);
  const [manualScoreOverride, setManualScoreOverride] = useState<string>('');
  const [hasUnsavedCbtEdits, setHasUnsavedCbtEdits] = useState<boolean>(false);
  const [savingCbtManual, setSavingCbtManual] = useState<boolean>(false);
  const [autoGradingAll, setAutoGradingAll] = useState<boolean>(false);
  const [addingKeyQuestionId, setAddingKeyQuestionId] = useState<string | null>(null);
  const [cbtViewStyle, setCbtViewStyle] = useState<'detailed' | 'quick_sheet'>('detailed');
  const [attemptScoreEdits, setAttemptScoreEdits] = useState<Record<string, string>>({});
  const [attemptFeedbackEdits, setAttemptFeedbackEdits] = useState<Record<string, string>>({});
  const [savingAttemptSheet, setSavingAttemptSheet] = useState<boolean>(false);
  const [savingAttemptId, setSavingAttemptId] = useState<string | null>(null);

  const groupedClasses = useMemo(
    () => groupClassesByCurriculum(classList),
    [classList]
  );

  const currentClassSubjects = useMemo(() => {
    const found = classList.find((c) => c.code === selectedClassId);
    return (
      found?.subjects || [
        'Mathematics',
        'English Language',
        'Physics',
        'Chemistry',
        'Biology',
      ]
    );
  }, [classList, selectedClassId]);

  const currentTerm = useMemo(() => {
    const found = classList.find((c) => c.code === selectedClassId);
    return found?.term || 'First Term 2026';
  }, [classList, selectedClassId]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return mergedRows;
    return mergedRows.filter(
      (r) =>
        r.studentName.toLowerCase().includes(q) ||
        r.admissionNo.toLowerCase().includes(q) ||
        r.linkedSourceLabel.toLowerCase().includes(q)
    );
  }, [mergedRows, searchQuery]);

  const pendingKeys = useMemo(() => {
    const keys = new Set([
      ...Object.keys(examScoreEdits),
      ...Object.keys(testScoreEdits),
      ...Object.keys(testRemarkEdits),
    ]);
    return Array.from(keys);
  }, [examScoreEdits, testScoreEdits, testRemarkEdits]);

  const gradedTestCount = useMemo(
    () => mergedRows.filter((r) => r.testScore > 0 || r.existsInDb).length,
    [mergedRows]
  );
  const avgTestScore = useMemo(() => {
    if (mergedRows.length === 0) return 0;
    const sum = mergedRows.reduce((acc, r) => acc + r.testScore, 0);
    return roundScore(sum / mergedRows.length);
  }, [mergedRows]);

  const activeAiStudent = useMemo(
    () =>
      mergedRows.find((r) => r.studentKey === aiTargetStudentKey) ||
      mergedRows[0] ||
      null,
    [mergedRows, aiTargetStudentKey]
  );

  useEffect(() => {
    if (initialMode) setAiMode(initialMode);
    if (initialExamId !== undefined && initialExamId !== null) {
      setCbtExamFilter(initialExamId || 'all');
    }
    if (initialAttemptId !== undefined && initialAttemptId !== null) {
      setSelectedAttemptId(initialAttemptId);
    }
    if (presetNonce && presetNonce > 0) {
      window.setTimeout(() => {
        document
          .getElementById('ai-grading-workbench')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 80);
    }
  }, [initialMode, initialExamId, initialAttemptId, presetNonce]);

  const cbtExamOptions = useMemo(() => {
    const map = new Map<
      string,
      { id: string; title: string; classId: string; subject: string; count: number }
    >();
    for (const exam of exams) {
      map.set(exam.id, {
        id: exam.id,
        title: exam.title,
        classId: exam.classId,
        subject: exam.subject,
        count: 0,
      });
    }
    for (const att of attempts) {
      const existing = map.get(att.examId);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(att.examId, {
          id: att.examId,
          title: att.examTitle || 'CBT Examination',
          classId: att.classId,
          subject: att.subject,
          count: 1,
        });
      }
    }
    return Array.from(map.values()).filter((opt) => opt.count > 0);
  }, [exams, attempts]);

  const filteredCbtAttempts = useMemo(() => {
    if (cbtExamFilter !== 'all') {
      return attempts.filter((a) => a.examId === cbtExamFilter);
    }
    const matchingClassSubj = attempts.filter(
      (a) => a.classId === selectedClassId && a.subject === selectedSubject
    );
    return matchingClassSubj.length > 0 ? matchingClassSubj : attempts;
  }, [attempts, cbtExamFilter, selectedClassId, selectedSubject]);

  const activeCbtAttempt = useMemo(
    () =>
      filteredCbtAttempts.find((a) => a.id === selectedAttemptId) ||
      filteredCbtAttempts[0] ||
      null,
    [filteredCbtAttempts, selectedAttemptId]
  );

  useEffect(() => {
    let cancelled = false;
    if (!activeCbtAttempt) {
      setCbtQuestions([]);
      setCbtExamDoc(null);
      setManualPoints([]);
      setManualFeedbacks([]);
      setManualOverallFeedback('');
      setManualGradedByAi(false);
      setManualScoreOverride('');
      setHasUnsavedCbtEdits(false);
      return;
    }

    const loadQuestionsForAttempt = async () => {
      setLoadingCbtQuestions(true);
      try {
        const qSnap = await getDocs(
          query(
            collection(db, 'exams', activeCbtAttempt.examId, 'questions'),
            where('examId', '==', activeCbtAttempt.examId)
          )
        );
        if (cancelled) return;

        const questions = qSnap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<ExamQuestion, 'id'>),
          }))
          .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));

        let examDoc = exams.find((e) => e.id === activeCbtAttempt.examId) || null;
        if (!examDoc) {
          const exSnap = await getDoc(doc(db, 'exams', activeCbtAttempt.examId));
          if (!cancelled && exSnap.exists()) {
            examDoc = { id: exSnap.id, ...(exSnap.data() as Omit<Exam, 'id'>) };
          }
        }
        if (cancelled) return;

        setCbtExamDoc(examDoc);
        setCbtQuestions(questions);

        const hasStoredPoints =
          Array.isArray(activeCbtAttempt.itemPoints) &&
          activeCbtAttempt.itemPoints.length === questions.length;
        const nextPoints = questions.map((q, idx) => {
          if (hasStoredPoints) {
            const p = Number(activeCbtAttempt.itemPoints![idx]);
            if (!Number.isNaN(p) && p >= 0 && p <= 1) return roundScore(p);
          }
          return isQuestionAnswerCorrect(q, activeCbtAttempt.answers[idx]) ? 1 : 0;
        });

        const nextFeedbacks = questions.map((_, idx) =>
          String(activeCbtAttempt.itemFeedbacks?.[idx] ?? '')
        );

        setManualPoints(nextPoints);
        setManualFeedbacks(nextFeedbacks);
        setManualOverallFeedback(activeCbtAttempt.aiFeedback || '');
        setManualGradedByAi(Boolean(activeCbtAttempt.gradedByAi));
        setManualScoreOverride('');
        setHasUnsavedCbtEdits(false);
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : 'Could not load questions for this CBT submission.'
          );
        }
      } finally {
        if (!cancelled) setLoadingCbtQuestions(false);
      }
    };

    void loadQuestionsForAttempt();
    return () => {
      cancelled = true;
    };
  }, [activeCbtAttempt?.id, activeCbtAttempt?.examId, exams]);

  const activeMaxMarks = useMemo(
    () => activeCbtAttempt?.maxMarks || getExamMaxMarks(cbtExamDoc),
    [activeCbtAttempt?.maxMarks, cbtExamDoc]
  );

  const activeAssessmentType =
    activeCbtAttempt?.assessmentType || cbtExamDoc?.assessmentType || 'termly_exam';

  const openQuestionCount = useMemo(
    () =>
      cbtQuestions.filter(
        (q) =>
          q.questionType === 'written' ||
          q.questionType === 'fill_in_gap' ||
          q.options.length === 0
      ).length,
    [cbtQuestions]
  );

  const visibleCbtQuestionIndices = useMemo(() => {
    return cbtQuestions
      .map((q, idx) => ({ q, idx }))
      .filter(({ q }) => {
        if (questionTypeFilter === 'open') {
          return (
            q.questionType === 'written' ||
            q.questionType === 'fill_in_gap' ||
            q.options.length === 0
          );
        }
        return true;
      })
      .map(({ idx }) => idx);
  }, [cbtQuestions, questionTypeFilter]);

  const liveManualSummary = useMemo(() => {
    const totalQs = Math.max(1, cbtQuestions.length || activeCbtAttempt?.totalQuestions || 1);
    const totalPoints = roundScore(
      manualPoints.reduce((sum, p) => sum + Math.max(0, Math.min(1, Number(p) || 0)), 0)
    );
    const maxAllowedPoints = activeCbtAttempt?.totalQuestions ?? totalQs;
    const boundedCorrectCount = roundScore(Math.max(0, Math.min(maxAllowedPoints, totalPoints)));
    const scaledScore = roundScore(
      Math.max(0, Math.min(activeMaxMarks, (totalPoints / totalQs) * activeMaxMarks))
    );
    return {
      totalPoints,
      totalQs,
      boundedCorrectCount,
      scaledScore,
      maxMarks: activeMaxMarks,
    };
  }, [manualPoints, cbtQuestions.length, activeCbtAttempt?.totalQuestions, activeMaxMarks]);

  const decidedExamScore = useMemo(() => {
    const trimmed = manualScoreOverride.trim();
    if (trimmed !== '') {
      const parsed = Number(trimmed);
      if (!Number.isNaN(parsed)) {
        return roundScore(Math.max(0, Math.min(activeMaxMarks, parsed)));
      }
    }
    return cbtQuestions.length > 0
      ? liveManualSummary.scaledScore
      : activeCbtAttempt?.examScore ?? 0;
  }, [
    manualScoreOverride,
    activeMaxMarks,
    cbtQuestions.length,
    liveManualSummary.scaledScore,
    activeCbtAttempt?.examScore,
  ]);

  const persistRowsToBroadsheet = async (
    rowsToSave: LinkedAcademicRecordRow[],
    overrides?: {
      examScore?: number;
      testScore?: number;
      testRemarks?: string;
      testGradedByAi?: boolean;
    }
  ) => {
    const batch = writeBatch(db);

    for (const row of rowsToSave) {
      const hasExamEdit =
        overrides?.examScore !== undefined ||
        examScoreEdits[row.studentKey] !== undefined;
      const rawExamStr =
        overrides?.examScore !== undefined
          ? String(overrides.examScore)
          : examScoreEdits[row.studentKey] !== undefined
          ? examScoreEdits[row.studentKey]
          : String(row.examScore);

      const parsedExam = Number(rawExamStr);
      if (Number.isNaN(parsedExam) || parsedExam < 0 || parsedExam > 70) {
        throw new Error(
          `Exam score for ${row.studentName} must be between 0 and 70.`
        );
      }

      const rawScoreStr =
        overrides?.testScore !== undefined
          ? String(overrides.testScore)
          : testScoreEdits[row.studentKey] !== undefined
          ? testScoreEdits[row.studentKey]
          : String(row.testScore);

      const parsed = Number(rawScoreStr);
      if (Number.isNaN(parsed) || parsed < 0 || parsed > 30) {
        throw new Error(
          `Test score for ${row.studentName} must be between 0 and 30.`
        );
      }

      const examVal = roundScore(parsedExam);
      const testVal = roundScore(parsed);
      const totalVal = roundScore(examVal + testVal);
      const remarkVal = (
        overrides?.testRemarks !== undefined
          ? overrides.testRemarks
          : testRemarkEdits[row.studentKey] !== undefined
          ? testRemarkEdits[row.studentKey]
          : row.testRemarks
      )
        .trim()
        .slice(0, 500);
      const aiFlag =
        overrides?.testGradedByAi !== undefined
          ? overrides.testGradedByAi
          : row.testGradedByAi;

      const ref = doc(db, 'broadsheets', row.entryId);

      if (row.existsInDb) {
        batch.update(ref, {
          examScore: examVal,
          testScore: testVal,
          totalScore: totalVal,
          grade: computeGrade(totalVal),
          examRecordedAuto: hasExamEdit
            ? Boolean(row.lastAttemptId)
            : row.examRecordedAuto,
          testRemarks: remarkVal,
          testGradedByAi: aiFlag,
          updatedBy: profile.uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(ref, {
          classId: selectedClassId,
          subject: selectedSubject,
          term: currentTerm,
          studentKey: row.studentKey,
          studentUid: row.studentUid || '',
          studentName: row.studentName.slice(0, 100),
          admissionNo: row.admissionNo.slice(0, 40),
          teacherId: profile.uid,
          examId: row.examId || '',
          lastAttemptId: row.lastAttemptId || '',
          examScore: examVal,
          testScore: testVal,
          totalScore: totalVal,
          grade: computeGrade(totalVal),
          examRecordedAuto: hasExamEdit
            ? Boolean(row.lastAttemptId)
            : row.examRecordedAuto,
          testRemarks: remarkVal,
          testGradedByAi: aiFlag,
          updatedBy: profile.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      if (hasExamEdit && row.lastAttemptId) {
        const attSnap = await getDoc(doc(db, 'attempts', row.lastAttemptId));
        if (
          attSnap.exists() &&
          (profile.role === 'admin' || attSnap.data().teacherId === profile.uid)
        ) {
          batch.update(doc(db, 'attempts', row.lastAttemptId), {
            examScore: examVal,
            updatedBy: profile.uid,
          });
        }
      }
    }

    await batch.commit();
  };

  const handleSaveSingleRow = async (row: LinkedAcademicRecordRow) => {
    setSavingRowKey(row.studentKey);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await persistRowsToBroadsheet([row]);
      onClearEdits([row.studentKey]);
      setStatusMsg(
        `Saved scores for ${row.studentName} and linked to ${selectedClassId} ${selectedSubject} record.`
      );
    } catch (err) {
      if (err instanceof Error && err.message.includes('must be between 0 and')) {
        setErrorMsg(err.message);
      } else {
        handleFirestoreError(err, OperationType.WRITE, 'broadsheets');
      }
    } finally {
      setSavingRowKey(null);
    }
  };

  const handleSaveAllPending = async () => {
    if (pendingKeys.length === 0) return;
    const targets = mergedRows.filter((r) => pendingKeys.includes(r.studentKey));
    if (targets.length === 0) return;

    setSavingBatch(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await persistRowsToBroadsheet(targets);
      onClearEdits();
      setStatusMsg(
        `Saved ${targets.length} student score record(s) to the ${selectedClassId} ${selectedSubject} broadsheet.`
      );
    } catch (err) {
      if (err instanceof Error && err.message.includes('must be between 0 and')) {
        setErrorMsg(err.message);
      } else {
        handleFirestoreError(err, OperationType.WRITE, 'broadsheets');
      }
    } finally {
      setSavingBatch(false);
    }
  };

  const handleApplyBulkPaste = () => {
    setErrorMsg(null);
    setStatusMsg(null);
    const lines = bulkText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    let matchedCount = 0;
    const unmatched: string[] = [];

    for (const line of lines) {
      const parts = line.split(/[,\t;]+/).map((p) => p.trim());
      if (parts.length < 2) continue;
      const identifier = parts[0].toLowerCase();
      const scoreNum = Number(parts[1]);
      if (Number.isNaN(scoreNum) || scoreNum < 0 || scoreNum > 30) {
        unmatched.push(`${parts[0]} (invalid score "${parts[1]}")`);
        continue;
      }
      const match = mergedRows.find(
        (r) =>
          (r.admissionNo && r.admissionNo.toLowerCase() === identifier) ||
          r.studentName.toLowerCase() === identifier
      );
      if (match) {
        onEditTestScore(match.studentKey, String(roundScore(scoreNum)));
        if (parts[2]) {
          onEditTestRemark(match.studentKey, parts[2].slice(0, 500));
        }
        matchedCount++;
      } else {
        unmatched.push(parts[0]);
      }
    }

    if (matchedCount > 0) {
      setStatusMsg(
        `Matched ${matchedCount} student(s) from pasted scores. Review the preview column and click "Save All Pending Scores".`
      );
    }
    if (unmatched.length > 0) {
      setErrorMsg(
        `Could not match: ${unmatched.slice(0, 5).join(', ')}${
          unmatched.length > 5 ? ` (+${unmatched.length - 5} more)` : ''
        }.`
      );
    }
  };

  const handleScriptFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);

    if (
      file.type === 'application/pdf' ||
      file.type === 'image/png' ||
      file.type === 'image/jpeg' ||
      file.type === 'image/webp'
    ) {
      if (file.size > 8 * 1024 * 1024) {
        setErrorMsg('Uploaded test script PDF/image must be under 8 MB.');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const resultStr = String(reader.result || '');
        const base64 = resultStr.includes(',') ? resultStr.split(',')[1] : resultStr;
        setScriptFile({ name: file.name, mimeType: file.type, base64 });
      };
      reader.readAsDataURL(file);
    } else if (file.name.toLowerCase().endsWith('.txt') || file.name.toLowerCase().endsWith('.md')) {
      const reader = new FileReader();
      reader.onload = () => {
        setStudentResponseText(String(reader.result || ''));
        setScriptFile(null);
      };
      reader.readAsText(file);
    } else {
      setErrorMsg('Upload a PDF, PNG, JPEG, WebP, TXT, or MD file.');
    }
  };

  const handleRunAiTestGrading = async () => {
    if (!activeAiStudent) {
      setErrorMsg('Select or enroll a student in this class first.');
      return;
    }
    if (!studentResponseText.trim() && !scriptFile) {
      setErrorMsg('Paste the student test answers or upload their test script file first.');
      return;
    }

    setGradingAi(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setAiTestResult(null);

    try {
      const idToken = await getApiToken();
      if (!idToken) {
        setErrorMsg('Session expired. Please sign in again.');
        setGradingAi(false);
        return;
      }

      const res = await fetch('/api/ai-grade', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          mode: 'test_script',
          subject: selectedSubject,
          classId: selectedClassId,
          studentName: activeAiStudent.studentName,
          rubricOrQuestions: rubricText,
          studentResponseText,
          fileBase64: scriptFile?.base64,
          mimeType: scriptFile?.mimeType,
          rawMaxMarks,
        }),
      });

      const data = (await res.json()) as AiTestGradingResult & { error?: string };
      if (!res.ok) {
        setErrorMsg(data.error || 'AI grading failed.');
        setGradingAi(false);
        return;
      }

      setAiTestResult(data);
      setOverrideAiScore(String(data.scaledScoreOutOf30));
      setOverrideAiRemark(data.summaryRemark || data.overallFeedback.slice(0, 220));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Network error during AI grading.');
    } finally {
      setGradingAi(false);
    }
  };

  const handleApplyAiTestScore = async () => {
    if (!activeAiStudent) return;
    const scoreNum = Number(overrideAiScore);
    if (Number.isNaN(scoreNum) || scoreNum < 0 || scoreNum > 30) {
      setErrorMsg('AI test score must be a valid number between 0 and 30.');
      return;
    }

    setApplyingAi(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const rounded = roundScore(scoreNum);
      await persistRowsToBroadsheet([activeAiStudent], {
        testScore: rounded,
        testRemarks: overrideAiRemark.trim().slice(0, 500),
        testGradedByAi: true,
      });
      onClearEdits([activeAiStudent.studentKey]);
      setStatusMsg(
        `Applied AI-graded test score (${rounded.toFixed(1)}/30) and feedback to ${activeAiStudent.studentName}'s academic record.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'broadsheets');
    } finally {
      setApplyingAi(false);
    }
  };

  const persistAttemptAndBroadsheet = async (
    attempt: ExamAttempt,
    payload: {
      examScore: number;
      correctCount: number;
      gradedByAi: boolean;
      aiFeedback: string;
      itemPoints: number[];
      itemFeedbacks: string[];
    }
  ) => {
    const parentExam = exams.find((e) => e.id === attempt.examId) || null;
    const attemptMaxMarks = attempt.maxMarks || getExamMaxMarks(parentExam);
    const isTermlyExam =
      (!attempt.assessmentType || attempt.assessmentType === 'termly_exam') &&
      (!parentExam?.assessmentType || parentExam.assessmentType === 'termly_exam');

    const nextExamScore = roundScore(Math.max(0, Math.min(attemptMaxMarks, payload.examScore)));
    const nextCorrectCount = roundScore(
      Math.max(0, Math.min(attempt.totalQuestions, payload.correctCount))
    );

    const batch = writeBatch(db);
    batch.update(doc(db, 'attempts', attempt.id), {
      examScore: nextExamScore,
      correctCount: nextCorrectCount,
      gradedByAi: payload.gradedByAi,
      aiFeedback: payload.aiFeedback.trim().slice(0, 800),
      itemPoints: payload.itemPoints.slice(0, 200),
      itemFeedbacks: payload.itemFeedbacks.slice(0, 200).map((f) => String(f ?? '').slice(0, 260)),
      updatedBy: profile.uid,
    });

    if (isTermlyExam) {
      const broadsheetPool =
        allBroadsheets.length > 0
          ? allBroadsheets
          : mergedRows
              .filter((r) => r.existsInDb && r.existingEntry)
              .map((r) => r.existingEntry!);

      const matchedBs = broadsheetPool.find(
        (b) =>
          b.classId === attempt.classId &&
          b.subject === attempt.subject &&
          (b.lastAttemptId === attempt.id ||
            (b.studentUid && b.studentUid === attempt.studentUid) ||
            (b.admissionNo &&
              attempt.admissionNo &&
              b.admissionNo.toLowerCase() === attempt.admissionNo.toLowerCase()) ||
            b.studentName.trim().toLowerCase() === attempt.studentName.trim().toLowerCase())
      );

      const matchedRoster = rosters.find(
        (r) =>
          r.classId === attempt.classId &&
          ((r.linkedUid && r.linkedUid === attempt.studentUid) ||
            (r.admissionNo &&
              attempt.admissionNo &&
              r.admissionNo.toLowerCase() === attempt.admissionNo.toLowerCase()) ||
            r.fullName.trim().toLowerCase() === attempt.studentName.trim().toLowerCase())
      );

      const fallbackStudentKey = matchedRoster?.id || attempt.studentUid;
      const fallbackEntryId = buildBroadsheetId(
        attempt.classId,
        attempt.subject,
        fallbackStudentKey
      );

      let targetEntryId = matchedBs?.id || fallbackEntryId;
      let existingEntry: BroadsheetEntry | null = matchedBs || null;

      if (!existingEntry) {
        const snap = await getDoc(doc(db, 'broadsheets', targetEntryId));
        if (snap.exists()) {
          existingEntry = { id: snap.id, ...(snap.data() as Omit<BroadsheetEntry, 'id'>) };
        }
      }

      if (existingEntry) {
        const newTotal = roundScore(nextExamScore + existingEntry.testScore);
        batch.update(doc(db, 'broadsheets', targetEntryId), {
          examScore: nextExamScore,
          totalScore: newTotal,
          grade: computeGrade(newTotal),
          examRecordedAuto: true,
          updatedBy: profile.uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        const newTotal = roundScore(nextExamScore);
        batch.set(doc(db, 'broadsheets', targetEntryId), {
          classId: attempt.classId,
          subject: attempt.subject,
          term: attempt.term || currentTerm,
          studentKey: fallbackStudentKey,
          studentUid: attempt.studentUid || '',
          studentName: attempt.studentName.slice(0, 100),
          admissionNo: (attempt.admissionNo || '').slice(0, 40),
          teacherId: attempt.teacherId || profile.uid,
          examId: attempt.examId || '',
          lastAttemptId: attempt.id,
          examScore: nextExamScore,
          testScore: 0,
          totalScore: newTotal,
          grade: computeGrade(newTotal),
          examRecordedAuto: true,
          testRemarks: '',
          testGradedByAi: false,
          updatedBy: profile.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    await batch.commit();
  };

  const handleSetQuestionPoints = (qIdx: number, pts: number) => {
    const bounded = Math.round(Math.max(0, Math.min(1, pts)) * 100) / 100;
    setManualPoints((prev) => {
      const next = [...prev];
      next[qIdx] = bounded;
      return next;
    });
    setManualScoreOverride('');
    setManualGradedByAi(false);
    setHasUnsavedCbtEdits(true);
  };

  const handleSetQuestionFeedback = (qIdx: number, text: string) => {
    setManualFeedbacks((prev) => {
      const next = [...prev];
      next[qIdx] = text.slice(0, 260);
      return next;
    });
    setManualGradedByAi(false);
    setHasUnsavedCbtEdits(true);
  };

  const handleSaveManualCbtGrade = async () => {
    if (
      !activeCbtAttempt ||
      (profile.role !== 'admin' && profile.uid !== activeCbtAttempt.teacherId)
    ) {
      return;
    }

    const hasOverride = manualScoreOverride.trim() !== '';
    if (hasOverride) {
      const parsedOverride = Number(manualScoreOverride);
      if (
        Number.isNaN(parsedOverride) ||
        parsedOverride < 0 ||
        parsedOverride > activeMaxMarks
      ) {
        setErrorMsg(
          `Decided score for ${activeCbtAttempt.studentName} must be between 0 and ${activeMaxMarks}.`
        );
        return;
      }
    }

    setSavingCbtManual(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const cleanPoints =
        cbtQuestions.length > 0
          ? cbtQuestions.map((_, idx) =>
              Math.round(Math.max(0, Math.min(1, Number(manualPoints[idx] ?? 0) || 0)) * 100) / 100
            )
          : activeCbtAttempt.itemPoints || [];
      const cleanFeedbacks =
        cbtQuestions.length > 0
          ? cbtQuestions.map((_, idx) =>
              String(manualFeedbacks[idx] ?? '').trim().slice(0, 260)
            )
          : activeCbtAttempt.itemFeedbacks || [];

      const finalScore = decidedExamScore;
      const finalCorrectCount = hasOverride
        ? activeCbtAttempt.correctCount
        : liveManualSummary.boundedCorrectCount;
      const finalAiFlag = hasOverride ? false : manualGradedByAi;

      await persistAttemptAndBroadsheet(activeCbtAttempt, {
        examScore: finalScore,
        correctCount: finalCorrectCount,
        gradedByAi: finalAiFlag,
        aiFeedback: manualOverallFeedback,
        itemPoints: cleanPoints,
        itemFeedbacks: cleanFeedbacks,
      });

      const isTermly = !activeAssessmentType || activeAssessmentType === 'termly_exam';
      setManualScoreOverride('');
      setHasUnsavedCbtEdits(false);
      setStatusMsg(
        `Saved ${
          hasOverride
            ? 'teacher-decided'
            : finalAiFlag
              ? 'auto-graded'
              : 'manually graded'
        } ${getAssessmentTypeLabel(activeAssessmentType)} score (${finalScore.toFixed(1)}/${activeMaxMarks}) for ${activeCbtAttempt.studentName}${
          isTermly ? ' and updated the class broadsheet' : ''
        }.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `attempts/${activeCbtAttempt.id}`);
    } finally {
      setSavingCbtManual(false);
    }
  };

  const handleSaveQuickSheetRow = async (att: ExamAttempt) => {
    if (profile.role !== 'admin' && profile.uid !== att.teacherId) return;
    const parentExam = exams.find((e) => e.id === att.examId) || null;
    const attMax = att.maxMarks || getExamMaxMarks(parentExam);

    const rawScoreStr =
      attemptScoreEdits[att.id] !== undefined
        ? attemptScoreEdits[att.id]
        : String(att.examScore);
    const parsedScore = Number(rawScoreStr);
    if (Number.isNaN(parsedScore) || parsedScore < 0 || parsedScore > attMax) {
      setErrorMsg(
        `Score for ${att.studentName} must be between 0 and ${attMax}.`
      );
      return;
    }

    const nextFeedback =
      attemptFeedbackEdits[att.id] !== undefined
        ? attemptFeedbackEdits[att.id]
        : att.aiFeedback || '';

    setSavingAttemptId(att.id);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const nextScore = roundScore(parsedScore);
      await persistAttemptAndBroadsheet(att, {
        examScore: nextScore,
        correctCount: att.correctCount,
        gradedByAi: false,
        aiFeedback: nextFeedback,
        itemPoints: att.itemPoints || [],
        itemFeedbacks: att.itemFeedbacks || [],
      });

      setAttemptScoreEdits((prev) => {
        const next = { ...prev };
        delete next[att.id];
        return next;
      });
      setAttemptFeedbackEdits((prev) => {
        const next = { ...prev };
        delete next[att.id];
        return next;
      });

      if (activeCbtAttempt && activeCbtAttempt.id === att.id) {
        setManualOverallFeedback(nextFeedback);
        setManualGradedByAi(false);
        setManualScoreOverride('');
        setHasUnsavedCbtEdits(false);
      }

      const isTermly =
        (!att.assessmentType || att.assessmentType === 'termly_exam') &&
        (!parentExam?.assessmentType || parentExam.assessmentType === 'termly_exam');
      setStatusMsg(
        `Saved teacher-decided score (${nextScore.toFixed(1)}/${attMax}) for ${att.studentName}${
          isTermly ? ' and synced to the class broadsheet' : ''
        }.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `attempts/${att.id}`);
    } finally {
      setSavingAttemptId(null);
    }
  };

  const handleSaveAllQuickSheetEdits = async () => {
    const dirtyIds = Array.from(
      new Set([
        ...Object.keys(attemptScoreEdits),
        ...Object.keys(attemptFeedbackEdits),
      ])
    );
    const targets = filteredCbtAttempts.filter(
      (att) =>
        dirtyIds.includes(att.id) &&
        (profile.role === 'admin' || profile.uid === att.teacherId)
    );
    if (targets.length === 0) return;

    setSavingAttemptSheet(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      for (const att of targets) {
        const parentExam = exams.find((e) => e.id === att.examId) || null;
        const attMax = att.maxMarks || getExamMaxMarks(parentExam);
        const rawScoreStr =
          attemptScoreEdits[att.id] !== undefined
            ? attemptScoreEdits[att.id]
            : String(att.examScore);
        const parsedScore = Number(rawScoreStr);
        if (Number.isNaN(parsedScore) || parsedScore < 0 || parsedScore > attMax) {
          throw new Error(
            `Score for ${att.studentName} must be between 0 and ${attMax}.`
          );
        }
      }

      for (const att of targets) {
        const rawScoreStr =
          attemptScoreEdits[att.id] !== undefined
            ? attemptScoreEdits[att.id]
            : String(att.examScore);
        const nextScore = roundScore(Number(rawScoreStr));
        const nextFeedback =
          attemptFeedbackEdits[att.id] !== undefined
            ? attemptFeedbackEdits[att.id]
            : att.aiFeedback || '';

        await persistAttemptAndBroadsheet(att, {
          examScore: nextScore,
          correctCount: att.correctCount,
          gradedByAi: false,
          aiFeedback: nextFeedback,
          itemPoints: att.itemPoints || [],
          itemFeedbacks: att.itemFeedbacks || [],
        });

        if (activeCbtAttempt && activeCbtAttempt.id === att.id) {
          setManualOverallFeedback(nextFeedback);
          setManualGradedByAi(false);
          setManualScoreOverride('');
          setHasUnsavedCbtEdits(false);
        }
      }

      setAttemptScoreEdits({});
      setAttemptFeedbackEdits({});
      setStatusMsg(
        `Saved teacher-decided scores for ${targets.length} assessment submission(s).`
      );
    } catch (err) {
      if (err instanceof Error && err.message.includes('must be between 0 and')) {
        setErrorMsg(err.message);
      } else {
        handleFirestoreError(err, OperationType.UPDATE, 'attempts');
      }
    } finally {
      setSavingAttemptSheet(false);
    }
  };

  const runAutoGradeRequest = async (
    attempt: ExamAttempt,
    questions: ExamQuestion[],
    examDoc: Exam | null,
    idToken: string
  ) => {
    const maxMarks = attempt.maxMarks || getExamMaxMarks(examDoc);
    const payloadItems = questions.map((q, idx) => ({
      index: idx,
      questionType:
        q.questionType === 'written'
          ? 'written'
          : q.questionType === 'fill_in_gap' || q.options.length === 0
            ? 'fill_in_gap'
            : 'obj',
      prompt: q.prompt,
      options: q.options,
      correctIndex: q.correctIndex,
      acceptedAnswers: q.acceptedAnswers || [],
      markingScheme: q.markingScheme || '',
      studentAnswer: String(attempt.answers[idx] ?? ''),
    }));

    const res = await fetch('/api/auto-grade-cbt', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        subject: attempt.subject,
        classId: attempt.classId,
        studentName: attempt.studentName,
        comprehensionPassage: examDoc?.comprehensionPassage || '',
        allowAiSemantic: true,
        maxMarks,
        items: payloadItems,
      }),
    });

    const data = (await res.json()) as {
      correctCount: number;
      totalQuestions: number;
      examScore: number;
      maxMarks?: number;
      gradedByAi: boolean;
      overallFeedback: string;
      itemPoints: number[];
      itemFeedbacks: string[];
      error?: string;
    };

    if (!res.ok) {
      throw new Error(data.error || 'Automatic CBT grading failed.');
    }
    return data;
  };

  const handleAutoGradeSingleAttempt = async () => {
    if (!activeCbtAttempt || cbtQuestions.length === 0) {
      setErrorMsg('No assessment questions loaded for this student attempt.');
      return;
    }

    setGradingAi(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const idToken = await getApiToken();
      if (!idToken) {
        setErrorMsg('Session expired. Please sign in again.');
        setGradingAi(false);
        return;
      }

      const data = await runAutoGradeRequest(
        activeCbtAttempt,
        cbtQuestions,
        cbtExamDoc,
        idToken
      );

      setManualPoints(data.itemPoints);
      setManualFeedbacks(data.itemFeedbacks);
      setManualOverallFeedback(data.overallFeedback || '');
      setManualGradedByAi(Boolean(data.gradedByAi));
      setManualScoreOverride('');

      if (profile.role === 'admin' || profile.uid === activeCbtAttempt.teacherId) {
        await persistAttemptAndBroadsheet(activeCbtAttempt, {
          examScore: data.examScore,
          correctCount: data.correctCount,
          gradedByAi: Boolean(data.gradedByAi),
          aiFeedback: data.overallFeedback || '',
          itemPoints: data.itemPoints,
          itemFeedbacks: data.itemFeedbacks,
        });
        setHasUnsavedCbtEdits(false);
        setStatusMsg(
          `Automatically graded ${activeCbtAttempt.studentName}'s responses against the marking scheme (${data.examScore.toFixed(1)}/${activeMaxMarks}). You can fine-tune any question below.`
        );
      } else {
        setHasUnsavedCbtEdits(true);
        setStatusMsg(
          `Auto-graded preview loaded (${data.examScore.toFixed(1)}/${activeMaxMarks}).`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to run automatic CBT grading.');
    } finally {
      setGradingAi(false);
    }
  };

  const handleAutoGradeAllFilteredAttempts = async () => {
    if (filteredCbtAttempts.length === 0) return;

    setAutoGradingAll(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const idToken = await getApiToken();
      if (!idToken) {
        setErrorMsg('Session expired. Please sign in again.');
        setAutoGradingAll(false);
        return;
      }

      const questionsCache = new Map<string, ExamQuestion[]>();
      const examDocCache = new Map<string, Exam | null>();
      let gradedCount = 0;

      for (const att of filteredCbtAttempts) {
        if (profile.role !== 'admin' && profile.uid !== att.teacherId) continue;

        let qs = questionsCache.get(att.examId);
        if (!qs) {
          const qSnap = await getDocs(
            query(collection(db, 'exams', att.examId, 'questions'), where('examId', '==', att.examId))
          );
          qs = qSnap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<ExamQuestion, 'id'>) }))
            .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
          questionsCache.set(att.examId, qs);
        }
        if (qs.length === 0) continue;

        let exDoc = examDocCache.get(att.examId);
        if (exDoc === undefined) {
          exDoc = exams.find((e) => e.id === att.examId) || null;
          if (!exDoc) {
            const exSnap = await getDoc(doc(db, 'exams', att.examId));
            exDoc = exSnap.exists()
              ? { id: exSnap.id, ...(exSnap.data() as Omit<Exam, 'id'>) }
              : null;
          }
          examDocCache.set(att.examId, exDoc);
        }

        const data = await runAutoGradeRequest(att, qs, exDoc, idToken);
        await persistAttemptAndBroadsheet(att, {
          examScore: data.examScore,
          correctCount: data.correctCount,
          gradedByAi: Boolean(data.gradedByAi),
          aiFeedback: data.overallFeedback || '',
          itemPoints: data.itemPoints,
          itemFeedbacks: data.itemFeedbacks,
        });

        if (activeCbtAttempt && att.id === activeCbtAttempt.id) {
          setManualPoints(data.itemPoints);
          setManualFeedbacks(data.itemFeedbacks);
          setManualOverallFeedback(data.overallFeedback || '');
          setManualGradedByAi(Boolean(data.gradedByAi));
          setManualScoreOverride('');
          setHasUnsavedCbtEdits(false);
        }
        gradedCount++;
      }

      setStatusMsg(
        `Automatically evaluated ${gradedCount} submitted assessment(s) against their marking schemes and updated scores.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Batch automatic CBT grading failed.'
      );
    } finally {
      setAutoGradingAll(false);
    }
  };

  const handleAddStudentAnswerToKey = async (q: ExamQuestion, studentAnswer: string) => {
    const clean = studentAnswer.trim().slice(0, 300);
    if (!clean) return;
    if ((q.acceptedAnswers || []).some((a) => normalizeGapAnswer(a) === normalizeGapAnswer(clean))) {
      return;
    }
    if ((q.acceptedAnswers || []).length >= 10) {
      setErrorMsg('Maximum of 10 accepted answer variants reached for this question.');
      return;
    }

    setAddingKeyQuestionId(q.id);
    setErrorMsg(null);
    try {
      const nextAccepted = [...(q.acceptedAnswers || []), clean].slice(0, 10);
      await updateDoc(doc(db, 'exams', q.examId, 'questions', q.id), {
        acceptedAnswers: nextAccepted,
      });
      setCbtQuestions((prev) =>
        prev.map((item) =>
          item.id === q.id ? { ...item, acceptedAnswers: nextAccepted } : item
        )
      );
      const qIdx = cbtQuestions.findIndex((item) => item.id === q.id);
      if (qIdx >= 0) {
        handleSetQuestionPoints(qIdx, 1);
      }
      setStatusMsg(`Added "${clean}" to the accepted answers key for Question ${qIdx + 1}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `exams/${q.examId}/questions/${q.id}`);
    } finally {
      setAddingKeyQuestionId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Top Actions */}
      <div className="no-print flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Test Scores (/30) &amp; CBT Exam Grading (/70)
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Record 30% Continuous Assessment scores, or grade submitted CBT exams (including Fill-in-the-Gap answers) manually and automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setAiMode('cbt_review');
              document
                .getElementById('ai-grading-workbench')
                ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg whitespace-nowrap shrink-0"
          >
            <PenLine className="w-3.5 h-3.5" />
            Grade CBT &amp; Fill-in-the-Gap ({attempts.length})
          </button>
          <button
            type="button"
            onClick={() => setShowBulkPaste((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
          >
            <ClipboardList className="w-3.5 h-3.5" />
            {showBulkPaste ? 'Hide Bulk Paste' : 'Bulk Paste Scores'}
          </button>
          <button
            type="button"
            onClick={() =>
              downloadBroadsheetCsv(
                selectedClassId,
                selectedSubject,
                mergedRows.map((r) => ({
                  id: r.entryId,
                  classId: selectedClassId,
                  subject: selectedSubject,
                  term: currentTerm,
                  studentKey: r.studentKey,
                  studentUid: r.studentUid,
                  studentName: r.studentName,
                  admissionNo: r.admissionNo,
                  teacherId: r.teacherId,
                  examId: r.examId,
                  lastAttemptId: r.lastAttemptId,
                  examScore: r.examScore,
                  testScore: r.testScore,
                  totalScore: r.totalScore,
                  grade: computeGrade(r.totalScore),
                  examRecordedAuto: r.examRecordedAuto,
                  testRemarks: r.testRemarks,
                  testGradedByAi: r.testGradedByAi,
                  updatedBy: profile.uid,
                }))
              )
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
          >
            <Printer className="w-3.5 h-3.5" />
            Print
          </button>
          <button
            type="button"
            disabled={savingBatch || pendingKeys.length === 0}
            onClick={handleSaveAllPending}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
          >
            <Save className="w-3.5 h-3.5" />
            {savingBatch
              ? 'Saving...'
              : pendingKeys.length > 0
              ? `Save All Pending (${pendingKeys.length})`
              : 'All Scores Saved'}
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="no-print grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Linked Academic Records</p>
          <p className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {mergedRows.length}
          </p>
          <p className="text-xs text-slate-500 mt-1">
            {selectedClassId} · {selectedSubject}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">CBT Exam Synced (/70)</p>
          <p className="font-mono text-2xl font-bold text-emerald-700 mt-1 tabular-nums">
            {mergedRows.filter((r) => r.examRecordedAuto).length}
          </p>
          <p className="text-xs text-slate-500 mt-1">Auto-recorded attempts</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Test Recorded (/30)</p>
          <p className="font-mono text-2xl font-bold text-blue-700 mt-1 tabular-nums">
            {gradedTestCount}
          </p>
          <p className="text-xs text-slate-500 mt-1">Linked to broadsheet</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Class Test Average</p>
          <p className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {avgTestScore.toFixed(1)}
            <span className="text-sm font-normal text-slate-500"> / 30</span>
          </p>
          <p className="text-xs text-slate-500 mt-1">{currentTerm}</p>
        </div>
      </div>

      {errorMsg && (
        <div className="no-print p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div className="no-print p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{statusMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusMsg(null)}
            className="text-xs font-medium text-emerald-700 hover:underline whitespace-nowrap shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Filter & Roster Link Bar */}
      <div className="no-print bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="flex flex-wrap items-end gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">
                Class
              </label>
              <select
                value={selectedClassId}
                onChange={(e) => {
                  const code = e.target.value;
                  onChangeClassId(code);
                  const cls = classList.find((c) => c.code === code);
                  if (cls?.subjects[0]) onChangeSubject(cls.subjects[0]);
                  onClearEdits();
                }}
                className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                {groupedClasses.map((grp) => (
                  <optgroup key={grp.id} label={grp.label}>
                    {grp.classes.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code} — {c.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">
                Subject
              </label>
              <select
                value={selectedSubject}
                onChange={(e) => {
                  onChangeSubject(e.target.value);
                  onClearEdits();
                }}
                className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                {currentClassSubjects.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div className="relative w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search student name..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newStudentName.trim()) return;
              await onAddStudentToRoster(newStudentName);
              setNewStudentName('');
            }}
            className="flex flex-wrap items-end gap-2"
          >
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">
                Add Student to {selectedClassId} Roster
              </label>
              <input
                type="text"
                required
                value={newStudentName}
                onChange={(e) => setNewStudentName(e.target.value)}
                placeholder="Student full name"
                className="px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <button
              type="submit"
              disabled={addingRoster}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap shrink-0"
            >
              <UserPlus className="w-3.5 h-3.5" />
              Enroll
            </button>
          </form>
        </div>

        {showBulkPaste && (
          <div className="pt-4 border-t border-slate-200 space-y-3">
            <div className="flex items-center justify-between gap-4">
              <p className="text-xs text-slate-600">
                Paste comma- or tab-separated lines (<span className="font-mono">StudentName, TestScore, OptionalRemark</span>) to match existing records and stage scores out of 30.
              </p>
            </div>
            <textarea
              rows={4}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={'Amina Yusuf, 24.5, Good classwork\nChinedu Obi, 27, Excellent problem solving'}
              className="w-full px-3.5 py-2.5 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={handleApplyBulkPaste}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0"
              >
                Match & Populate Scores
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Section 1: Manual 30% Test Score Entry Table */}
      <section className="print-sheet bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">
              01. Editable Broadsheet Scores (/70 Exam &amp; /30 Test) — {selectedClassId} · {selectedSubject}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Edit either the Exam (/70) or Test (/30) score directly to decide each student&apos;s linked academic broadsheet total.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-600 tabular-nums">
            {filteredRows.length} Record(s)
          </span>
        </div>

        {filteredRows.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No students found in {selectedClassId} for {selectedSubject}. Enroll a student above or publish a CBT exam for students to appear automatically.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="py-3 px-4">Student Name</th>
                  <th className="py-3 px-4">Linked Academic Record</th>
                  <th className="py-3 px-4 text-right">Exam (/70)</th>
                  <th className="py-3 px-4 text-right">Test Input (/30)</th>
                  <th className="py-3 px-4">Remarks / Feedback</th>
                  <th className="py-3 px-4 text-right">Total (/100)</th>
                  <th className="py-3 px-4 text-center">Grade</th>
                  <th className="no-print py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 tabular-nums">
                {filteredRows.map((row) => {
                  const examScoreStr =
                    examScoreEdits[row.studentKey] !== undefined
                      ? examScoreEdits[row.studentKey]
                      : String(row.examScore);
                  const scoreStr =
                    testScoreEdits[row.studentKey] !== undefined
                      ? testScoreEdits[row.studentKey]
                      : String(row.testScore);
                  const remarkStr =
                    testRemarkEdits[row.studentKey] !== undefined
                      ? testRemarkEdits[row.studentKey]
                      : row.testRemarks;
                  const isDirty =
                    examScoreEdits[row.studentKey] !== undefined ||
                    testScoreEdits[row.studentKey] !== undefined ||
                    testRemarkEdits[row.studentKey] !== undefined;
                  const effectiveGrade = computeGrade(row.totalScore);

                  return (
                    <tr
                      key={row.studentKey}
                      className={isDirty ? 'bg-blue-50/40' : 'hover:bg-slate-50/70'}
                    >
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900">{row.studentName}</p>
                        <p className="text-xs font-mono text-slate-500 mt-0.5">
                          {selectedClassId}
                        </p>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5 text-xs text-slate-700">
                          <Link2 className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                          <span>{row.linkedSourceLabel}</span>
                        </div>
                        {row.testGradedByAi && (
                          <p className="text-[11px] text-emerald-700 mt-0.5">
                            AI-graded test score
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <input
                          type="number"
                          min={0}
                          max={70}
                          step={0.5}
                          value={examScoreStr}
                          onChange={(e) => onEditExamScore(row.studentKey, e.target.value)}
                          aria-label={`Exam score out of 70 for ${row.studentName}`}
                          className="no-print w-20 px-2.5 py-1.5 text-right font-mono text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                        <span className="hidden print-only font-mono">
                          {row.examScore.toFixed(1)}
                        </span>
                        <span className="block text-[11px] font-sans text-slate-400 mt-0.5">
                          {row.examRecordedAuto
                            ? 'Auto / Synced CBT'
                            : row.examScore > 0
                              ? 'Teacher Decided'
                              : 'Editable'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <input
                          type="number"
                          min={0}
                          max={30}
                          step={0.5}
                          value={scoreStr}
                          onChange={(e) => onEditTestScore(row.studentKey, e.target.value)}
                          aria-label={`Test score out of 30 for ${row.studentName}`}
                          className="no-print w-20 px-2.5 py-1.5 text-right font-mono text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                        <span className="hidden print-only font-mono">
                          {row.testScore.toFixed(1)}
                        </span>
                      </td>
                      <td className="py-3 px-4 min-w-[180px]">
                        <input
                          type="text"
                          maxLength={500}
                          value={remarkStr}
                          onChange={(e) => onEditTestRemark(row.studentKey, e.target.value)}
                          placeholder="Optional note or feedback"
                          className="no-print w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                        <span className="hidden print-only text-xs">{row.testRemarks || '—'}</span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">
                        {row.totalScore.toFixed(1)}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <span className="font-mono font-bold text-blue-700">
                          {effectiveGrade}
                        </span>
                        <span className="block text-[11px] text-slate-500">
                          {getGradeRemark(effectiveGrade)}
                        </span>
                      </td>
                      <td className="no-print py-3 px-4 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setAiMode('test_script');
                              setAiTargetStudentKey(row.studentKey);
                              setAiTestResult(null);
                              document
                                .getElementById('ai-grading-workbench')
                                ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                            }}
                            title="Grade this student's test with AI"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg whitespace-nowrap shrink-0"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            AI Grade
                          </button>
                          <button
                            type="button"
                            disabled={!isDirty || savingRowKey === row.studentKey}
                            onClick={() => handleSaveSingleRow(row)}
                            className="px-2.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded-lg whitespace-nowrap shrink-0"
                          >
                            {savingRowKey === row.studentKey ? 'Saving...' : 'Save'}
                          </button>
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

      {/* Section 2: AI Grading Workbench */}
      <section
        id="ai-grading-workbench"
        className="no-print bg-white border border-slate-200 rounded-xl p-6 space-y-6"
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">
              02. Grading Workbench — Marking-Scheme Correlation &amp; Manual Review
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Manually or automatically grade Written, Fill-in-the-Gap &amp; Objective assessments (balanced against your marking scheme), or grade written 30% test scripts with AI.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start md:self-auto">
            <button
              type="button"
              onClick={() => setAiMode('cbt_review')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                aiMode === 'cbt_review'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Grade Assessments &amp; CBT (Manual &amp; Auto)
            </button>
            <button
              type="button"
              onClick={() => setAiMode('test_script')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                aiMode === 'test_script'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              AI Grade 30% Test Script
            </button>
          </div>
        </div>

        {aiMode === 'test_script' ? (
          <div className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Target Student Academic Record ({selectedClassId} · {selectedSubject})
                </label>
                <select
                  value={activeAiStudent?.studentKey || ''}
                  onChange={(e) => {
                    setAiTargetStudentKey(e.target.value);
                    setAiTestResult(null);
                  }}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  {mergedRows.length === 0 ? (
                    <option value="">No students enrolled in {selectedClassId}</option>
                  ) : (
                    mergedRows.map((r) => (
                      <option key={r.studentKey} value={r.studentKey}>
                        {r.studentName} — Current Exam: {r.examScore.toFixed(1)}/70 · Test: {r.testScore.toFixed(1)}/30
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Test Raw Max Marks (Auto-Scales to /30)
                </label>
                <input
                  type="number"
                  min={5}
                  max={100}
                  value={rawMaxMarks}
                  onChange={(e) => setRawMaxMarks(Number(e.target.value) || 30)}
                  className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Test Questions & Marking Rubric (Optional)
                </label>
                <textarea
                  rows={6}
                  value={rubricText}
                  onChange={(e) => setRubricText(e.target.value)}
                  placeholder="e.g., Q1 (10 marks): Define osmosis and give two biological examples.&#10;Q2 (20 marks): Explain the difference between mitosis and meiosis..."
                  className="w-full px-3.5 py-2.5 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <label className="block text-xs font-medium text-slate-700">
                    Student Written Answers or Uploaded Test Script
                  </label>
                  <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg whitespace-nowrap shrink-0">
                    <Upload className="w-3.5 h-3.5" />
                    Upload Script (PDF / Photo / TXT)
                    <input
                      type="file"
                      accept=".txt,.md,.pdf,.png,.jpg,.jpeg,.webp"
                      onChange={handleScriptFileUpload}
                      className="hidden"
                    />
                  </label>
                </div>

                {scriptFile && (
                  <div className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-xs flex items-center justify-between gap-3">
                    <span className="font-medium text-slate-800 truncate">
                      Attached Script: {scriptFile.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => setScriptFile(null)}
                      className="text-red-600 hover:underline whitespace-nowrap shrink-0"
                    >
                      Remove
                    </button>
                  </div>
                )}

                <textarea
                  rows={scriptFile ? 4 : 6}
                  value={studentResponseText}
                  onChange={(e) => setStudentResponseText(e.target.value)}
                  placeholder="Paste the student's written test answers here (or upload a PDF/photo of their paper above)..."
                  className="w-full px-3.5 py-2.5 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            <div className="flex items-center justify-end">
              <button
                type="button"
                disabled={gradingAi || !activeAiStudent}
                onClick={handleRunAiTestGrading}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0"
              >
                <Sparkles className="w-4 h-4" />
                {gradingAi ? 'Grading Student Script...' : 'Grade 30% Test with AI'}
              </button>
            </div>

            {aiTestResult && (
              <div className="pt-5 border-t border-slate-200 space-y-5">
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                  <div className="lg:col-span-4 p-5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                    <p className="text-xs font-medium text-slate-500">AI Suggested Test Score</p>
                    <p className="font-mono text-3xl font-bold text-blue-700 tabular-nums">
                      {aiTestResult.scaledScoreOutOf30.toFixed(1)}
                      <span className="text-base font-normal text-slate-500"> / 30</span>
                    </p>
                    <p className="text-xs text-slate-600 tabular-nums">
                      Raw score: {aiTestResult.rawScore} / {aiTestResult.rawMaxMarks}
                    </p>
                    <p className="text-xs text-slate-700 leading-relaxed">
                      {aiTestResult.overallFeedback}
                    </p>
                  </div>

                  <div className="lg:col-span-8 space-y-4">
                    <div className="overflow-x-auto border border-slate-200 rounded-xl">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                          <tr>
                            <th className="py-2.5 px-4">Criterion / Question</th>
                            <th className="py-2.5 px-4 text-right">Marks</th>
                            <th className="py-2.5 px-4">AI Feedback</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 tabular-nums">
                          {aiTestResult.breakdown.map((item, idx) => (
                            <tr key={idx}>
                              <td className="py-2.5 px-4 font-medium text-slate-900">
                                {item.criterion}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono font-semibold text-slate-800 whitespace-nowrap">
                                {item.marksAwarded} / {item.maxMarks}
                              </td>
                              <td className="py-2.5 px-4 text-slate-600">{item.feedback}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                      <div className="sm:col-span-3">
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Final Score (/30)
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={30}
                          step={0.5}
                          value={overrideAiScore}
                          onChange={(e) => setOverrideAiScore(e.target.value)}
                          className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div className="sm:col-span-6">
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Academic Record Remark
                        </label>
                        <input
                          type="text"
                          maxLength={500}
                          value={overrideAiRemark}
                          onChange={(e) => setOverrideAiRemark(e.target.value)}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <button
                          type="button"
                          disabled={applyingAi || !activeAiStudent}
                          onClick={handleApplyAiTestScore}
                          className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0"
                        >
                          <FileSpreadsheet className="w-3.5 h-3.5" />
                          {applyingAi ? 'Applying...' : 'Save to Record'}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-5">
            {/* Exam & Student Selector + Automatic Grading Controls */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
              <div className="lg:col-span-4">
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Filter by CBT Exam
                </label>
                <select
                  value={cbtExamFilter}
                  onChange={(e) => {
                    setCbtExamFilter(e.target.value);
                    setSelectedAttemptId('');
                  }}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="all">
                    All Submitted Exams ({attempts.length} total)
                  </option>
                  {cbtExamOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.title} ({opt.classId} · {opt.subject}) — {opt.count}
                    </option>
                  ))}
                </select>
              </div>

              <div className="lg:col-span-4">
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Select Student Submission
                </label>
                <select
                  value={activeCbtAttempt?.id || ''}
                  onChange={(e) => setSelectedAttemptId(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  {filteredCbtAttempts.length === 0 ? (
                    <option value="">No submitted assessments found yet</option>
                  ) : (
                    filteredCbtAttempts.map((att) => {
                      const attMax = att.maxMarks || getExamMaxMarks(exams.find((e) => e.id === att.examId));
                      return (
                        <option key={att.id} value={att.id}>
                          {att.studentName} — {att.examScore.toFixed(1)}/{attMax} (
                          {att.gradedByAi ? 'Auto/AI' : 'Key/Manual'})
                        </option>
                      );
                    })
                  )}
                </select>
              </div>

              <div className="lg:col-span-4 flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={gradingAi || autoGradingAll || !activeCbtAttempt || loadingCbtQuestions}
                  onClick={handleAutoGradeSingleAttempt}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                >
                  <Bot className="w-4 h-4" />
                  {gradingAi ? 'Auto-Grading...' : 'Auto-Grade This Student'}
                </button>
                <button
                  type="button"
                  disabled={
                    autoGradingAll || gradingAi || filteredCbtAttempts.length === 0
                  }
                  onClick={handleAutoGradeAllFilteredAttempts}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                >
                  <Sparkles className="w-3.5 h-3.5 text-blue-700" />
                  {autoGradingAll
                    ? 'Auto-Grading All...'
                    : `Auto-Grade All (${filteredCbtAttempts.length})`}
                </button>
              </div>
            </div>

            {/* View Mode Switcher: Detailed Question Review vs Quick Score Sheet */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-lg">
                <button
                  type="button"
                  onClick={() => setCbtViewStyle('detailed')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                    cbtViewStyle === 'detailed'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Detailed Question Review
                </button>
                <button
                  type="button"
                  onClick={() => setCbtViewStyle('quick_sheet')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                    cbtViewStyle === 'quick_sheet'
                      ? 'bg-white text-blue-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Quick Score Sheet ({filteredCbtAttempts.length})
                </button>
              </div>
              <p className="text-xs text-slate-500">
                Teachers can type any final score directly to override auto-calculated totals.
              </p>
            </div>

            {cbtViewStyle === 'quick_sheet' ? (
              filteredCbtAttempts.length === 0 ? (
                <div className="p-8 rounded-xl bg-slate-50 border border-slate-200 text-center text-sm text-slate-600">
                  No submitted assessments found for the selected filter.
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 overflow-hidden bg-white">
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-display text-sm font-bold text-slate-900">
                        Quick Score Edit Sheet — All Assessment Submissions
                      </h3>
                      <p className="text-xs text-slate-500">
                        Decide and edit scores across Weekly Assignments, Monthly Assessments, and Termly Exams.
                      </p>
                    </div>
                    {(() => {
                      const dirtyCount = filteredCbtAttempts.filter(
                        (att) =>
                          (attemptScoreEdits[att.id] !== undefined ||
                            attemptFeedbackEdits[att.id] !== undefined) &&
                          (profile.role === 'admin' || profile.uid === att.teacherId)
                      ).length;
                      return (
                        <button
                          type="button"
                          disabled={savingAttemptSheet || dirtyCount === 0}
                          onClick={handleSaveAllQuickSheetEdits}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                        >
                          <Save className="w-3.5 h-3.5" />
                          {savingAttemptSheet
                            ? 'Saving Edits...'
                            : dirtyCount > 0
                              ? `Save All Score Edits (${dirtyCount})`
                              : 'All Scores Saved'}
                        </button>
                      );
                    })()}
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="py-3 px-4">Student</th>
                          <th className="py-3 px-4">Assessment &amp; Subject</th>
                          <th className="py-3 px-4 text-right">Q-Correct</th>
                          <th className="py-3 px-4 text-right">Decided Score</th>
                          <th className="py-3 px-4">Teacher Feedback</th>
                          <th className="py-3 px-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 tabular-nums">
                        {filteredCbtAttempts.map((att) => {
                          const parentExam = exams.find((e) => e.id === att.examId);
                          const attMax = att.maxMarks || getExamMaxMarks(parentExam);
                          const attType =
                            att.assessmentType || parentExam?.assessmentType || 'termly_exam';
                          const canEdit =
                            profile.role === 'admin' || profile.uid === att.teacherId;
                          const scoreStr =
                            attemptScoreEdits[att.id] !== undefined
                              ? attemptScoreEdits[att.id]
                              : String(att.examScore);
                          const feedbackStr =
                            attemptFeedbackEdits[att.id] !== undefined
                              ? attemptFeedbackEdits[att.id]
                              : att.aiFeedback || '';
                          const isRowDirty =
                            attemptScoreEdits[att.id] !== undefined ||
                            attemptFeedbackEdits[att.id] !== undefined;

                          return (
                            <tr
                              key={att.id}
                              className={isRowDirty ? 'bg-blue-50/40' : 'hover:bg-slate-50/70'}
                            >
                              <td className="py-3 px-4">
                                <p className="font-semibold text-slate-900">{att.studentName}</p>
                                <p className="text-xs font-mono text-slate-500">{att.classId}</p>
                              </td>
                              <td className="py-3 px-4">
                                <p className="text-xs font-semibold text-slate-800">
                                  {att.examTitle}
                                </p>
                                <p className="text-[11px] text-slate-500">
                                  {att.subject} · {getAssessmentTypeLabel(attType)} (/{attMax})
                                </p>
                              </td>
                              <td className="py-3 px-4 text-right font-mono text-xs text-slate-600">
                                {att.correctCount}/{att.totalQuestions}
                              </td>
                              <td className="py-3 px-4 text-right">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  <input
                                    type="number"
                                    min={0}
                                    max={attMax}
                                    step={0.5}
                                    disabled={!canEdit}
                                    value={scoreStr}
                                    onChange={(e) =>
                                      setAttemptScoreEdits((prev) => ({
                                        ...prev,
                                        [att.id]: e.target.value,
                                      }))
                                    }
                                    aria-label={`Decided score for ${att.studentName}`}
                                    className="w-20 px-2.5 py-1.5 text-right font-mono text-sm border border-slate-300 rounded-md bg-white disabled:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                                  />
                                  <span className="text-xs font-mono text-slate-500">
                                    / {attMax}
                                  </span>
                                </div>
                              </td>
                              <td className="py-3 px-4 min-w-[200px]">
                                <input
                                  type="text"
                                  maxLength={800}
                                  disabled={!canEdit}
                                  value={feedbackStr}
                                  onChange={(e) =>
                                    setAttemptFeedbackEdits((prev) => ({
                                      ...prev,
                                      [att.id]: e.target.value,
                                    }))
                                  }
                                  placeholder="Optional remark for student..."
                                  className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white disabled:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                                />
                              </td>
                              <td className="py-3 px-4 text-right">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedAttemptId(att.id);
                                      setCbtViewStyle('detailed');
                                    }}
                                    className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap shrink-0"
                                  >
                                    Review Qs
                                  </button>
                                  {canEdit && (
                                    <button
                                      type="button"
                                      disabled={!isRowDirty || savingAttemptId === att.id}
                                      onClick={() => void handleSaveQuickSheetRow(att)}
                                      className="px-2.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded-lg whitespace-nowrap shrink-0"
                                    >
                                      {savingAttemptId === att.id ? 'Saving...' : 'Save'}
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
                </div>
              )
            ) : !activeCbtAttempt ? (
              <div className="p-8 rounded-xl bg-slate-50 border border-slate-200 text-center text-sm text-slate-600">
                No students have submitted an assessment yet. Once students submit, their Written, Fill-in-the-Gap, and Objective responses will appear here for marking-scheme correlation grading and manual review.
              </div>
            ) : loadingCbtQuestions ? (
              <div className="p-8 rounded-xl bg-slate-50 border border-slate-200 text-center text-sm text-slate-600">
                Loading questions and {activeCbtAttempt.studentName}&apos;s submitted answers...
              </div>
            ) : (
              <div className="space-y-4 pt-2 border-t border-slate-200">
                {/* Collapsible Comprehension Passage Reference */}
                {cbtExamDoc?.comprehensionPassage?.trim() && (
                  <div className="rounded-xl border border-blue-200 bg-blue-50/40 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setShowPassagePreview((v) => !v)}
                      className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-blue-50/80 transition-colors"
                    >
                      <span className="inline-flex items-center gap-2 text-xs font-semibold text-blue-900">
                        <BookOpen className="w-4 h-4 text-blue-700" />
                        Comprehension Passage Reference
                        {cbtExamDoc.passageTitle ? ` — ${cbtExamDoc.passageTitle}` : ''}
                      </span>
                      {showPassagePreview ? (
                        <ChevronUp className="w-4 h-4 text-blue-700" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-blue-700" />
                      )}
                    </button>
                    {showPassagePreview && (
                      <div className="px-4 pb-4 pt-1 border-t border-blue-100 max-h-60 overflow-y-auto text-xs leading-relaxed text-slate-700 whitespace-pre-wrap">
                        {cbtExamDoc.comprehensionPassage}
                      </div>
                    )}
                  </div>
                )}

                {/* Score Summary & Save Bar */}
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-sm font-bold text-slate-900">
                          {activeCbtAttempt.studentName}
                        </h3>
                        <span className="text-xs font-mono text-slate-500">
                          {activeCbtAttempt.classId} · {activeCbtAttempt.subject}
                        </span>
                        <span className="text-xs text-slate-400" aria-hidden="true">·</span>
                        <span className="text-xs font-medium text-blue-700">
                          {getAssessmentTypeLabel(activeAssessmentType)} ({activeMaxMarks} Marks)
                        </span>
                        <span className="text-xs text-slate-400" aria-hidden="true">·</span>
                        <span className="text-xs font-medium text-slate-600">
                          {activeCbtAttempt.examTitle}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-1">
                        Adjust individual questions below or enter a custom <span className="font-semibold text-slate-700">Decided Score</span> directly to override the question sum.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-5 tabular-nums shrink-0">
                      <div>
                        <p className="text-[11px] font-medium text-slate-500">Saved Score</p>
                        <p className="font-mono text-lg font-bold text-slate-700">
                          {activeCbtAttempt.examScore.toFixed(1)}
                          <span className="text-xs font-normal text-slate-500"> / {activeMaxMarks}</span>
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] font-medium text-slate-500">
                          Question Sum ({liveManualSummary.totalPoints}/{liveManualSummary.totalQs})
                        </p>
                        <p className="font-mono text-lg font-bold text-slate-700">
                          {liveManualSummary.scaledScore.toFixed(1)}
                          <span className="text-xs font-normal text-slate-500"> / {activeMaxMarks}</span>
                        </p>
                      </div>
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <label
                            htmlFor="decided-cbt-score-input"
                            className="text-[11px] font-semibold text-blue-800"
                          >
                            Decided Score (/ {activeMaxMarks})
                          </label>
                          {manualScoreOverride.trim() !== '' && (
                            <button
                              type="button"
                              onClick={() => setManualScoreOverride('')}
                              className="text-[10px] font-medium text-blue-700 hover:underline"
                            >
                              Reset to Q-Sum
                            </button>
                          )}
                        </div>
                        <input
                          id="decided-cbt-score-input"
                          type="number"
                          min={0}
                          max={activeMaxMarks}
                          step={0.5}
                          disabled={profile.role !== 'admin' && profile.uid !== activeCbtAttempt.teacherId}
                          value={
                            manualScoreOverride !== ''
                              ? manualScoreOverride
                              : String(
                                  cbtQuestions.length > 0
                                    ? liveManualSummary.scaledScore
                                    : activeCbtAttempt.examScore
                                )
                          }
                          onChange={(e) => {
                            setManualScoreOverride(e.target.value);
                            setManualGradedByAi(false);
                            setHasUnsavedCbtEdits(true);
                          }}
                          className="w-24 px-2.5 py-1.5 text-right font-mono text-base font-bold text-blue-700 border border-blue-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </div>
                      {(profile.role === 'admin' || profile.uid === activeCbtAttempt.teacherId) && (
                        <button
                          type="button"
                          disabled={savingCbtManual}
                          onClick={handleSaveManualCbtGrade}
                          className={`inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                            hasUnsavedCbtEdits
                              ? 'bg-emerald-700 hover:bg-emerald-800 shadow-sm'
                              : 'bg-slate-900 hover:bg-slate-800'
                          } disabled:opacity-50`}
                        >
                          <Save className="w-3.5 h-3.5" />
                          {savingCbtManual
                            ? 'Saving Grade...'
                            : hasUnsavedCbtEdits
                              ? `Save Score (${decidedExamScore.toFixed(1)}/${activeMaxMarks})`
                              : 'Save Assessment Score'}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center pt-3 border-t border-slate-200">
                    <div className="md:col-span-5 flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg self-start">
                      <button
                        type="button"
                        onClick={() => setQuestionTypeFilter('all')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          questionTypeFilter === 'all'
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        All Questions ({cbtQuestions.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setQuestionTypeFilter('open')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          questionTypeFilter === 'open'
                            ? 'bg-blue-700 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Written &amp; Gap ({openQuestionCount})
                      </button>
                    </div>
                    <div className="md:col-span-7">
                      <input
                        type="text"
                        maxLength={800}
                        value={manualOverallFeedback}
                        onChange={(e) => {
                          setManualOverallFeedback(e.target.value);
                          setHasUnsavedCbtEdits(true);
                        }}
                        placeholder="Overall assessment feedback remark for the student (optional)..."
                        className="w-full px-3.5 py-2 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                  </div>
                </div>

                {/* Per-Question Manual & Auto Grading List */}
                {cbtQuestions.length === 0 ? (
                  <div className="p-6 rounded-xl border border-slate-200 text-center text-xs text-slate-500">
                    Question breakdown is unavailable for this submission, but you can edit the Decided Score above directly.
                  </div>
                ) : visibleCbtQuestionIndices.length === 0 ? (
                  <div className="p-6 rounded-xl border border-slate-200 text-center text-xs text-slate-500">
                    This assessment does not contain Written or Fill-in-the-Gap questions. Switch to &ldquo;All Questions&rdquo; to view Objective answers.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {visibleCbtQuestionIndices.map((qIdx) => {
                      const q = cbtQuestions[qIdx];
                      const isWritten = q.questionType === 'written';
                      const isGap =
                        !isWritten && (q.questionType === 'fill_in_gap' || q.options.length === 0);
                      const rawAns = activeCbtAttempt.answers[qIdx];
                      const studentAnswerText =
                        isWritten || isGap
                          ? String(rawAns ?? '').trim()
                          : rawAns !== '' && rawAns !== undefined && !Number.isNaN(Number(rawAns))
                            ? `${['A', 'B', 'C', 'D'][Number(rawAns)] || '?'}. ${q.options[Number(rawAns)] || ''}`
                            : '';
                      const expectedKeyText = isWritten
                        ? q.markingScheme?.trim() || (q.acceptedAnswers || []).join(', ') || '(No marking scheme set)'
                        : isGap
                          ? (q.acceptedAnswers || []).join(' / ') || '(No key set)'
                          : `${['A', 'B', 'C', 'D'][q.correctIndex] || 'A'}. ${q.options[q.correctIndex] || ''}`;

                      const pts = manualPoints[qIdx] ?? 0;
                      const feedbackStr = manualFeedbacks[qIdx] ?? '';
                      const canAddToKey =
                        isGap &&
                        studentAnswerText.length > 0 &&
                        !(q.acceptedAnswers || []).some(
                          (a) => normalizeGapAnswer(a) === normalizeGapAnswer(studentAnswerText)
                        ) &&
                        (profile.role === 'admin' || profile.uid === q.teacherId);

                      return (
                        <div
                          key={q.id || qIdx}
                          className={`p-4 rounded-xl border transition-colors ${
                            isWritten || isGap
                              ? 'border-blue-200 bg-blue-50/20'
                              : 'border-slate-200 bg-white'
                          }`}
                        >
                          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                            <div className="space-y-2.5 flex-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-mono font-bold text-slate-700">
                                  Q{qIdx + 1}
                                </span>
                                <span className="text-slate-300" aria-hidden="true">·</span>
                                <span className="font-semibold text-blue-800">
                                  {isWritten
                                    ? 'Written Response (Marking Scheme)'
                                    : isGap
                                      ? 'Fill in the Gap'
                                      : 'Objective (OBJ)'}
                                </span>
                              </div>

                              <p className="text-sm font-medium text-slate-900 leading-relaxed">
                                {q.prompt}
                              </p>

                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                                <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                                  <span className="block text-[11px] font-medium text-slate-500 mb-1">
                                    Student&apos;s Response
                                  </span>
                                  <span
                                    className={`whitespace-pre-wrap break-words ${
                                      isWritten ? 'font-sans' : 'font-mono font-semibold'
                                    } ${
                                      studentAnswerText ? 'text-slate-900' : 'text-slate-400 italic'
                                    }`}
                                  >
                                    {studentAnswerText || '(No answer submitted)'}
                                  </span>
                                </div>

                                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex items-start justify-between gap-2">
                                  <div className="min-w-0 space-y-1">
                                    <span className="block text-[11px] font-medium text-slate-500">
                                      {isWritten ? 'Marking Scheme & Expected Concepts' : 'Accepted Answer Key'}
                                    </span>
                                    <p
                                      className={`whitespace-pre-wrap break-words text-slate-700 ${
                                        isWritten ? 'font-sans leading-relaxed' : 'font-mono'
                                      }`}
                                    >
                                      {expectedKeyText}
                                    </p>
                                    {!isWritten && q.markingScheme?.trim() && (
                                      <p className="text-[11px] text-slate-500 pt-1 border-t border-slate-200">
                                        Note: {q.markingScheme}
                                      </p>
                                    )}
                                  </div>
                                  {canAddToKey && (
                                    <button
                                      type="button"
                                      disabled={addingKeyQuestionId === q.id}
                                      onClick={() =>
                                        void handleAddStudentAnswerToKey(q, studentAnswerText)
                                      }
                                      title="Save this student answer as an accepted variant in the exam answer key"
                                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md whitespace-nowrap shrink-0"
                                    >
                                      <PlusCircle className="w-3 h-3" />
                                      {addingKeyQuestionId === q.id ? 'Adding...' : 'Add to Key'}
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>

                            {/* Manual Mark Controls (Calibrated Quarter-Point Scale) */}
                            <div className="lg:w-80 shrink-0 space-y-2.5 pt-2 lg:pt-0 border-t lg:border-t-0 lg:border-l border-slate-200 lg:pl-4">
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <div className="inline-flex items-center gap-1 flex-wrap">
                                  {[1, 0.75, 0.5, 0.25, 0].map((val) => {
                                    const isActive = Math.abs(pts - val) <= 0.02;
                                    const activeClass =
                                      val === 1
                                        ? 'bg-emerald-700 border-emerald-700 text-white'
                                        : val === 0
                                          ? 'bg-red-600 border-red-600 text-white'
                                          : 'bg-amber-600 border-amber-600 text-white';
                                    return (
                                      <button
                                        key={val}
                                        type="button"
                                        onClick={() => handleSetQuestionPoints(qIdx, val)}
                                        className={`inline-flex items-center gap-0.5 px-2 py-1 text-[11px] font-semibold rounded-md border transition-colors ${
                                          isActive
                                            ? activeClass
                                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                                        }`}
                                      >
                                        {val === 1 && <Check className="w-3 h-3" />}
                                        {val === 0 && <X className="w-3 h-3" />}
                                        {val === 1 || val === 0 ? val.toFixed(1) : val}
                                      </button>
                                    );
                                  })}
                                </div>

                                <input
                                  type="number"
                                  min={0}
                                  max={1}
                                  step={0.05}
                                  value={pts}
                                  onChange={(e) =>
                                    handleSetQuestionPoints(qIdx, Number(e.target.value) || 0)
                                  }
                                  aria-label={`Points for Question ${qIdx + 1}`}
                                  className="w-16 px-2 py-1 text-right font-mono text-xs border border-slate-300 rounded-md bg-white"
                                />
                              </div>

                              <input
                                type="text"
                                maxLength={260}
                                value={feedbackStr}
                                onChange={(e) =>
                                  handleSetQuestionFeedback(qIdx, e.target.value)
                                }
                                placeholder="Correlation / marking-scheme note (optional)"
                                className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
