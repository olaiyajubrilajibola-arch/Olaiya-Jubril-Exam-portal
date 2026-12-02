import React, { useMemo, useState } from 'react';
import {
  collection,
  doc,
  getDocs,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  Download,
  FileSpreadsheet,
  Link2,
  Printer,
  Save,
  Search,
  Sparkles,
  Upload,
  UserPlus,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  AcademicClass,
  AiCbtReviewResult,
  AiTestGradingResult,
  BroadsheetEntry,
  computeGrade,
  ExamAttempt,
  ExamQuestion,
  getGradeRemark,
  roundScore,
  UserProfile,
} from '../types';
import { downloadBroadsheetCsv } from '../utils/schoolData';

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
  attempts: ExamAttempt[];
  mergedRows: LinkedAcademicRecordRow[];
  testScoreEdits: Record<string, string>;
  testRemarkEdits: Record<string, string>;
  onEditTestScore: (studentKey: string, val: string) => void;
  onEditTestRemark: (studentKey: string, val: string) => void;
  onClearEdits: (keys?: string[]) => void;
  onAddStudentToRoster: (name: string) => Promise<void>;
  addingRoster: boolean;
}

export const TestScoreGradingPanel: React.FC<TestScoreGradingPanelProps> = ({
  profile,
  classList,
  selectedClassId,
  selectedSubject,
  onChangeClassId,
  onChangeSubject,
  getApiToken,
  attempts,
  mergedRows,
  testScoreEdits,
  testRemarkEdits,
  onEditTestScore,
  onEditTestRemark,
  onClearEdits,
  onAddStudentToRoster,
  addingRoster,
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

  // AI Grading Workbench state
  const [aiMode, setAiMode] = useState<'test_script' | 'cbt_review'>('test_script');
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

  // AI CBT Review state
  const [selectedAttemptId, setSelectedAttemptId] = useState<string>('');
  const [aiCbtResult, setAiCbtResult] = useState<AiCbtReviewResult | null>(null);
  const [aiCbtQuestions, setAiCbtQuestions] = useState<ExamQuestion[]>([]);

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
      ...Object.keys(testScoreEdits),
      ...Object.keys(testRemarkEdits),
    ]);
    return Array.from(keys);
  }, [testScoreEdits, testRemarkEdits]);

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

  const filteredAttemptsForSubject = useMemo(() => {
    const matching = attempts.filter(
      (a) => a.classId === selectedClassId && a.subject === selectedSubject
    );
    return matching.length > 0 ? matching : attempts;
  }, [attempts, selectedClassId, selectedSubject]);

  const activeCbtAttempt = useMemo(
    () =>
      filteredAttemptsForSubject.find((a) => a.id === selectedAttemptId) ||
      filteredAttemptsForSubject[0] ||
      null,
    [filteredAttemptsForSubject, selectedAttemptId]
  );

  const persistRowsToBroadsheet = async (
    rowsToSave: LinkedAcademicRecordRow[],
    overrides?: {
      testScore?: number;
      testRemarks?: string;
      testGradedByAi?: boolean;
    }
  ) => {
    const batch = writeBatch(db);

    for (const row of rowsToSave) {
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

      const testVal = roundScore(parsed);
      const totalVal = roundScore(row.examScore + testVal);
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
          testScore: testVal,
          totalScore: totalVal,
          grade: computeGrade(totalVal),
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
          examScore: row.examScore,
          testScore: testVal,
          totalScore: totalVal,
          grade: computeGrade(totalVal),
          examRecordedAuto: row.examRecordedAuto,
          testRemarks: remarkVal,
          testGradedByAi: aiFlag,
          updatedBy: profile.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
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
        `Saved 30% test score for ${row.studentName} and linked to ${selectedClassId} ${selectedSubject} record.`
      );
    } catch (err) {
      if (err instanceof Error && err.message.includes('must be between 0 and 30')) {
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
        `Saved ${targets.length} test score record(s) to the ${selectedClassId} ${selectedSubject} broadsheet.`
      );
    } catch (err) {
      if (err instanceof Error && err.message.includes('must be between 0 and 30')) {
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

  const handleRunAiCbtReview = async () => {
    if (!activeCbtAttempt) {
      setErrorMsg('No submitted CBT exam attempts available to review.');
      return;
    }

    setGradingAi(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setAiCbtResult(null);

    try {
      const idToken = await getApiToken();
      if (!idToken) {
        setErrorMsg('Session expired. Please sign in again.');
        setGradingAi(false);
        return;
      }

      const qSnap = await getDocs(
        query(
          collection(db, 'exams', activeCbtAttempt.examId, 'questions'),
          where('examId', '==', activeCbtAttempt.examId)
        )
      );
      const questions = qSnap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ExamQuestion, 'id'>),
        }))
        .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
      setAiCbtQuestions(questions);

      if (questions.length === 0) {
        setErrorMsg('No questions found for this CBT exam attempt.');
        setGradingAi(false);
        return;
      }

      const cbtItems = questions.map((q, idx) => {
        const rawAns = activeCbtAttempt.answers[idx];
        const isGap = q.questionType === 'fill_in_gap' || q.options.length === 0;
        const correctAnsStr = isGap
          ? (q.acceptedAnswers || []).join(' / ')
          : `${['A', 'B', 'C', 'D'][q.correctIndex] || 'A'}: ${q.options[q.correctIndex] || ''}`;
        const studentAnsStr = isGap
          ? String(rawAns ?? '').trim() || '(Unanswered)'
          : rawAns !== '' && rawAns !== undefined && !Number.isNaN(Number(rawAns))
          ? `${['A', 'B', 'C', 'D'][Number(rawAns)] || '?'}: ${q.options[Number(rawAns)] || ''}`
          : '(Unanswered)';

        return {
          index: idx + 1,
          questionType: isGap ? ('fill_in_gap' as const) : ('obj' as const),
          prompt: q.prompt,
          correctAnswer: correctAnsStr,
          studentAnswer: studentAnsStr,
        };
      });

      const res = await fetch('/api/ai-grade', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          mode: 'cbt_review',
          subject: activeCbtAttempt.subject,
          classId: activeCbtAttempt.classId,
          studentName: activeCbtAttempt.studentName,
          cbtItems,
        }),
      });

      const data = (await res.json()) as AiCbtReviewResult & { error?: string };
      if (!res.ok) {
        setErrorMsg(data.error || 'AI CBT review failed.');
        setGradingAi(false);
        return;
      }

      setAiCbtResult(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to run AI CBT grading review.');
    } finally {
      setGradingAi(false);
    }
  };

  const handleApplyAdminAiCbtScore = async () => {
    if (
      !activeCbtAttempt ||
      !aiCbtResult ||
      (profile.role !== 'admin' && profile.uid !== activeCbtAttempt.teacherId)
    ) {
      return;
    }
    setApplyingAi(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const nextExamScore = roundScore(Math.max(0, Math.min(70, aiCbtResult.recommendedScoreOutOf70)));
      const nextCorrectCount = roundScore(
        Math.max(0, Math.min(activeCbtAttempt.totalQuestions, aiCbtResult.recommendedCorrectCount))
      );

      const matchedBroadsheet = mergedRows.find(
        (r) =>
          r.lastAttemptId === activeCbtAttempt.id ||
          (r.studentUid && r.studentUid === activeCbtAttempt.studentUid) ||
          (r.admissionNo &&
            activeCbtAttempt.admissionNo &&
            r.admissionNo.toLowerCase() === activeCbtAttempt.admissionNo.toLowerCase())
      );

      const batch = writeBatch(db);
      batch.update(doc(db, 'attempts', activeCbtAttempt.id), {
        examScore: nextExamScore,
        correctCount: nextCorrectCount,
        gradedByAi: true,
        aiFeedback: (aiCbtResult.overallFeedback || '').slice(0, 800),
        itemPoints: aiCbtResult.items.map((it) => it.points),
        itemFeedbacks: aiCbtResult.items.map((it) => (it.feedback || '').slice(0, 260)),
        updatedBy: profile.uid,
      });

      if (matchedBroadsheet?.existsInDb) {
        const newTotal = roundScore(nextExamScore + matchedBroadsheet.testScore);
        batch.update(doc(db, 'broadsheets', matchedBroadsheet.entryId), {
          examScore: nextExamScore,
          totalScore: newTotal,
          grade: computeGrade(newTotal),
          updatedBy: profile.uid,
          updatedAt: serverTimestamp(),
        });
      }

      await batch.commit();
      setStatusMsg(
        `Applied AI CBT grade (${nextExamScore.toFixed(1)}/70) to ${activeCbtAttempt.studentName}'s attempt and broadsheet.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `attempts/${activeCbtAttempt.id}`);
    } finally {
      setApplyingAi(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Top Actions */}
      <div className="no-print flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            30% Test Scores & AI Grading
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Manually record 30% Continuous Assessment test scores directly onto existing student academic records, or grade scripts with AI.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
                {classList.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} — {c.name}
                  </option>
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
              01. Manual 30% Test Score Entry — {selectedClassId} · {selectedSubject}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Each entry updates the linked academic broadsheet record and combines with the auto-recorded 70% CBT exam score.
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
                  const scoreStr =
                    testScoreEdits[row.studentKey] !== undefined
                      ? testScoreEdits[row.studentKey]
                      : String(row.testScore);
                  const remarkStr =
                    testRemarkEdits[row.studentKey] !== undefined
                      ? testRemarkEdits[row.studentKey]
                      : row.testRemarks;
                  const isDirty =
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
                      <td className="py-3 px-4 text-right font-mono text-slate-700">
                        <span>{row.examScore.toFixed(1)}</span>
                        <span className="block text-[11px] font-sans text-slate-400">
                          {row.examRecordedAuto ? 'Auto CBT' : 'Awaiting CBT'}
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
              02. AI Grading Workbench
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Grade written 30% Continuous Assessment test scripts (text, PDF, or photo) or run AI grading review on submitted CBT exam attempts.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start md:self-auto">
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
            <button
              type="button"
              onClick={() => setAiMode('cbt_review')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                aiMode === 'cbt_review'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              AI Review CBT Attempt (/70)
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
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="flex-1">
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Select Submitted CBT Exam Attempt to AI-Review
                </label>
                <select
                  value={activeCbtAttempt?.id || ''}
                  onChange={(e) => {
                    setSelectedAttemptId(e.target.value);
                    setAiCbtResult(null);
                  }}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  {filteredAttemptsForSubject.length === 0 ? (
                    <option value="">No submitted CBT exam attempts found yet</option>
                  ) : (
                    filteredAttemptsForSubject.map((att) => (
                      <option key={att.id} value={att.id}>
                        {att.studentName} — {att.examTitle} · Auto Score: {att.examScore.toFixed(1)}/70
                      </option>
                    ))
                  )}
                </select>
              </div>

              <button
                type="button"
                disabled={gradingAi || !activeCbtAttempt}
                onClick={handleRunAiCbtReview}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0"
              >
                <Sparkles className="w-4 h-4" />
                {gradingAi ? 'Reviewing Answers...' : 'Run AI CBT Grading Review'}
              </button>
            </div>

            {aiCbtResult && activeCbtAttempt && (
              <div className="pt-5 border-t border-slate-200 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-slate-500">
                      AI Evaluation for {activeCbtAttempt.studentName} ({activeCbtAttempt.examTitle})
                    </p>
                    <p className="text-sm text-slate-800">{aiCbtResult.overallFeedback}</p>
                  </div>

                  <div className="flex items-center gap-6 tabular-nums shrink-0">
                    <div>
                      <p className="text-xs text-slate-500">Auto-Graded</p>
                      <p className="font-mono text-lg font-bold text-slate-900">
                        {activeCbtAttempt.examScore.toFixed(1)} / 70
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">AI Recommended</p>
                      <p className="font-mono text-lg font-bold text-blue-700">
                        {aiCbtResult.recommendedScoreOutOf70.toFixed(1)} / 70
                      </p>
                    </div>
                    {(profile.role === 'admin' || profile.uid === activeCbtAttempt.teacherId) && (
                      <button
                        type="button"
                        disabled={applyingAi}
                        onClick={handleApplyAdminAiCbtScore}
                        className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0"
                      >
                        {applyingAi ? 'Applying...' : 'Apply AI CBT Score'}
                      </button>
                    )}
                  </div>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                      <tr>
                        <th className="py-2.5 px-4 w-12">Q#</th>
                        <th className="py-2.5 px-4">Question & Student Answer</th>
                        <th className="py-2.5 px-4">AI Verdict</th>
                        <th className="py-2.5 px-4">AI Rationale</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 tabular-nums">
                      {aiCbtResult.items.map((item) => {
                        const q = aiCbtQuestions[item.index - 1];
                        const rawAns = activeCbtAttempt.answers[item.index - 1];
                        return (
                          <tr key={item.index}>
                            <td className="py-2.5 px-4 font-mono text-slate-600">{item.index}</td>
                            <td className="py-2.5 px-4 max-w-md">
                              <p className="font-medium text-slate-900">{q?.prompt || 'Question'}</p>
                              <p className="text-slate-500 font-mono mt-0.5">
                                Student:{' '}
                                {q?.questionType === 'fill_in_gap'
                                  ? String(rawAns ?? '').trim() || '(Blank)'
                                  : rawAns !== '' && !Number.isNaN(Number(rawAns))
                                  ? q?.options[Number(rawAns)] || String(rawAns)
                                  : '(Blank)'}
                              </p>
                            </td>
                            <td className="py-2.5 px-4 whitespace-nowrap">
                              <span
                                className={`font-semibold ${
                                  item.verdict === 'correct'
                                    ? 'text-emerald-700'
                                    : item.verdict === 'partial'
                                    ? 'text-amber-700'
                                    : 'text-red-700'
                                }`}
                              >
                                {item.verdict === 'correct'
                                  ? 'Correct (1.0)'
                                  : item.verdict === 'partial'
                                  ? 'Partial (0.5)'
                                  : 'Incorrect (0.0)'}
                              </span>
                            </td>
                            <td className="py-2.5 px-4 text-slate-600">{item.feedback}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
