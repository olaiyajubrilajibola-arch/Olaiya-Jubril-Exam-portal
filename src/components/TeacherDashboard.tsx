import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  deleteDoc,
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
  Activity,
  AlertCircle,
  BookOpen,
  BookOpenCheck,
  CalendarCheck2,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  FileText,
  FileUp,
  Image as ImageIcon,
  Lock,
  LogOut,
  Plus,
  Printer,
  Save,
  Send,
  Shield,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import { db } from '../firebase';
import {
  AcademicClass,
  ASSESSMENT_TYPE_OPTIONS,
  AssessmentType,
  buildBroadsheetId,
  buildRosterId,
  BroadsheetEntry,
  computeGrade,
  DraftQuestion,
  Exam,
  ExamAttempt,
  ExamSession,
  getAssessmentTypeLabel,
  getDefaultDurationForAssessment,
  getDefaultMarksForAssessment,
  getExamMaxMarks,
  isExternalOtherExamType,
  QuestionType,
  RosterStudent,
  roundScore,
  sanitizeId,
  UserProfile,
} from '../types';
import mammoth from 'mammoth';
import { ApiTokenGetter, apiFetchWithAuth, readApiJson } from '../utils/apiClient';
import { parseQuestionsClientSide } from '../utils/structuredQuestionParser';
import {
  downloadBroadsheetCsv,
  ensureClassDocumentExists,
  formatTimestamp,
  getMergedClassCatalog,
  groupClassesByCurriculum,
  SAMPLE_QUESTION_SHEET,
} from '../utils/schoolData';
import { AttendancePanel } from './AttendancePanel';
import { ExamDashboard } from './ExamDashboard';
import {
  LinkedAcademicRecordRow,
  TestScoreGradingPanel,
} from './TestScoreGradingPanel';

interface TeacherDashboardProps {
  profile: UserProfile;
  availableClasses: AcademicClass[];
  getApiToken: ApiTokenGetter;
  onSignOut: () => Promise<void>;
  onSwitchToAdmin?: () => void;
}

type TeacherTab = 'exams' | 'monitor' | 'test_scores' | 'converter' | 'broadsheets' | 'attendance';

export const TeacherDashboard: React.FC<TeacherDashboardProps> = ({
  profile,
  availableClasses,
  getApiToken,
  onSignOut,
  onSwitchToAdmin,
}) => {
  const [activeTab, setActiveTab] = useState<TeacherTab>('exams');
  const [selectedMonitorExamId, setSelectedMonitorExamId] = useState<string | null>(null);
  const [gradingPreset, setGradingPreset] = useState<{
    mode: 'test_script' | 'cbt_review';
    examId?: string | null;
    attemptId?: string | null;
    nonce: number;
  }>({ mode: 'test_script', nonce: 0 });
  const [exams, setExams] = useState<Exam[]>([]);
  const [attempts, setAttempts] = useState<ExamAttempt[]>([]);
  const [examSessions, setExamSessions] = useState<ExamSession[]>([]);
  const [rosters, setRosters] = useState<RosterStudent[]>([]);
  const [broadsheets, setBroadsheets] = useState<BroadsheetEntry[]>([]);
  const [loading, setLoading] = useState(true);

  const classList = useMemo(
    () => getMergedClassCatalog(availableClasses),
    [availableClasses]
  );

  const groupedClasses = useMemo(
    () => groupClassesByCurriculum(classList),
    [classList]
  );

  const [examTypeFilter, setExamTypeFilter] = useState<'all' | AssessmentType | 'other_mocks'>('all');

  // --- Converter / Exam Builder State ---
  const [examTitle, setExamTitle] = useState('');
  const [examClassId, setExamClassId] = useState(classList[4]?.code || classList[0]?.code || 'SS2');
  const [examSubject, setExamSubject] = useState('Mathematics');
  const [examTerm, setExamTerm] = useState('First Term 2026');
  const [assessmentType, setAssessmentType] = useState<AssessmentType>('termly_exam');
  const [examTotalMarks, setExamTotalMarks] = useState<number>(70);
  const [examDueDate, setExamDueDate] = useState<string>('');
  const [durationMinutes, setDurationMinutes] = useState(40);
  const [instructions, setInstructions] = useState(
    'Answer all questions carefully. Scores are automatically recorded upon submission.'
  );
  const [passageTitle, setPassageTitle] = useState('');
  const [comprehensionPassage, setComprehensionPassage] = useState('');
  const [passageFileName, setPassageFileName] = useState<string | null>(null);
  const [extractingPassage, setExtractingPassage] = useState(false);
  const [autoGradeEnabled, setAutoGradeEnabled] = useState(true);
  const [rawQuestionText, setRawQuestionText] = useState('');
  const [uploadedFile, setUploadedFile] = useState<{
    name: string;
    mimeType: string;
    base64?: string;
    previewUrl?: string;
  } | null>(null);
  const [questionMode, setQuestionMode] = useState<'mixed' | QuestionType>('mixed');
  const [converting, setConverting] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [convertNotice, setConvertNotice] = useState<string | null>(null);
  const [draftQuestions, setDraftQuestions] = useState<DraftQuestion[]>([]);
  const [savingExam, setSavingExam] = useState(false);

  // --- Existing Exam Passage & Auto-Grading Modal State ---
  const [editingExamMeta, setEditingExamMeta] = useState<Exam | null>(null);
  const [modalPassageTitle, setModalPassageTitle] = useState('');
  const [modalPassageText, setModalPassageText] = useState('');
  const [modalAutoGrade, setModalAutoGrade] = useState(true);
  const [modalExtractingPassage, setModalExtractingPassage] = useState(false);
  const [modalSavingMeta, setModalSavingMeta] = useState(false);
  const [modalMetaError, setModalMetaError] = useState<string | null>(null);

  // --- Broadsheet & Test Score State ---
  const [bsClassId, setBsClassId] = useState(classList[4]?.code || classList[0]?.code || 'SS2');
  const [bsSubject, setBsSubject] = useState('Mathematics');
  const [examScoreEdits, setExamScoreEdits] = useState<Record<string, string>>({});
  const [testScoreEdits, setTestScoreEdits] = useState<Record<string, string>>({});
  const [testRemarkEdits, setTestRemarkEdits] = useState<Record<string, string>>({});
  const [savingBroadsheet, setSavingBroadsheet] = useState(false);
  const [bsStatusMsg, setBsStatusMsg] = useState<string | null>(null);
  const [examsActionError, setExamsActionError] = useState<string | null>(null);
  const [newStudentName, setNewStudentName] = useState('');
  const [addingRoster, setAddingRoster] = useState(false);

  useEffect(() => {
    const isAdmin = profile.role === 'admin';
    const examsQuery = isAdmin
      ? query(collection(db, 'exams'), where('status', 'in', ['draft', 'published', 'closed']))
      : query(collection(db, 'exams'), where('teacherId', '==', profile.uid));

    const unsubExams = onSnapshot(
      examsQuery,
      (snap) => {
        setExams(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Exam, 'id'>) })));
        setLoading(false);
      },
      (err) => {
        console.error('Failed to sync teacher exams:', err);
        setLoading(false);
      }
    );

    const attemptsQuery = isAdmin
      ? query(collection(db, 'attempts'), where('status', '==', 'submitted'))
      : query(collection(db, 'attempts'), where('teacherId', '==', profile.uid));
    const unsubAttempts = onSnapshot(
      attemptsQuery,
      (snap) => {
        setAttempts(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExamAttempt, 'id'>) }))
        );
      },
      (err) => {
        console.error('Failed to sync attempts:', err);
      }
    );

    const rostersQuery = query(collection(db, 'rosters'), where('isActive', '==', true));
    const unsubRosters = onSnapshot(
      rostersQuery,
      (snap) => {
        setRosters(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<RosterStudent, 'id'>) }))
        );
      },
      (err) => {
        console.error('Failed to sync rosters:', err);
      }
    );

    const broadsheetQuery = isAdmin
      ? query(collection(db, 'broadsheets'), where('grade', 'in', ['A', 'B', 'C', 'D', 'E', 'F']))
      : query(collection(db, 'broadsheets'), where('teacherId', '==', profile.uid));
    const unsubBroadsheets = onSnapshot(
      broadsheetQuery,
      (snap) => {
        setBroadsheets(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BroadsheetEntry, 'id'>) }))
        );
      },
      (err) => {
        console.error('Failed to sync broadsheets:', err);
      }
    );

    const sessionsQuery = isAdmin
      ? query(
          collection(db, 'examSessions'),
          where('status', 'in', ['in_progress', 'submitted', 'closed_by_teacher'])
        )
      : query(collection(db, 'examSessions'), where('teacherId', '==', profile.uid));
    const unsubSessions = onSnapshot(
      sessionsQuery,
      (snap) => {
        setExamSessions(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExamSession, 'id'>) }))
        );
      },
      (err) => {
        console.error('Failed to sync exam sessions:', err);
      }
    );

    return () => {
      unsubExams();
      unsubAttempts();
      unsubRosters();
      unsubBroadsheets();
      unsubSessions();
    };
  }, [profile.uid, profile.role]);

  useEffect(() => {
    if (activeTab === 'converter') {
      void fetch('/api/health', { method: 'GET', cache: 'no-store' }).catch(() => undefined);
    }
  }, [activeTab]);

  const activeLiveSessionsCount = useMemo(
    () => examSessions.filter((s) => s.status === 'in_progress').length,
    [examSessions]
  );

  const currentClassSubjects = useMemo(() => {
    const found = classList.find((c) => c.code === bsClassId);
    return found?.subjects || ['Mathematics', 'English Language', 'Physics', 'Chemistry', 'Biology'];
  }, [classList, bsClassId]);

  const converterSubjects = useMemo(() => {
    const found = classList.find((c) => c.code === examClassId);
    return found?.subjects || ['Mathematics', 'English Language', 'Physics', 'Chemistry', 'Biology'];
  }, [classList, examClassId]);

  const DOCX_MIME_TYPE =
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  const inferImageMimeType = (file: File): string => {
    const raw = (file.type || '').trim().toLowerCase();
    if (raw === 'image/jpg') return 'image/jpeg';
    if (raw.startsWith('image/')) return raw;
    const ext = file.name.toLowerCase();
    if (ext.endsWith('.png')) return 'image/png';
    if (ext.endsWith('.webp')) return 'image/webp';
    if (ext.endsWith('.heic')) return 'image/heic';
    if (ext.endsWith('.heif')) return 'image/heif';
    return 'image/jpeg';
  };

  const formatDefaultTitleFromFilename = (fileName: string): string => {
    const base = fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (base.length < 3) return '';
    return base.slice(0, 120);
  };

  const readFileAsBase64 = (file: File, label: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error(`Could not read ${label} "${file.name}".`));
      reader.onload = () => {
        const resultStr = String(reader.result || '');
        const b64 = resultStr.includes(',') ? resultStr.split(',')[1] : resultStr;
        if (!b64) {
          reject(new Error(`The selected file "${file.name}" appears to be empty.`));
          return;
        }
        resolve(b64);
      };
      reader.readAsDataURL(file);
    });

  const compressImageToBase64 = (
    file: File
  ): Promise<{ base64: string; mimeType: string; previewUrl: string }> =>
    new Promise((resolve, reject) => {
      const fallbackMime = inferImageMimeType(file);
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read the selected image file.'));
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        const img = new Image();
        img.onload = () => {
          const attempts = [
            { maxEdge: 2048, quality: 0.86 },
            { maxEdge: 1600, quality: 0.78 },
            { maxEdge: 1280, quality: 0.72 },
          ];
          const natW = img.naturalWidth || img.width || 1;
          const natH = img.naturalHeight || img.height || 1;
          let bestJpegUrl = '';
          let bestB64 = '';

          for (const attempt of attempts) {
            let width = natW;
            let height = natH;
            if (width > attempt.maxEdge || height > attempt.maxEdge) {
              if (width >= height) {
                height = Math.round((height * attempt.maxEdge) / width);
                width = attempt.maxEdge;
              } else {
                width = Math.round((width * attempt.maxEdge) / height);
                height = attempt.maxEdge;
              }
            }
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, width);
            canvas.height = Math.max(1, height);
            const ctx = canvas.getContext('2d');
            if (!ctx) break;
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            bestJpegUrl = canvas.toDataURL('image/jpeg', attempt.quality);
            bestB64 = bestJpegUrl.split(',')[1] || '';
            if (bestB64.length <= 3_200_000) break;
          }

          if (!bestB64) {
            const rawB64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
            if (rawB64.length > 8_000_000) {
              reject(new Error('Selected image is too large to upload cleanly. Please crop or resize it under 6 MB.'));
              return;
            }
            resolve({ base64: rawB64, mimeType: fallbackMime, previewUrl: dataUrl });
            return;
          }

          resolve({
            base64: bestB64,
            mimeType: 'image/jpeg',
            previewUrl: bestJpegUrl,
          });
        };
        img.onerror = () => {
          const rawB64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          if (!rawB64) {
            reject(new Error('Could not decode the selected image file.'));
            return;
          }
          if (rawB64.length > 8_000_000) {
            reject(
              new Error(
                'This image format could not be compressed in-browser and exceeds 6 MB. Please convert it to JPEG/PNG or resize it.'
              )
            );
            return;
          }
          resolve({
            base64: rawB64,
            mimeType: fallbackMime,
            previewUrl: dataUrl,
          });
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    });

  const runQuestionConversion = async (source: {
    text: string;
    fileBase64?: string;
    mimeType?: string;
    fileName?: string;
  }) => {
    if (!source.text.trim() && !source.fileBase64) {
      setConvertError('Paste exam questions or upload a question file first.');
      return;
    }

    setConverting(true);
    setConvertError(null);
    setConvertNotice(
      source.fileName
        ? `Converting "${source.fileName}" into CBT questions...`
        : 'Converting question text into CBT format...'
    );

    try {
      const response = await apiFetchWithAuth(
        '/api/convert-questions',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            text: source.text,
            fileBase64: source.fileBase64,
            mimeType: source.mimeType,
            fileName: source.fileName,
            subject: examSubject,
            classId: examClassId,
            questionMode,
          }),
        },
        getApiToken,
        130_000
      );

      const data = await readApiJson<{
        questions?: DraftQuestion[];
        passageTitle?: string;
        comprehensionPassage?: string;
        method?: string;
      }>(response);

      if (!response.ok || !data.questions) {
        if (source.text.trim() && !source.fileBase64) {
          const clientParsed = parseQuestionsClientSide(
            source.text,
            source.fileName,
            questionMode
          );
          if (clientParsed && clientParsed.questions.length > 0) {
            let passageNotice = '';
            if (clientParsed.comprehensionPassage && !comprehensionPassage.trim()) {
              setComprehensionPassage(clientParsed.comprehensionPassage);
              if (clientParsed.passageTitle && !passageTitle.trim()) {
                setPassageTitle(clientParsed.passageTitle);
              }
              passageNotice = ' A comprehension passage was also loaded into the Passage box.';
            }
            setDraftQuestions(clientParsed.questions);
            setConvertError(null);
            setConvertNotice(
              `Converted ${clientParsed.questions.length} question(s) into CBT format.${passageNotice} Review below and click Publish or Save as Draft.`
            );
            return;
          }
        }
        setConvertNotice(null);
        setConvertError(data.error || 'Could not convert questions from the provided content.');
        return;
      }

      const detectedPassage = (data.comprehensionPassage || '').trim();
      let passageMsg = '';
      if (detectedPassage && !comprehensionPassage.trim()) {
        setComprehensionPassage(detectedPassage);
        if (data.passageTitle && !passageTitle.trim()) {
          setPassageTitle(data.passageTitle);
        }
        passageMsg = ' A comprehension passage was also detected and loaded into the Passage box.';
      }

      setDraftQuestions(data.questions);
      setConvertNotice(
        `Converted ${data.questions.length} question(s) into CBT format.${passageMsg} Review below and click Publish or Save as Draft.`
      );
    } catch (err) {
      if (source.text.trim() && !source.fileBase64) {
        const clientParsed = parseQuestionsClientSide(
          source.text,
          source.fileName,
          questionMode
        );
        if (clientParsed && clientParsed.questions.length > 0) {
          let passageNotice = '';
          if (clientParsed.comprehensionPassage && !comprehensionPassage.trim()) {
            setComprehensionPassage(clientParsed.comprehensionPassage);
            if (clientParsed.passageTitle && !passageTitle.trim()) {
              setPassageTitle(clientParsed.passageTitle);
            }
            passageNotice = ' A comprehension passage was also loaded into the Passage box.';
          }
          setDraftQuestions(clientParsed.questions);
          setConvertError(null);
          setConvertNotice(
            `Converted ${clientParsed.questions.length} question(s) into CBT format.${passageNotice} Review below and click Publish or Save as Draft.`
          );
          return;
        }
      }
      setConvertNotice(null);
      setConvertError(err instanceof Error ? err.message : 'Network error during conversion.');
    } finally {
      setConverting(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setConvertError(null);
    setConvertNotice(null);

    const ext = file.name.toLowerCase();
    const mimeLower = (file.type || '').trim().toLowerCase();

    if (ext.endsWith('.doc')) {
      setConvertError(
        'Legacy .doc files cannot be parsed directly. Please save the file as .docx, .pdf, or .txt and upload again.'
      );
      return;
    }

    if (
      ext.endsWith('.txt') ||
      ext.endsWith('.md') ||
      ext.endsWith('.csv') ||
      ext.endsWith('.json') ||
      mimeLower === 'text/plain' ||
      mimeLower === 'text/csv' ||
      mimeLower === 'application/json' ||
      mimeLower === 'text/markdown'
    ) {
      if (file.size > 5 * 1024 * 1024) {
        setConvertError('Text/CSV/JSON question file must be under 5 MB.');
        return;
      }
      try {
        const textContent = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error(`Could not read "${file.name}".`));
          reader.onload = () => resolve(String(reader.result || ''));
          reader.readAsText(file);
        });
        if (!textContent.trim()) {
          setConvertError(`The file "${file.name}" is empty.`);
          return;
        }
        if (!examTitle.trim()) {
          const suggested = formatDefaultTitleFromFilename(file.name);
          if (suggested) setExamTitle(suggested);
        }
        setRawQuestionText(textContent);
        setUploadedFile({ name: file.name, mimeType: mimeLower || 'text/plain' });
        await runQuestionConversion({
          text: textContent,
          fileName: file.name,
          mimeType: mimeLower || 'text/plain',
        });
      } catch (err) {
        setConvertError(err instanceof Error ? err.message : 'Could not read the uploaded file.');
      }
      return;
    }

    if (
      mimeLower.startsWith('image/') ||
      ext.endsWith('.png') ||
      ext.endsWith('.jpg') ||
      ext.endsWith('.jpeg') ||
      ext.endsWith('.webp') ||
      ext.endsWith('.heic') ||
      ext.endsWith('.heif')
    ) {
      if (file.size > 20 * 1024 * 1024) {
        setConvertError('Uploaded image must be under 20 MB.');
        return;
      }
      try {
        setConvertNotice(`Preparing image "${file.name}"...`);
        const { base64, mimeType, previewUrl } = await compressImageToBase64(file);
        if (!examTitle.trim()) {
          const suggested = formatDefaultTitleFromFilename(file.name);
          if (suggested) setExamTitle(suggested);
        }
        setRawQuestionText('');
        setUploadedFile({
          name: file.name,
          mimeType,
          base64,
          previewUrl,
        });
        await runQuestionConversion({
          text: '',
          fileBase64: base64,
          mimeType,
          fileName: file.name,
        });
      } catch (err) {
        setConvertNotice(null);
        setConvertError(err instanceof Error ? err.message : 'Could not process image file.');
      }
      return;
    }

    if (mimeLower === 'application/pdf' || mimeLower === 'application/x-pdf' || ext.endsWith('.pdf')) {
      if (file.size > 12 * 1024 * 1024) {
        setConvertError('Uploaded PDF must be under 12 MB.');
        return;
      }
      try {
        setConvertNotice(`Reading PDF "${file.name}"...`);
        const base64 = await readFileAsBase64(file, 'PDF');
        if (!examTitle.trim()) {
          const suggested = formatDefaultTitleFromFilename(file.name);
          if (suggested) setExamTitle(suggested);
        }
        setRawQuestionText('');
        setUploadedFile({ name: file.name, mimeType: 'application/pdf', base64 });
        await runQuestionConversion({
          text: '',
          fileBase64: base64,
          mimeType: 'application/pdf',
          fileName: file.name,
        });
      } catch (err) {
        setConvertNotice(null);
        setConvertError(err instanceof Error ? err.message : 'Could not read PDF file.');
      }
      return;
    }

    if (mimeLower === DOCX_MIME_TYPE || ext.endsWith('.docx')) {
      if (file.size > 12 * 1024 * 1024) {
        setConvertError('Uploaded Word (.docx) document must be under 12 MB.');
        return;
      }
      try {
        setConvertNotice(`Reading Word document "${file.name}"...`);
        const arrayBuffer = await file.arrayBuffer();
        const extracted = await mammoth.extractRawText({ arrayBuffer });
        const docxText = (extracted.value || '').trim();
        if (!docxText) {
          // If the .docx contains scanned images rather than selectable text, send binary to server vision
          const base64 = await readFileAsBase64(file, 'Word document');
          if (!examTitle.trim()) {
            const suggested = formatDefaultTitleFromFilename(file.name);
            if (suggested) setExamTitle(suggested);
          }
          setRawQuestionText('');
          setUploadedFile({ name: file.name, mimeType: DOCX_MIME_TYPE, base64 });
          await runQuestionConversion({
            text: '',
            fileBase64: base64,
            mimeType: DOCX_MIME_TYPE,
            fileName: file.name,
          });
          return;
        }
        if (!examTitle.trim()) {
          const suggested = formatDefaultTitleFromFilename(file.name);
          if (suggested) setExamTitle(suggested);
        }
        setRawQuestionText(docxText);
        setUploadedFile({ name: file.name, mimeType: 'text/plain' });
        await runQuestionConversion({
          text: docxText,
          fileName: file.name,
          mimeType: 'text/plain',
        });
      } catch (err) {
        setConvertNotice(null);
        setConvertError(err instanceof Error ? err.message : 'Could not read Word (.docx) file.');
      }
      return;
    }

    setConvertError('Please upload a TXT, CSV, JSON, MD, DOCX, PDF, or photo/image file.');
  };

  const handlePassageFileUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'builder' | 'modal'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (target === 'builder') {
      setConvertError(null);
      setConvertNotice(null);
    } else {
      setModalMetaError(null);
    }

    const ext = file.name.toLowerCase();
    const mimeLower = (file.type || '').trim().toLowerCase();

    if (ext.endsWith('.doc')) {
      const msg = 'Legacy .doc files cannot be parsed directly. Please save as .docx, .pdf, or .txt.';
      if (target === 'builder') setConvertError(msg);
      else setModalMetaError(msg);
      return;
    }

    if (ext.endsWith('.txt') || ext.endsWith('.md') || mimeLower === 'text/plain' || mimeLower === 'text/markdown') {
      const reader = new FileReader();
      reader.onerror = () => {
        const msg = `Could not read "${file.name}".`;
        if (target === 'builder') setConvertError(msg);
        else setModalMetaError(msg);
      };
      reader.onload = () => {
        const text = String(reader.result || '').trim().slice(0, 30000);
        if (target === 'builder') {
          setComprehensionPassage(text);
          setPassageFileName(file.name);
          setConvertNotice(`Loaded comprehension passage from ${file.name} (${text.length} characters).`);
        } else {
          setModalPassageText(text);
        }
      };
      reader.readAsText(file);
      return;
    }

    const isPdf = mimeLower === 'application/pdf' || mimeLower === 'application/x-pdf' || ext.endsWith('.pdf');
    const isDocx = mimeLower === DOCX_MIME_TYPE || ext.endsWith('.docx');
    const isImage =
      mimeLower.startsWith('image/') ||
      ext.endsWith('.png') ||
      ext.endsWith('.jpg') ||
      ext.endsWith('.jpeg') ||
      ext.endsWith('.webp') ||
      ext.endsWith('.heic') ||
      ext.endsWith('.heif');

    if (isDocx) {
      if (file.size > 12 * 1024 * 1024) {
        const msg = 'Uploaded passage file must be under 12 MB.';
        if (target === 'builder') setConvertError(msg);
        else setModalMetaError(msg);
        return;
      }
      if (target === 'builder') setExtractingPassage(true);
      else setModalExtractingPassage(true);
      try {
        const arrayBuffer = await file.arrayBuffer();
        const extracted = await mammoth.extractRawText({ arrayBuffer });
        const docxPassage = (extracted.value || '').trim().slice(0, 30000);
        if (docxPassage) {
          if (target === 'builder') {
            setComprehensionPassage(docxPassage);
            setPassageFileName(file.name);
            setConvertNotice(
              `Extracted readable comprehension passage from ${file.name} (${docxPassage.length} characters). Students will see this passage while answering.`
            );
          } else {
            setModalPassageText(docxPassage);
          }
          return;
        }
      } catch {
        // Fall through to server-side passage extraction if needed
      } finally {
        if (target === 'builder') setExtractingPassage(false);
        else setModalExtractingPassage(false);
      }
    }

    if (isPdf || isDocx || isImage) {
      if (file.size > 12 * 1024 * 1024) {
        const msg = 'Uploaded passage file must be under 12 MB.';
        if (target === 'builder') setConvertError(msg);
        else setModalMetaError(msg);
        return;
      }

      if (target === 'builder') setExtractingPassage(true);
      else setModalExtractingPassage(true);

      try {
        let base64 = '';
        let canonicalMime = isPdf ? 'application/pdf' : isDocx ? DOCX_MIME_TYPE : inferImageMimeType(file);
        if (isImage) {
          const compressed = await compressImageToBase64(file);
          base64 = compressed.base64;
          canonicalMime = compressed.mimeType;
        } else {
          base64 = await readFileAsBase64(file, 'passage file');
        }

        const res = await apiFetchWithAuth(
          '/api/extract-passage',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              fileBase64: base64,
              mimeType: canonicalMime,
              fileName: file.name,
              subject: target === 'builder' ? examSubject : editingExamMeta?.subject || 'English Language',
            }),
          },
          getApiToken,
          125_000
        );

        const data = await readApiJson<{
          passageTitle?: string;
          comprehensionPassage?: string;
        }>(res);

        if (!res.ok || !data.comprehensionPassage) {
          throw new Error(data.error || 'Could not extract readable text from that passage file.');
        }

        if (target === 'builder') {
          setComprehensionPassage(data.comprehensionPassage);
          if (data.passageTitle && !passageTitle.trim()) {
            setPassageTitle(data.passageTitle);
          }
          setPassageFileName(file.name);
          setConvertNotice(
            `Extracted readable comprehension passage from ${file.name} (${data.comprehensionPassage.length} characters). Students will see this passage while answering.`
          );
        } else {
          setModalPassageText(data.comprehensionPassage);
          if (data.passageTitle && !modalPassageTitle.trim()) {
            setModalPassageTitle(data.passageTitle);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Passage extraction failed.';
        if (target === 'builder') setConvertError(msg);
        else setModalMetaError(msg);
      } finally {
        if (target === 'builder') setExtractingPassage(false);
        else setModalExtractingPassage(false);
      }
      return;
    }

    const unsupported = 'Please upload a TXT, MD, DOCX, PDF, PNG, JPEG, or WebP file for the comprehension passage.';
    if (target === 'builder') setConvertError(unsupported);
    else setModalMetaError(unsupported);
  };

  const handleConvertQuestions = async () => {
    await runQuestionConversion({
      text: rawQuestionText,
      fileBase64: uploadedFile?.base64,
      mimeType: uploadedFile?.mimeType,
      fileName: uploadedFile?.name,
    });
  };

  const handleSaveOrPublishExam = async (status: 'draft' | 'published') => {
    const cleanTitle = examTitle.trim();
    if (cleanTitle.length < 3) {
      setConvertError('Enter an Assessment / Examination Title (at least 3 characters) before saving.');
      return;
    }
    if (draftQuestions.length === 0) {
      setConvertError('Convert or add at least 1 question before saving the CBT paper.');
      return;
    }
    if (draftQuestions.length > 200) {
      setConvertError('An assessment can contain at most 200 questions.');
      return;
    }
    for (let i = 0; i < draftQuestions.length; i++) {
      const q = draftQuestions[i];
      if (q.prompt.trim().length < 3) {
        setConvertError(`Question ${i + 1} prompt must be at least 3 characters long.`);
        return;
      }
      if (q.questionType === 'written') {
        const hasScheme = Boolean((q.markingScheme || '').trim());
        const hasKeywords = (q.acceptedAnswers || []).some((a) => a.trim().length > 0);
        if (!hasScheme && !hasKeywords) {
          setConvertError(
            `Written Question ${i + 1} needs a Marking Scheme or expected key points so student answers can be graded fairly.`
          );
          return;
        }
      } else if (q.questionType === 'fill_in_gap') {
        const cleanAccepted = (q.acceptedAnswers || []).map((a) => a.trim()).filter(Boolean);
        if (cleanAccepted.length === 0) {
          setConvertError(`Fill-in-the-Gap Question ${i + 1} must have at least one accepted answer.`);
          return;
        }
      } else {
        if (q.options.length !== 4 || q.options.some((o) => !o.trim())) {
          setConvertError(`Objective Question ${i + 1} must have all 4 options filled in.`);
          return;
        }
      }
    }

    setSavingExam(true);
    setConvertError(null);

    try {
      await ensureClassDocumentExists(examClassId, profile.uid);

      const examId = sanitizeId(`exam_${examClassId}_${examSubject}_${Date.now()}`);
      const examRef = doc(db, 'exams', examId);

      const cleanPassage = comprehensionPassage.trim().slice(0, 30000);
      const cleanPassageTitle = passageTitle.trim().slice(0, 160);
      const cleanTerm = examTerm.trim().slice(0, 60);
      const safeTerm = cleanTerm.length >= 2 ? cleanTerm : 'First Term 2026';
      const cleanSubject = examSubject.trim().slice(0, 80);
      const safeSubject = cleanSubject.length >= 2 ? cleanSubject : 'General Studies';
      const safeTeacherName = profile.displayName.trim().slice(0, 100) || 'Faculty';
      const safeMaxMarks = Math.max(
        10,
        Math.min(100, Math.round(Number(examTotalMarks) || getDefaultMarksForAssessment(assessmentType)))
      );

      const batch = writeBatch(db);
      batch.set(examRef, {
        title: cleanTitle.slice(0, 160),
        subject: safeSubject,
        classId: examClassId,
        term: safeTerm,
        assessmentType,
        dueDate: examDueDate.trim().slice(0, 40),
        instructions: instructions.trim().slice(0, 1000),
        passageTitle: cleanPassageTitle,
        comprehensionPassage: cleanPassage,
        autoGrade: autoGradeEnabled,
        durationMinutes: Math.max(5, Math.min(240, Number(durationMinutes) || 40)),
        totalMarks: safeMaxMarks,
        questionCount: draftQuestions.length,
        status,
        teacherId: profile.uid,
        teacherName: safeTeacherName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      draftQuestions.forEach((q, idx) => {
        const qId = sanitizeId(`q_${idx + 1}`);
        const qRef = doc(db, 'exams', examId, 'questions', qId);
        const isObj = q.questionType === 'obj';
        const safeCorrectIdx =
          typeof q.correctIndex === 'number' &&
          Number.isInteger(q.correctIndex) &&
          q.correctIndex >= 0 &&
          q.correctIndex <= 3
            ? q.correctIndex
            : 0;
        const cleanAccepted = (q.acceptedAnswers || [])
          .map((a) => a.trim().slice(0, 300))
          .filter(Boolean)
          .slice(0, 10);

        batch.set(qRef, {
          examId,
          teacherId: profile.uid,
          examStatus: status,
          orderIndex: idx,
          questionType: q.questionType,
          prompt: q.prompt.trim().slice(0, 2000),
          options: isObj ? q.options.slice(0, 4).map((o) => o.trim().slice(0, 500)) : [],
          correctIndex: isObj ? safeCorrectIdx : -1,
          acceptedAnswers: isObj ? [] : cleanAccepted,
          markingScheme: (q.markingScheme || '').trim().slice(0, 2000),
          explanation: (q.explanation || '').trim().slice(0, 1000),
          createdAt: serverTimestamp(),
        });
      });

      await batch.commit();

      setExamTitle('');
      setExamDueDate('');
      setPassageTitle('');
      setComprehensionPassage('');
      setPassageFileName(null);
      setAutoGradeEnabled(true);
      setRawQuestionText('');
      setUploadedFile(null);
      setDraftQuestions([]);
      setConvertNotice(null);
      setActiveTab('exams');
    } catch (err) {
      setConvertError(
        err instanceof Error ? err.message : 'Unable to save or publish exam. Please try again.'
      );
    } finally {
      setSavingExam(false);
    }
  };

  const handleOpenExamMetaModal = (exam: Exam) => {
    setEditingExamMeta(exam);
    setModalPassageTitle(exam.passageTitle || '');
    setModalPassageText(exam.comprehensionPassage || '');
    setModalAutoGrade(exam.autoGrade !== false);
    setModalMetaError(null);
  };

  const handleSaveExamMeta = async () => {
    if (!editingExamMeta) return;
    setModalSavingMeta(true);
    setModalMetaError(null);
    try {
      await updateDoc(doc(db, 'exams', editingExamMeta.id), {
        passageTitle: modalPassageTitle.trim().slice(0, 160),
        comprehensionPassage: modalPassageText.trim().slice(0, 30000),
        autoGrade: modalAutoGrade,
        updatedAt: serverTimestamp(),
      });
      setEditingExamMeta(null);
    } catch (err) {
      setModalMetaError(
        err instanceof Error ? err.message : 'Could not update exam passage or auto-grade settings.'
      );
    } finally {
      setModalSavingMeta(false);
    }
  };

  const handleToggleExamStatus = async (exam: Exam, nextStatus: 'draft' | 'published' | 'closed') => {
    setExamsActionError(null);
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
      await batch.commit();
    } catch (err) {
      setExamsActionError(
        err instanceof Error ? err.message : `Could not update status for "${exam.title}".`
      );
    }
  };

  const handleDeleteExam = async (exam: Exam) => {
    setExamsActionError(null);
    try {
      const qSnap = await getDocs(
        query(collection(db, 'exams', exam.id, 'questions'), where('examId', '==', exam.id))
      );
      const batch = writeBatch(db);
      qSnap.docs.forEach((qd) => batch.delete(qd.ref));
      await batch.commit();
      await deleteDoc(doc(db, 'exams', exam.id));
    } catch (err) {
      setExamsActionError(
        err instanceof Error ? err.message : `Could not delete "${exam.title}".`
      );
    }
  };

  // --- Broadsheet Merged Rows (Roster + Recorded Broadsheets + Linked Termly CBT Attempts) ---
  const mergedBroadsheetRows = useMemo<LinkedAcademicRecordRow[]>(() => {
    const classRosters = rosters.filter((r) => r.classId === bsClassId);
    const subjectEntries = broadsheets.filter(
      (b) => b.classId === bsClassId && b.subject === bsSubject
    );
    const subjectAttempts = attempts.filter(
      (a) =>
        a.classId === bsClassId &&
        a.subject === bsSubject &&
        (!a.assessmentType || a.assessmentType === 'termly_exam')
    );

    const byStudentKey = new Map<string, LinkedAcademicRecordRow>();
    const uidToKey = new Map<string, string>();
    const adNoToKey = new Map<string, string>();
    const nameToKey = new Map<string, string>();

    for (const r of classRosters) {
      const entryId = buildBroadsheetId(bsClassId, bsSubject, r.id);
      byStudentKey.set(r.id, {
        entryId,
        studentKey: r.id,
        studentUid: r.linkedUid || '',
        admissionNo: r.admissionNo,
        studentName: r.fullName,
        examScore: 0,
        testScore: 0,
        totalScore: 0,
        examRecordedAuto: false,
        examId: '',
        lastAttemptId: '',
        teacherId: profile.uid,
        testRemarks: '',
        testGradedByAi: false,
        existsInDb: false,
        linkedSourceLabel: 'Class Roster (New Record)',
      });
      if (r.linkedUid) uidToKey.set(r.linkedUid, r.id);
      if (r.admissionNo) adNoToKey.set(r.admissionNo.trim().toLowerCase(), r.id);
      if (r.fullName) nameToKey.set(r.fullName.trim().toLowerCase(), r.id);
    }

    for (const b of subjectEntries) {
      const normAdNo = (b.admissionNo || '').trim().toLowerCase();
      const normName = (b.studentName || '').trim().toLowerCase();
      const matchedKey = byStudentKey.has(b.studentKey)
        ? b.studentKey
        : (b.studentUid && uidToKey.get(b.studentUid)) ||
          (normAdNo ? adNoToKey.get(normAdNo) : undefined) ||
          (normName ? nameToKey.get(normName) : undefined);

      if (matchedKey && matchedKey !== b.studentKey) {
        byStudentKey.delete(matchedKey);
      }

      const mergedRow: LinkedAcademicRecordRow = {
        entryId: b.id,
        studentKey: b.studentKey,
        studentUid: b.studentUid,
        admissionNo: b.admissionNo,
        studentName: b.studentName,
        examScore: roundScore(b.examScore),
        testScore: roundScore(b.testScore),
        totalScore: roundScore(b.examScore + b.testScore),
        examRecordedAuto: b.examRecordedAuto,
        examId: b.examId,
        lastAttemptId: b.lastAttemptId,
        teacherId: b.teacherId,
        testRemarks: b.testRemarks || '',
        testGradedByAi: Boolean(b.testGradedByAi),
        existsInDb: true,
        linkedSourceLabel:
          b.lastAttemptId || b.examRecordedAuto ? 'Broadsheet + CBT Attempt' : 'Broadsheet Record',
        existingEntry: b,
      };

      byStudentKey.set(b.studentKey, mergedRow);
      if (b.studentUid) uidToKey.set(b.studentUid, b.studentKey);
      if (normAdNo) adNoToKey.set(normAdNo, b.studentKey);
      if (normName) nameToKey.set(normName, b.studentKey);
    }

    for (const att of subjectAttempts) {
      const normAdNo = (att.admissionNo || '').trim().toLowerCase();
      const normName = (att.studentName || '').trim().toLowerCase();
      const matchedKey = byStudentKey.has(att.studentUid)
        ? att.studentUid
        : uidToKey.get(att.studentUid) ||
          (normAdNo ? adNoToKey.get(normAdNo) : undefined) ||
          (normName ? nameToKey.get(normName) : undefined);

      if (matchedKey) {
        const existing = byStudentKey.get(matchedKey);
        if (existing) {
          const examScore = existing.existsInDb
            ? existing.examScore
            : roundScore(Math.max(existing.examScore, att.examScore));
          byStudentKey.set(matchedKey, {
            ...existing,
            studentUid: existing.studentUid || att.studentUid,
            examScore,
            totalScore: roundScore(examScore + existing.testScore),
            examRecordedAuto: true,
            examId: existing.examId || att.examId,
            lastAttemptId: existing.lastAttemptId || att.id,
            linkedSourceLabel: existing.existsInDb
              ? 'Broadsheet + CBT Attempt'
              : 'CBT Attempt Linked',
            linkedAttempt: att,
          });
        }
      } else {
        const entryId = buildBroadsheetId(bsClassId, bsSubject, att.studentUid);
        byStudentKey.set(att.studentUid, {
          entryId,
          studentKey: att.studentUid,
          studentUid: att.studentUid,
          admissionNo: att.admissionNo || '',
          studentName: att.studentName,
          examScore: roundScore(att.examScore),
          testScore: 0,
          totalScore: roundScore(att.examScore),
          examRecordedAuto: true,
          examId: att.examId,
          lastAttemptId: att.id,
          teacherId: att.teacherId,
          testRemarks: '',
          testGradedByAi: false,
          existsInDb: false,
          linkedSourceLabel: 'CBT Attempt Linked',
          linkedAttempt: att,
        });
        uidToKey.set(att.studentUid, att.studentUid);
        if (normAdNo) adNoToKey.set(normAdNo, att.studentUid);
        if (normName) nameToKey.set(normName, att.studentUid);
      }
    }

    // Apply live unsaved examScore, testScore & remark edits for preview
    for (const [key, row] of byStudentKey.entries()) {
      const pendingExam = examScoreEdits[key];
      const pendingTest = testScoreEdits[key];
      const pendingRemark = testRemarkEdits[key];
      if (pendingExam !== undefined || pendingTest !== undefined || pendingRemark !== undefined) {
        const nextExam =
          pendingExam !== undefined && pendingExam !== ''
            ? Math.max(0, Math.min(70, roundScore(Number(pendingExam) || 0)))
            : row.examScore;
        const nextTest =
          pendingTest !== undefined && pendingTest !== ''
            ? Math.max(0, Math.min(30, roundScore(Number(pendingTest) || 0)))
            : row.testScore;
        byStudentKey.set(key, {
          ...row,
          examScore: nextExam,
          testScore: nextTest,
          totalScore: roundScore(nextExam + nextTest),
          testRemarks: pendingRemark !== undefined ? pendingRemark : row.testRemarks,
        });
      }
    }

    return Array.from(byStudentKey.values()).sort(
      (a, b) => b.totalScore - a.totalScore || a.studentName.localeCompare(b.studentName)
    );
  }, [rosters, broadsheets, attempts, bsClassId, bsSubject, examScoreEdits, testScoreEdits, testRemarkEdits, profile.uid]);

  const handleSaveTestScores = async () => {
    const editedKeys = Array.from(
      new Set([...Object.keys(examScoreEdits), ...Object.keys(testScoreEdits)])
    );
    if (editedKeys.length === 0) return;

    setSavingBroadsheet(true);
    setBsStatusMsg(null);

    try {
      const batch = writeBatch(db);
      let count = 0;

      for (const row of mergedBroadsheetRows) {
        const hasExamEdit = examScoreEdits[row.studentKey] !== undefined;
        const hasTestEdit = testScoreEdits[row.studentKey] !== undefined;
        if (!hasExamEdit && !hasTestEdit) continue;

        const rawExam = hasExamEdit ? Number(examScoreEdits[row.studentKey]) : row.examScore;
        if (Number.isNaN(rawExam) || rawExam < 0 || rawExam > 70) {
          setBsStatusMsg('Exam scores must be valid numbers between 0 and 70.');
          setSavingBroadsheet(false);
          return;
        }

        const rawTest = hasTestEdit ? Number(testScoreEdits[row.studentKey]) : row.testScore;
        if (Number.isNaN(rawTest) || rawTest < 0 || rawTest > 30) {
          setBsStatusMsg('Test scores must be valid numbers between 0 and 30.');
          setSavingBroadsheet(false);
          return;
        }

        const examVal = roundScore(rawExam);
        const testVal = roundScore(rawTest);
        const totalVal = roundScore(examVal + testVal);
        const remarkVal = (
          testRemarkEdits[row.studentKey] !== undefined
            ? testRemarkEdits[row.studentKey]
            : row.testRemarks
        )
          .trim()
          .slice(0, 500);
        const ref = doc(db, 'broadsheets', row.entryId);

        if (row.existsInDb) {
          batch.update(ref, {
            examScore: examVal,
            testScore: testVal,
            totalScore: totalVal,
            grade: computeGrade(totalVal),
            examRecordedAuto: hasExamEdit ? Boolean(row.lastAttemptId) : row.examRecordedAuto,
            testRemarks: remarkVal,
            testGradedByAi: row.testGradedByAi,
            updatedBy: profile.uid,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(ref, {
            classId: bsClassId,
            subject: bsSubject,
            term: 'First Term 2026',
            studentKey: row.studentKey,
            studentUid: row.studentUid || '',
            studentName: row.studentName,
            admissionNo: row.admissionNo,
            teacherId: profile.uid,
            examId: row.examId || '',
            lastAttemptId: row.lastAttemptId || '',
            examScore: examVal,
            testScore: testVal,
            totalScore: totalVal,
            grade: computeGrade(totalVal),
            examRecordedAuto: Boolean(row.lastAttemptId),
            testRemarks: remarkVal,
            testGradedByAi: row.testGradedByAi,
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
        count++;
      }

      if (count > 0) {
        await batch.commit();
        setExamScoreEdits({});
        setTestScoreEdits({});
        setTestRemarkEdits({});
        setBsStatusMsg(`Saved ${count} score record(s) to the ${bsClassId} ${bsSubject} broadsheet.`);
      }
    } catch (err) {
      setBsStatusMsg(
        err instanceof Error ? err.message : 'Unable to save broadsheet changes. Please try again.'
      );
    } finally {
      setSavingBroadsheet(false);
    }
  };

  const enrollStudentToRoster = async (nameRaw: string) => {
    const name = nameRaw.trim();
    if (!name) return;

    setAddingRoster(true);
    setBsStatusMsg(null);
    try {
      await ensureClassDocumentExists(bsClassId, profile.uid);
      const normalizedKey = sanitizeId(name.toLowerCase());
      const rosterId = buildRosterId(bsClassId, `name_${normalizedKey}`);
      await setDoc(doc(db, 'rosters', rosterId), {
        admissionNo: '',
        fullName: name.slice(0, 100),
        classId: bsClassId,
        linkedUid: sanitizeId(`stu_${normalizedKey}`),
        isActive: true,
        createdBy: profile.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setBsStatusMsg(`Added ${name} to ${bsClassId} class roster.`);
    } catch (err) {
      setBsStatusMsg(
        err instanceof Error ? err.message : 'Unable to enroll student to class roster.'
      );
    } finally {
      setAddingRoster(false);
    }
  };

  const handleAddStudentToRoster = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStudentName.trim()) return;
    await enrollStudentToRoster(newStudentName);
    setNewStudentName('');
  };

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
              Teacher Workbench
            </p>
          </div>

          <nav className="space-y-1">
            <button
              type="button"
              onClick={() => setActiveTab('exams')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'exams'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <BookOpenCheck className="w-4 h-4 shrink-0" />
              <span>My CBT Exams</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSelectedMonitorExamId(null);
                setActiveTab('monitor');
              }}
              className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'monitor'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <span className="flex items-center gap-3">
                <Activity className="w-4 h-4 shrink-0" />
                <span>Exam Dashboard</span>
              </span>
              {activeLiveSessionsCount > 0 && (
                <span className="font-mono text-xs font-semibold tabular-nums text-blue-700">
                  {activeLiveSessionsCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('converter')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'converter'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <FileUp className="w-4 h-4 shrink-0" />
              <span>Upload & Convert</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('test_scores')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'test_scores'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <ClipboardCheck className="w-4 h-4 shrink-0" />
              <span>Grading &amp; Test Scores</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('broadsheets')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'broadsheets'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4 shrink-0" />
              <span>Class Broadsheets</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('attendance')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'attendance'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <CalendarCheck2 className="w-4 h-4 shrink-0" />
              <span>Daily Attendance</span>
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
            <span className="text-xs text-slate-600 truncate">
              {profile.identifier || 'Faculty'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedMonitorExamId(null);
                setActiveTab('monitor');
              }}
              className="md:hidden px-3 py-2 text-xs font-medium bg-slate-100 text-slate-800 rounded-lg whitespace-nowrap shrink-0"
            >
              Live Monitor
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('converter')}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              New CBT Exam
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('test_scores')}
              className="md:hidden px-3 py-2 text-xs font-medium bg-slate-100 text-slate-800 rounded-lg whitespace-nowrap shrink-0"
            >
              Test & AI
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('broadsheets')}
              className="md:hidden px-3 py-2 text-xs font-medium bg-slate-100 text-slate-800 rounded-lg whitespace-nowrap shrink-0"
            >
              Broadsheets
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('attendance')}
              className="md:hidden px-3 py-2 text-xs font-medium bg-slate-100 text-slate-800 rounded-lg whitespace-nowrap shrink-0"
            >
              Attendance
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 sm:p-8 max-w-6xl w-full mx-auto">
          {activeTab === 'exams' && (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">
                    Assessments &amp; CBT Examinations
                  </h1>
                  <p className="text-sm text-slate-600 mt-1">
                    Manage Termly Exams, Monthly Assessments, Weekly Assignments, GCSE Mock Tests, NAT5 Mock Tests, and other exams across international and local classes.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start sm:self-auto">
                  {(
                    [
                      { key: 'all', label: `All (${exams.length})` },
                      {
                        key: 'termly_exam',
                        label: `Termly (${exams.filter((e) => !e.assessmentType || e.assessmentType === 'termly_exam').length})`,
                      },
                      {
                        key: 'monthly_assessment',
                        label: `Monthly (${exams.filter((e) => e.assessmentType === 'monthly_assessment').length})`,
                      },
                      {
                        key: 'weekly_assignment',
                        label: `Weekly (${exams.filter((e) => e.assessmentType === 'weekly_assignment').length})`,
                      },
                      {
                        key: 'gcse_mock',
                        label: `GCSE Mock (${exams.filter((e) => e.assessmentType === 'gcse_mock').length})`,
                      },
                      {
                        key: 'nat5_mock',
                        label: `NAT5 Mock (${exams.filter((e) => e.assessmentType === 'nat5_mock').length})`,
                      },
                      {
                        key: 'other_mocks',
                        label: `Other Exams (${exams.filter((e) => isExternalOtherExamType(e.assessmentType)).length})`,
                      },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setExamTypeFilter(item.key)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        examTypeFilter === item.key
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Metrics Strip */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Created Assessments</p>
                  <p className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                    {exams.length}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Published Papers</p>
                  <p className="font-mono text-2xl font-bold text-emerald-700 mt-1 tabular-nums">
                    {exams.filter((e) => e.status === 'published').length}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Graded Submissions</p>
                  <p className="font-mono text-2xl font-bold text-blue-700 mt-1 tabular-nums">
                    {attempts.length}
                  </p>
                </div>
              </div>

              {examsActionError && (
                <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700 flex items-center justify-between gap-4">
                  <span>{examsActionError}</span>
                  <button
                    type="button"
                    onClick={() => setExamsActionError(null)}
                    className="text-xs font-medium underline shrink-0"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {loading ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
                  Loading assessments...
                </div>
              ) : exams.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
                  <FileUp className="w-8 h-8 text-slate-400 mx-auto" />
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    No Assessments Created Yet
                  </h2>
                  <p className="text-sm text-slate-500 max-w-md mx-auto">
                    Upload a picture, PDF, or text file—or create weekly assignments, monthly tests, and termly CBT exams with custom marking schemes.
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('converter')}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
                  >
                    Upload &amp; Convert Questions
                  </button>
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="py-3.5 px-5">Assessment Title</th>
                          <th className="py-3.5 px-4">Class</th>
                          <th className="py-3.5 px-4 text-right">Questions</th>
                          <th className="py-3.5 px-4 text-right">Duration</th>
                          <th className="py-3.5 px-4">State</th>
                          <th className="py-3.5 px-5 text-right">Controls</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 tabular-nums">
                        {exams
                          .filter((exam) =>
                            examTypeFilter === 'all'
                              ? true
                              : examTypeFilter === 'other_mocks'
                                ? isExternalOtherExamType(exam.assessmentType)
                                : (exam.assessmentType || 'termly_exam') === examTypeFilter
                          )
                          .map((exam) => (
                          <tr key={exam.id} className="hover:bg-slate-50/70">
                            <td className="py-4 px-5">
                              <p className="font-semibold text-slate-900">{exam.title}</p>
                              <p className="text-xs text-slate-500 mt-0.5">
                                {getAssessmentTypeLabel(exam.assessmentType)} · {getExamMaxMarks(exam)} Marks · {exam.subject} · {exam.term}
                                {exam.dueDate ? ` · Due ${exam.dueDate}` : ''} · Created {formatTimestamp(exam.createdAt)}
                              </p>
                              <div className="flex flex-wrap items-center gap-3 mt-1 text-xs">
                                {exam.comprehensionPassage?.trim() ? (
                                  <span className="inline-flex items-center gap-1 text-blue-700 font-medium">
                                    <BookOpen className="w-3.5 h-3.5" />
                                    Passage Attached ({exam.comprehensionPassage.trim().length} chars)
                                  </span>
                                ) : (
                                  <span className="text-slate-400">No passage attached</span>
                                )}
                                <span className="text-slate-300" aria-hidden="true">·</span>
                                <span className={exam.autoGrade !== false ? 'text-emerald-700 font-medium' : 'text-slate-500'}>
                                  {exam.autoGrade !== false ? 'Marking-Scheme AI Grading ON' : 'Exact Key Only'}
                                </span>
                              </div>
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
                              {exam.status === 'published' ? (
                                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Published
                                </span>
                              ) : exam.status === 'closed' ? (
                                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                                  <Lock className="w-3.5 h-3.5" />
                                  Closed
                                </span>
                              ) : (
                                <span className="text-xs font-semibold text-amber-700">
                                  Draft
                                </span>
                              )}
                            </td>
                            <td className="py-4 px-5 text-right">
                              <div className="inline-flex items-center gap-2">
                                {exam.status === 'draft' && (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleExamStatus(exam, 'published')}
                                    className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg whitespace-nowrap shrink-0"
                                  >
                                    Publish
                                  </button>
                                )}
                                {exam.status === 'published' && (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleExamStatus(exam, 'closed')}
                                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap shrink-0"
                                  >
                                    Close
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleOpenExamMetaModal(exam)}
                                  className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg whitespace-nowrap shrink-0"
                                >
                                  Passage & Grading
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedMonitorExamId(exam.id);
                                    setActiveTab('monitor');
                                  }}
                                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                                >
                                  Monitor
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setBsClassId(exam.classId);
                                    setBsSubject(exam.subject);
                                    const firstAtt = attempts.find((a) => a.examId === exam.id);
                                    setGradingPreset((prev) => ({
                                      mode: 'cbt_review',
                                      examId: exam.id,
                                      attemptId: firstAtt?.id || null,
                                      nonce: prev.nonce + 1,
                                    }));
                                    setActiveTab('test_scores');
                                  }}
                                  className="px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg whitespace-nowrap shrink-0"
                                >
                                  Grade CBT
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setBsClassId(exam.classId);
                                    setBsSubject(exam.subject);
                                    setGradingPreset((prev) => ({
                                      mode: 'test_script',
                                      examId: null,
                                      attemptId: null,
                                      nonce: prev.nonce + 1,
                                    }));
                                    setActiveTab('test_scores');
                                  }}
                                  className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg whitespace-nowrap shrink-0"
                                >
                                  Test Scores
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setBsClassId(exam.classId);
                                    setBsSubject(exam.subject);
                                    setActiveTab('broadsheets');
                                  }}
                                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                                >
                                  Broadsheet
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteExam(exam)}
                                  title="Delete exam"
                                  className="p-1.5 text-slate-400 hover:text-red-600 rounded-lg"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'monitor' && (
            <ExamDashboard
              profile={profile}
              exams={exams}
              attempts={attempts}
              rosters={rosters}
              examSessions={examSessions}
              initialExamId={selectedMonitorExamId}
              onNavigateToConverter={() => setActiveTab('converter')}
              onNavigateToBroadsheet={(classId, subject) => {
                setBsClassId(classId);
                setBsSubject(subject);
                setActiveTab('broadsheets');
              }}
              onGradeAttempt={(attempt) => {
                setBsClassId(attempt.classId);
                setBsSubject(attempt.subject);
                setGradingPreset((prev) => ({
                  mode: 'cbt_review',
                  examId: attempt.examId,
                  attemptId: attempt.id,
                  nonce: prev.nonce + 1,
                }));
                setActiveTab('test_scores');
              }}
            />
          )}

          {activeTab === 'test_scores' && (
            <TestScoreGradingPanel
              profile={profile}
              classList={classList}
              selectedClassId={bsClassId}
              selectedSubject={bsSubject}
              onChangeClassId={setBsClassId}
              onChangeSubject={setBsSubject}
              getApiToken={getApiToken}
              exams={exams}
              attempts={attempts}
              rosters={rosters}
              allBroadsheets={broadsheets}
              mergedRows={mergedBroadsheetRows}
              examScoreEdits={examScoreEdits}
              testScoreEdits={testScoreEdits}
              testRemarkEdits={testRemarkEdits}
              onEditExamScore={(studentKey, val) =>
                setExamScoreEdits((prev) => ({ ...prev, [studentKey]: val }))
              }
              onEditTestScore={(studentKey, val) =>
                setTestScoreEdits((prev) => ({ ...prev, [studentKey]: val }))
              }
              onEditTestRemark={(studentKey, val) =>
                setTestRemarkEdits((prev) => ({ ...prev, [studentKey]: val }))
              }
              onClearEdits={(keys) => {
                if (!keys) {
                  setExamScoreEdits({});
                  setTestScoreEdits({});
                  setTestRemarkEdits({});
                } else {
                  setExamScoreEdits((prev) => {
                    const next = { ...prev };
                    keys.forEach((k) => delete next[k]);
                    return next;
                  });
                  setTestScoreEdits((prev) => {
                    const next = { ...prev };
                    keys.forEach((k) => delete next[k]);
                    return next;
                  });
                  setTestRemarkEdits((prev) => {
                    const next = { ...prev };
                    keys.forEach((k) => delete next[k]);
                    return next;
                  });
                }
              }}
              onAddStudentToRoster={enrollStudentToRoster}
              addingRoster={addingRoster}
              initialMode={gradingPreset.mode}
              initialExamId={gradingPreset.examId}
              initialAttemptId={gradingPreset.attemptId}
              presetNonce={gradingPreset.nonce}
            />
          )}

          {activeTab === 'converter' && (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">
                  Create Assessment &amp; Picture-to-Question Converter
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Build Weekly Assignments, Monthly Assessments, or Termly Exams for Nigeria (JSS1–SS3), UK (Year 1–12), and US/Canada (Grade 1–12). Snap/upload pictures, PDFs, or text to convert automatically.
                </p>
              </div>

              {convertError && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{convertError}</span>
                  </div>
                  {(uploadedFile || rawQuestionText.trim()) && !converting && (
                    <button
                      type="button"
                      onClick={handleConvertQuestions}
                      className="px-3 py-1.5 text-xs font-semibold text-red-800 bg-white border border-red-200 hover:bg-red-100 rounded-md whitespace-nowrap shrink-0"
                    >
                      Retry Conversion
                    </button>
                  )}
                </div>
              )}

              {convertNotice && (
                <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800 flex items-center gap-2.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{convertNotice}</span>
                </div>
              )}

              {/* Exam Details Form */}
              <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <h2 className="font-display text-base font-semibold text-slate-900">
                      01. Assessment Settings ({getAssessmentTypeLabel(assessmentType)} · {examTotalMarks} Marks)
                    </h2>
                    <span className="text-xs text-slate-500">
                      Choose school assessment, GCSE Mock, NAT5 Mock, or external exam format
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 p-1.5 bg-slate-100 rounded-lg">
                    {ASSESSMENT_TYPE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setAssessmentType(opt.id);
                          setExamTotalMarks(getDefaultMarksForAssessment(opt.id));
                          setDurationMinutes(getDefaultDurationForAssessment(opt.id));
                        }}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                          assessmentType === opt.id
                            ? 'bg-white text-blue-700 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {opt.label} ({opt.defaultMarks})
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Assessment Title
                    </label>
                    <input
                      type="text"
                      value={examTitle}
                      onChange={(e) => setExamTitle(e.target.value)}
                      placeholder={
                        assessmentType === 'weekly_assignment'
                          ? 'e.g., Week 4 Fractions & Algebra Homework'
                          : assessmentType === 'monthly_assessment'
                            ? 'e.g., October Monthly Science Checkpoint'
                            : assessmentType === 'gcse_mock'
                              ? 'e.g., GCSE Higher Tier Mathematics Mock Paper 1'
                              : assessmentType === 'nat5_mock'
                                ? 'e.g., SQA NAT5 Mathematics / Computing Mock Test'
                                : assessmentType === 'igcse_mock'
                                  ? 'e.g., Cambridge IGCSE Biology Paper 2 Mock'
                                  : assessmentType === 'alevel_higher_mock'
                                    ? 'e.g., A-Level / Scottish Higher Chemistry Mock'
                                    : assessmentType === 'waec_neco_mock'
                                      ? 'e.g., WAEC / NECO Physics Objective & Essay Mock'
                                      : assessmentType === 'sat_ap_mock'
                                        ? 'e.g., Digital SAT Math Practice / AP Calculus Mock'
                                        : assessmentType === 'other_exam'
                                          ? 'e.g., Common Entrance / Scholarship Mock Exam'
                                          : 'e.g., First Term Mathematics CBT'
                      }
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Class / Year / Grade
                    </label>
                    <select
                      value={examClassId}
                      onChange={(e) => {
                        const code = e.target.value;
                        setExamClassId(code);
                        const cls = classList.find((c) => c.code === code);
                        if (cls?.subjects[0]) setExamSubject(cls.subjects[0]);
                        if (cls?.term) setExamTerm(cls.term);
                      }}
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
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
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Subject
                    </label>
                    <select
                      value={examSubject}
                      onChange={(e) => setExamSubject(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                    >
                      {converterSubjects.map((subj) => (
                        <option key={subj} value={subj}>
                          {subj}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Term / Semester / Week
                    </label>
                    <input
                      type="text"
                      value={examTerm}
                      onChange={(e) => setExamTerm(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Max Marks (10–100)
                    </label>
                    <input
                      type="number"
                      min={10}
                      max={100}
                      value={examTotalMarks}
                      onChange={(e) => setExamTotalMarks(Number(e.target.value) || 20)}
                      className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Duration (Minutes)
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={240}
                      value={durationMinutes}
                      onChange={(e) => setDurationMinutes(Number(e.target.value))}
                      className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Due Date (Optional)
                    </label>
                    <input
                      type="date"
                      value={examDueDate}
                      onChange={(e) => setExamDueDate(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                  <div className="sm:col-span-2 lg:col-span-4">
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Candidate Instructions
                    </label>
                    <input
                      type="text"
                      value={instructions}
                      onChange={(e) => setInstructions(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>

                {/* Auto-Grading Setting */}
                <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      Sincerity &amp; Relevance AI Auto-Grading
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Automatically detects genuine student sincerity and marks answers correct whenever a sincere response relates to or answers the question asked—irrespective of exact phrasing or minor spelling slips.
                      {assessmentType === 'termly_exam'
                        ? ' Termly Exam scores record (/70) directly into class broadsheets.'
                        : ` ${getAssessmentTypeLabel(assessmentType)} scores are recorded cleanly without altering the 70-mark Termly Exam broadsheet column.`}
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-3 cursor-pointer shrink-0 select-none">
                    <input
                      type="checkbox"
                      checked={autoGradeEnabled}
                      onChange={(e) => setAutoGradeEnabled(e.target.checked)}
                      className="w-4 h-4 rounded text-blue-700 border-slate-300 focus:ring-blue-600"
                    />
                    <span className="text-xs font-semibold text-slate-800">
                      {autoGradeEnabled ? 'Auto-Grading Enabled' : 'Exact Key Only'}
                    </span>
                  </label>
                </div>
              </section>

              {/* Comprehension Passage Upload & Editor */}
              <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="font-display text-base font-semibold text-slate-900">
                      02. Comprehension / Reading Passage (Optional)
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Upload a passage document (TXT, MD, DOCX, PDF, PNG, JPEG) or paste text below so students can read the passage directly beside their exam questions.
                    </p>
                  </div>
                  {comprehensionPassage.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        setPassageTitle('');
                        setComprehensionPassage('');
                        setPassageFileName(null);
                      }}
                      className="px-3 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 rounded-lg whitespace-nowrap shrink-0"
                    >
                      Clear Passage
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                  <div className="lg:col-span-4 border-2 border-dashed border-slate-300 rounded-xl p-5 flex flex-col items-center justify-center text-center bg-slate-50/70">
                    <BookOpen className="w-7 h-7 text-blue-700 mb-2" />
                    <p className="text-sm font-semibold text-slate-900">
                      Upload Comprehension Passage
                    </p>
                    <p className="text-xs text-slate-500 mt-1 mb-4">
                      TXT, MD, DOCX, PDF, PNG, JPEG, or WebP
                    </p>
                    <label className="cursor-pointer px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap">
                      {extractingPassage ? 'Reading Passage...' : 'Choose Passage File'}
                      <input
                        type="file"
                        disabled={extractingPassage}
                        accept=".txt,.md,.docx,.pdf,.png,.jpg,.jpeg,.webp,image/*"
                        onChange={(e) => void handlePassageFileUpload(e, 'builder')}
                        className="hidden"
                      />
                    </label>
                    {passageFileName && (
                      <p className="mt-3 text-xs font-medium text-emerald-700 truncate max-w-full">
                        Loaded: {passageFileName}
                      </p>
                    )}
                  </div>

                  <div className="lg:col-span-8 space-y-3">
                    <input
                      type="text"
                      value={passageTitle}
                      onChange={(e) => setPassageTitle(e.target.value)}
                      placeholder="Optional Passage Heading (e.g., Passage A — The Village Harvest)"
                      maxLength={160}
                      className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                    <textarea
                      rows={6}
                      value={comprehensionPassage}
                      onChange={(e) => setComprehensionPassage(e.target.value.slice(0, 30000))}
                      placeholder="Paste or upload the comprehension passage here. Students will see this reading passage cleanly inside their CBT exam screen..."
                      className="w-full px-4 py-3 text-sm leading-relaxed border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                    <div className="flex items-center justify-between text-xs text-slate-500 tabular-nums">
                      <span>
                        {comprehensionPassage.trim()
                          ? 'Students will see this passage in a side-by-side reading panel during the exam.'
                          : 'Leave empty if this assessment does not use a reading passage.'}
                      </span>
                      <span>{comprehensionPassage.length.toLocaleString()} / 30,000 chars</span>
                    </div>
                  </div>
                </div>
              </section>

              {/* Source Upload, Picture-to-Question & Text Paste */}
              <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="font-display text-base font-semibold text-slate-900">
                      03. Picture-to-Question, Document Upload, or Paste Text
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Snap or upload photos of textbooks, printed papers, worksheets, or handwritten questions—or upload PDF, DOCX, TXT, CSV, or JSON files.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={questionMode}
                      onChange={(e) =>
                        setQuestionMode(e.target.value as 'mixed' | QuestionType)
                      }
                      aria-label="Question format conversion mode"
                      className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white text-slate-700"
                    >
                      <option value="mixed">Auto-Detect (OBJ, Gap &amp; Written)</option>
                      <option value="written">Written Response (Marking Scheme)</option>
                      <option value="fill_in_gap">Fill-in-the-Gap Only</option>
                      <option value="obj">Objective (OBJ) Only</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        setRawQuestionText(SAMPLE_QUESTION_SHEET);
                        setUploadedFile(null);
                        if (!examTitle.trim()) {
                          setExamTitle(`${examClassId} ${examSubject} ${getAssessmentTypeLabel(assessmentType)}`);
                        }
                      }}
                      className="px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      Load Sample Sheet
                    </button>
                  </div>
                </div>

                {/* Dedicated Picture-to-Question Strip */}
                <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-lg bg-blue-700 text-white flex items-center justify-center shrink-0">
                      <Camera className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Picture to Question Converter
                      </h3>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Take a camera photo or select an image of a question sheet (diagrams, equations, printed text, or handwriting) and convert it straight into CBT questions.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <label className="cursor-pointer inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap shrink-0">
                      <Camera className="w-3.5 h-3.5" />
                      Snap Photo
                      <input
                        type="file"
                        disabled={converting}
                        accept="image/*"
                        capture="environment"
                        onChange={(e) => void handleFileUpload(e)}
                        className="hidden"
                      />
                    </label>
                    <label className="cursor-pointer inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0">
                      <ImageIcon className="w-3.5 h-3.5 text-blue-700" />
                      Upload Image
                      <input
                        type="file"
                        disabled={converting}
                        accept="image/*,.heic,.heif"
                        onChange={(e) => void handleFileUpload(e)}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                  <div className="lg:col-span-4 border-2 border-dashed border-slate-300 rounded-xl p-5 flex flex-col items-center justify-center text-center bg-slate-50/70">
                    {uploadedFile?.previewUrl ? (
                      <div className="w-full space-y-3">
                        <img
                          src={uploadedFile.previewUrl}
                          alt="Uploaded question sheet preview"
                          className="w-full max-h-44 object-contain rounded-lg border border-slate-200 bg-white"
                        />
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-emerald-700 truncate">
                            {uploadedFile.name}
                          </span>
                          <button
                            type="button"
                            onClick={() => setUploadedFile(null)}
                            className="text-red-600 hover:underline whitespace-nowrap shrink-0"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <Upload className="w-7 h-7 text-blue-700 mb-2.5" />
                        <p className="text-sm font-semibold text-slate-900">
                          Upload Document or Photo
                        </p>
                        <p className="text-xs text-slate-500 mt-1 mb-4">
                          PDF, DOCX, PNG, JPEG, WebP, HEIC, TXT, CSV, JSON
                        </p>
                        <label className="cursor-pointer px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap">
                          {converting ? 'Converting File...' : 'Choose File'}
                          <input
                            type="file"
                            disabled={converting}
                            accept=".txt,.md,.csv,.json,.docx,.pdf,.png,.jpg,.jpeg,.webp,.heic,.heif,image/*"
                            onChange={(e) => void handleFileUpload(e)}
                            className="hidden"
                          />
                        </label>
                        {uploadedFile && (
                          <div className="mt-3 flex items-center gap-2 text-xs">
                            <span className="font-medium text-emerald-700 truncate max-w-[180px]">
                              Attached: {uploadedFile.name}
                            </span>
                            <button
                              type="button"
                              onClick={() => setUploadedFile(null)}
                              className="text-red-600 hover:underline whitespace-nowrap shrink-0"
                            >
                              Clear
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  <div className="lg:col-span-8">
                    <textarea
                      rows={9}
                      value={rawQuestionText}
                      onChange={(e) => setRawQuestionText(e.target.value)}
                      placeholder="Paste OBJ questions (A–D), Fill-in-the-Gap questions ('The capital of France is ____. Answer: Paris'), or Written Questions with a Marking Scheme..."
                      className="w-full px-4 py-3 text-sm font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() =>
                      setDraftQuestions((prev) => [
                        ...prev,
                        {
                          questionType: 'written',
                          prompt: '',
                          options: [],
                          correctIndex: -1,
                          acceptedAnswers: [],
                          markingScheme: '',
                          explanation: '',
                        },
                      ])
                    }
                    className="px-3.5 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                  >
                    + Add Written (Marking Scheme)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftQuestions((prev) => [
                        ...prev,
                        {
                          questionType: 'fill_in_gap',
                          prompt: '',
                          options: [],
                          correctIndex: -1,
                          acceptedAnswers: [''],
                          markingScheme: '',
                          explanation: '',
                        },
                      ])
                    }
                    className="px-3.5 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                  >
                    + Add Fill-in-the-Gap
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftQuestions((prev) => [
                        ...prev,
                        {
                          questionType: 'obj',
                          prompt: '',
                          options: ['', '', '', ''],
                          correctIndex: 0,
                          acceptedAnswers: [],
                          markingScheme: '',
                          explanation: '',
                        },
                      ])
                    }
                    className="px-3.5 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                  >
                    + Add OBJ Question
                  </button>
                  <button
                    type="button"
                    disabled={converting}
                    onClick={handleConvertQuestions}
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <Sparkles className="w-4 h-4" />
                    {converting
                      ? 'Converting...'
                      : uploadedFile?.mimeType.startsWith('image/')
                        ? 'Convert Picture to Questions'
                        : 'Auto-Convert to CBT'}
                  </button>
                </div>
              </section>

              {/* Stage 4: Converted Questions Editor */}
              {draftQuestions.length > 0 && (
                <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
                    <div>
                      <h2 className="font-display text-base font-semibold text-slate-900">
                        04. Converted Question Bank ({draftQuestions.length} Questions)
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                        Each question is worth {(examTotalMarks / draftQuestions.length).toFixed(2)} marks toward the {examTotalMarks}-mark {getAssessmentTypeLabel(assessmentType)}.
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        disabled={savingExam}
                        onClick={() => handleSaveOrPublishExam('draft')}
                        className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap shrink-0"
                      >
                        Save as Draft
                      </button>
                      <button
                        type="button"
                        disabled={savingExam}
                        onClick={() => handleSaveOrPublishExam('published')}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0"
                      >
                        <Send className="w-3.5 h-3.5" />
                        {savingExam ? 'Publishing...' : `Publish ${getAssessmentTypeLabel(assessmentType)}`}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-5">
                    {draftQuestions.map((q, qIdx) => (
                      <div
                        key={qIdx}
                        className="p-5 border border-slate-200 rounded-xl space-y-3 bg-slate-50/40"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-4">
                          <div className="flex items-center gap-3">
                            <span className="font-mono text-xs font-bold text-slate-700">
                              Question {qIdx + 1}
                            </span>
                            <select
                              value={q.questionType}
                              onChange={(e) => {
                                const nextType = e.target.value as QuestionType;
                                const next = [...draftQuestions];
                                if (nextType === 'written') {
                                  next[qIdx] = {
                                    ...q,
                                    questionType: 'written',
                                    options: [],
                                    correctIndex: -1,
                                    acceptedAnswers: q.acceptedAnswers || [],
                                    markingScheme:
                                      q.markingScheme ||
                                      (q.acceptedAnswers?.length
                                        ? `Expected points: ${q.acceptedAnswers.join(', ')}`
                                        : q.explanation || ''),
                                  };
                                } else if (nextType === 'fill_in_gap') {
                                  const existingAns =
                                    q.acceptedAnswers[0] || q.options[q.correctIndex] || '';
                                  next[qIdx] = {
                                    ...q,
                                    questionType: 'fill_in_gap',
                                    options: [],
                                    correctIndex: -1,
                                    acceptedAnswers: existingAns ? [existingAns] : [''],
                                  };
                                } else {
                                  next[qIdx] = {
                                    ...q,
                                    questionType: 'obj',
                                    options:
                                      q.options.length === 4
                                        ? q.options
                                        : [q.acceptedAnswers[0] || '', '', '', ''],
                                    correctIndex: q.correctIndex >= 0 ? q.correctIndex : 0,
                                    acceptedAnswers: [],
                                  };
                                }
                                setDraftQuestions(next);
                              }}
                              className="px-2.5 py-1 text-xs font-medium border border-slate-300 rounded-md bg-white text-slate-800"
                            >
                              <option value="obj">Objective (OBJ)</option>
                              <option value="fill_in_gap">Fill in the Gap</option>
                              <option value="written">Written Response (Marking Scheme)</option>
                            </select>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setDraftQuestions((prev) => prev.filter((_, idx) => idx !== qIdx))
                            }
                            className="text-xs text-red-600 hover:underline font-medium"
                          >
                            Remove
                          </button>
                        </div>

                        <input
                          type="text"
                          value={q.prompt}
                          onChange={(e) => {
                            const next = [...draftQuestions];
                            next[qIdx] = { ...q, prompt: e.target.value };
                            setDraftQuestions(next);
                          }}
                          placeholder={
                            q.questionType === 'written'
                              ? 'Written question prompt (e.g., Explain how photosynthesis converts light energy into chemical energy.)'
                              : q.questionType === 'fill_in_gap'
                                ? 'Question prompt with blank (e.g., The SI unit of force is ______.)'
                                : 'Question prompt'
                          }
                          className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                        />

                        {q.questionType === 'written' ? (
                          <div className="space-y-3">
                            <div>
                              <label className="block text-xs font-semibold text-slate-700 mb-1">
                                Marking Scheme &amp; Correlation Guide (Required)
                              </label>
                              <textarea
                                rows={3}
                                value={q.markingScheme || ''}
                                onChange={(e) => {
                                  const next = [...draftQuestions];
                                  next[qIdx] = { ...q, markingScheme: e.target.value.slice(0, 2000) };
                                  setDraftQuestions(next);
                                }}
                                placeholder="Describe the expected core points, concepts, and reasoning steps. AI grading uses this marking scheme to measure student answer correlation fairly without being harsh on valid wording or too lenient on vague guesses."
                                className="w-full px-3.5 py-2 text-xs leading-relaxed border border-slate-300 rounded-lg bg-white"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-medium text-slate-600 mb-1">
                                Key Concepts / Reference Terms (Optional, comma-separated)
                              </label>
                              <input
                                type="text"
                                value={(q.acceptedAnswers || []).join(', ')}
                                onChange={(e) => {
                                  const next = [...draftQuestions];
                                  next[qIdx] = {
                                    ...q,
                                    acceptedAnswers: e.target.value.split(',').map((s) => s.trimStart()),
                                  };
                                  setDraftQuestions(next);
                                }}
                                placeholder="e.g., chlorophyll, sunlight, glucose, oxygen"
                                className="w-full px-3.5 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white"
                              />
                            </div>
                          </div>
                        ) : q.questionType === 'fill_in_gap' ? (
                          <div className="space-y-2.5">
                            <div>
                              <label className="block text-xs font-medium text-slate-700 mb-1">
                                Accepted Answer(s) — separate multiple accepted variants with commas (case-insensitive)
                              </label>
                              <input
                                type="text"
                                value={(q.acceptedAnswers || []).join(', ')}
                                onChange={(e) => {
                                  const next = [...draftQuestions];
                                  next[qIdx] = {
                                    ...q,
                                    acceptedAnswers: e.target.value.split(',').map((s) => s.trimStart()),
                                  };
                                  setDraftQuestions(next);
                                }}
                                placeholder="e.g., Newton, N"
                                className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-medium text-slate-600 mb-1">
                                Marking Scheme Correlation Note (Optional — guides partial credit &amp; phrasing judgment)
                              </label>
                              <input
                                type="text"
                                value={q.markingScheme || ''}
                                onChange={(e) => {
                                  const next = [...draftQuestions];
                                  next[qIdx] = { ...q, markingScheme: e.target.value.slice(0, 2000) };
                                  setDraftQuestions(next);
                                }}
                                placeholder="e.g., Accept equivalent units or concise phrasing describing upward force"
                                className="w-full px-3.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700"
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {q.options.map((opt, optIdx) => (
                              <div key={optIdx} className="flex items-center gap-2">
                                <input
                                  type="radio"
                                  name={`correct_${qIdx}`}
                                  checked={q.correctIndex === optIdx}
                                  onChange={() => {
                                    const next = [...draftQuestions];
                                    next[qIdx] = { ...q, correctIndex: optIdx };
                                    setDraftQuestions(next);
                                  }}
                                  aria-label={`Mark option ${['A', 'B', 'C', 'D'][optIdx]} as correct`}
                                  className="w-4 h-4 text-blue-700"
                                />
                                <span className="font-mono text-xs font-bold text-slate-600 w-5">
                                  {['A', 'B', 'C', 'D'][optIdx]}.
                                </span>
                                <input
                                  type="text"
                                  value={opt}
                                  onChange={(e) => {
                                    const next = [...draftQuestions];
                                    const opts = [...q.options];
                                    opts[optIdx] = e.target.value;
                                    next[qIdx] = { ...q, options: opts };
                                    setDraftQuestions(next);
                                  }}
                                  placeholder={`Option ${['A', 'B', 'C', 'D'][optIdx]}`}
                                  className="flex-1 px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                                />
                              </div>
                            ))}
                          </div>
                        )}

                        <input
                          type="text"
                          value={q.explanation}
                          onChange={(e) => {
                            const next = [...draftQuestions];
                            next[qIdx] = { ...q, explanation: e.target.value };
                            setDraftQuestions(next);
                          }}
                          placeholder="Optional answer explanation"
                          className="w-full px-3.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700"
                        />
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}

          {activeTab === 'attendance' && (
            <AttendancePanel
              profile={profile}
              classList={classList}
              selectedClassId={bsClassId}
              onChangeClassId={setBsClassId}
              rosters={rosters}
              attempts={attempts}
              examSessions={examSessions}
            />
          )}

          {activeTab === 'broadsheets' && (
            <div className="space-y-6">
              <div className="no-print flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">
                    Class Broadsheet (70 Exam + 30 Test)
                  </h1>
                  <p className="text-sm text-slate-600 mt-1">
                    CBT exam scores (/70) record automatically upon student submission. Enter Continuous Assessment test scores (/30) below.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveTab('test_scores')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg whitespace-nowrap shrink-0"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Test Scores & AI Grading
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadBroadsheetCsv(
                        bsClassId,
                        bsSubject,
                        mergedBroadsheetRows.map((r) => ({
                          id: r.entryId,
                          classId: bsClassId,
                          subject: bsSubject,
                          term: 'First Term 2026',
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
                    Print Sheet
                  </button>
                  <button
                    type="button"
                    disabled={
                      savingBroadsheet ||
                      (Object.keys(testScoreEdits).length === 0 &&
                        Object.keys(examScoreEdits).length === 0)
                    }
                    onClick={handleSaveTestScores}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {savingBroadsheet ? 'Saving...' : 'Save Scores'}
                  </button>
                </div>
              </div>

              {/* Filter Bar */}
              <div className="no-print bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-500 mb-1">
                      Select Class
                    </label>
                    <select
                      value={bsClassId}
                      onChange={(e) => {
                        const code = e.target.value;
                        setBsClassId(code);
                        const cls = classList.find((c) => c.code === code);
                        if (cls?.subjects[0]) setBsSubject(cls.subjects[0]);
                        setExamScoreEdits({});
                        setTestScoreEdits({});
                        setTestRemarkEdits({});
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
                      Select Subject
                    </label>
                    <select
                      value={bsSubject}
                      onChange={(e) => {
                        setBsSubject(e.target.value);
                        setExamScoreEdits({});
                        setTestScoreEdits({});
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
                </div>

                <form onSubmit={handleAddStudentToRoster} className="flex flex-wrap items-end gap-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-500 mb-1">
                      Enroll Student to {bsClassId}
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
                    Add to Class
                  </button>
                </form>
              </div>

              {bsStatusMsg && (
                <div className="no-print p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs sm:text-sm text-blue-800">
                  {bsStatusMsg}
                </div>
              )}

              {/* Printable Broadsheet Table */}
              <div className="print-sheet bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900">
                      {bsClassId} · {bsSubject} Broadsheet
                    </h2>
                    <p className="text-xs text-slate-500">
                      Test (30 Marks) + Auto-Recorded CBT Exam (70 Marks) = 100 Marks
                    </p>
                  </div>
                  <span className="text-xs font-mono text-slate-600 tabular-nums">
                    {mergedBroadsheetRows.length} Student(s)
                  </span>
                </div>

                {mergedBroadsheetRows.length === 0 ? (
                  <div className="p-10 text-center text-sm text-slate-500">
                    No students enrolled in {bsClassId} yet. Add a student above or wait for students to sign in and submit their CBT exam.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="py-3 px-4 w-14">Pos.</th>
                          <th className="py-3 px-4">Student Name</th>
                          <th className="py-3 px-4 text-right">Test (/30)</th>
                          <th className="py-3 px-4 text-right">Exam (/70)</th>
                          <th className="py-3 px-4 text-right">Total (/100)</th>
                          <th className="py-3 px-4 text-center">Grade</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 tabular-nums">
                        {mergedBroadsheetRows.map((row, idx) => {
                          const grade = computeGrade(row.totalScore);
                          const inputTestVal =
                            testScoreEdits[row.studentKey] !== undefined
                              ? testScoreEdits[row.studentKey]
                              : String(row.testScore);
                          const inputExamVal =
                            examScoreEdits[row.studentKey] !== undefined
                              ? examScoreEdits[row.studentKey]
                              : String(row.examScore);
                          return (
                            <tr key={row.studentKey} className="hover:bg-slate-50/70">
                              <td className="py-3 px-4 font-mono text-xs text-slate-500">
                                {idx + 1}
                              </td>
                              <td className="py-3 px-4 font-medium text-slate-900">
                                {row.studentName}
                              </td>
                              <td className="py-3 px-4 text-right">
                                <input
                                  type="number"
                                  min={0}
                                  max={30}
                                  step={0.5}
                                  value={inputTestVal}
                                  onChange={(e) =>
                                    setTestScoreEdits((prev) => ({
                                      ...prev,
                                      [row.studentKey]: e.target.value,
                                    }))
                                  }
                                  aria-label={`Test score out of 30 for ${row.studentName}`}
                                  className="no-print w-20 px-2.5 py-1 text-right font-mono text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                                />
                                <span className="hidden print-only font-mono">
                                  {row.testScore.toFixed(1)}
                                </span>
                              </td>
                              <td className="py-3 px-4 text-right">
                                <input
                                  type="number"
                                  min={0}
                                  max={70}
                                  step={0.5}
                                  value={inputExamVal}
                                  onChange={(e) =>
                                    setExamScoreEdits((prev) => ({
                                      ...prev,
                                      [row.studentKey]: e.target.value,
                                    }))
                                  }
                                  aria-label={`Exam score out of 70 for ${row.studentName}`}
                                  className="no-print w-20 px-2.5 py-1 text-right font-mono text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                                />
                                <span className="hidden print-only font-mono">
                                  {row.examScore.toFixed(1)}
                                </span>
                                <span className="no-print block text-[11px] font-sans text-slate-400 mt-0.5">
                                  {row.examRecordedAuto ? 'Auto CBT' : row.examScore > 0 ? 'Teacher Decided' : 'Editable'}
                                </span>
                              </td>
                              <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">
                                {row.totalScore.toFixed(1)}
                              </td>
                              <td className="py-3 px-4 text-center font-mono font-bold text-blue-700">
                                {grade}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Edit Passage & Auto-Grading Modal for Existing Exams */}
      {editingExamMeta && (
        <div className="fixed inset-0 bg-slate-950/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Comprehension Passage & Auto-Grading
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {editingExamMeta.title} · {editingExamMeta.classId} · {editingExamMeta.subject}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingExamMeta(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {modalMetaError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{modalMetaError}</span>
              </div>
            )}

            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg bg-slate-50 border border-slate-200">
                <div>
                  <p className="text-xs font-semibold text-slate-900">
                    Automatic CBT Grading (Auto-Grading)
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Enables instant OBJ + AI semantic grading for fill-in-the-gap & comprehension answers.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={modalAutoGrade}
                    onChange={(e) => setModalAutoGrade(e.target.checked)}
                    className="w-4 h-4 rounded text-blue-700 border-slate-300"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    {modalAutoGrade ? 'Enabled' : 'Exact Key Only'}
                  </span>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="text-xs font-semibold text-slate-700">
                  Comprehension Passage Content
                </label>
                <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap">
                  <FileText className="w-3.5 h-3.5" />
                  {modalExtractingPassage ? 'Extracting Text...' : 'Upload Passage File (PDF / DOCX / Image / TXT)'}
                  <input
                    type="file"
                    disabled={modalExtractingPassage}
                    accept=".txt,.md,.docx,.pdf,.png,.jpg,.jpeg,.webp,image/*"
                    onChange={(e) => void handlePassageFileUpload(e, 'modal')}
                    className="hidden"
                  />
                </label>
              </div>

              <input
                type="text"
                value={modalPassageTitle}
                onChange={(e) => setModalPassageTitle(e.target.value)}
                placeholder="Passage Title (optional)"
                maxLength={160}
                className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
              />

              <textarea
                rows={9}
                value={modalPassageText}
                onChange={(e) => setModalPassageText(e.target.value.slice(0, 30000))}
                placeholder="Paste or upload the comprehension passage for students to read during this CBT exam..."
                className="w-full px-4 py-3 text-sm leading-relaxed border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={modalSavingMeta}
                onClick={() => setEditingExamMeta(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={modalSavingMeta || modalExtractingPassage}
                onClick={handleSaveExamMeta}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
              >
                <Save className="w-3.5 h-3.5" />
                {modalSavingMeta ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
