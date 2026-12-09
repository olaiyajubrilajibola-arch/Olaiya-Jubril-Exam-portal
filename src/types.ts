export type UserRole = 'student' | 'teacher' | 'admin';

export type CurriculumRegion = 'nigeria' | 'uk' | 'scotland' | 'us_canada' | 'mock_exams';

export type AssessmentType =
  | 'termly_exam'
  | 'monthly_assessment'
  | 'weekly_assignment'
  | 'gcse_mock'
  | 'nat5_mock'
  | 'igcse_mock'
  | 'alevel_higher_mock'
  | 'waec_neco_mock'
  | 'sat_ap_mock'
  | 'other_exam';

export const ASSESSMENT_TYPE_OPTIONS: Array<{
  id: AssessmentType;
  label: string;
  shortLabel: string;
  defaultMarks: number;
  defaultDuration: number;
  group: 'school' | 'mock';
}> = [
  { id: 'termly_exam', label: 'Termly Exam', shortLabel: 'Termly', defaultMarks: 70, defaultDuration: 40, group: 'school' },
  { id: 'monthly_assessment', label: 'Monthly Assessment', shortLabel: 'Monthly', defaultMarks: 30, defaultDuration: 30, group: 'school' },
  { id: 'weekly_assignment', label: 'Weekly Assignment', shortLabel: 'Weekly', defaultMarks: 20, defaultDuration: 20, group: 'school' },
  { id: 'gcse_mock', label: 'GCSE Mock Test', shortLabel: 'GCSE Mock', defaultMarks: 100, defaultDuration: 60, group: 'mock' },
  { id: 'nat5_mock', label: 'NAT5 Mock Test', shortLabel: 'NAT5 Mock', defaultMarks: 100, defaultDuration: 60, group: 'mock' },
  { id: 'igcse_mock', label: 'IGCSE Mock Test', shortLabel: 'IGCSE Mock', defaultMarks: 100, defaultDuration: 60, group: 'mock' },
  { id: 'alevel_higher_mock', label: 'A-Level / Higher Mock', shortLabel: 'A-Level / Higher', defaultMarks: 100, defaultDuration: 75, group: 'mock' },
  { id: 'waec_neco_mock', label: 'WAEC / NECO Mock Exam', shortLabel: 'WAEC / NECO', defaultMarks: 100, defaultDuration: 60, group: 'mock' },
  { id: 'sat_ap_mock', label: 'SAT / AP / ACT Mock', shortLabel: 'SAT / AP', defaultMarks: 100, defaultDuration: 60, group: 'mock' },
  { id: 'other_exam', label: 'Other Exam / Entrance', shortLabel: 'Other Exam', defaultMarks: 100, defaultDuration: 45, group: 'mock' },
];

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  classId: string;
  identifier: string;
  inviteCode?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StaffInvite {
  code: string;
  email: string;
  fullName: string;
  staffId: string;
  role: 'teacher';
  isActive: boolean;
  createdBy: string;
  createdAt?: unknown;
}

export interface TeacherRequest {
  uid: string;
  email: string;
  displayName: string;
  department: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AcademicClass {
  code: string;
  name: string;
  term: string;
  subjects: string[];
  isActive: boolean;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface RosterStudent {
  id: string;
  admissionNo: string;
  fullName: string;
  classId: string;
  linkedUid: string;
  isActive: boolean;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Exam {
  id: string;
  title: string;
  subject: string;
  classId: string;
  term: string;
  assessmentType?: AssessmentType;
  dueDate?: string;
  instructions: string;
  passageTitle?: string;
  comprehensionPassage?: string;
  autoGrade?: boolean;
  durationMinutes: number;
  totalMarks: number;
  questionCount: number;
  status: 'draft' | 'published' | 'closed';
  teacherId: string;
  teacherName: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type QuestionType = 'obj' | 'fill_in_gap' | 'written';

export interface DraftQuestion {
  questionType: QuestionType;
  prompt: string;
  options: string[];
  correctIndex: number;
  acceptedAnswers: string[];
  markingScheme?: string;
  explanation: string;
}

export interface ExamQuestion extends DraftQuestion {
  id: string;
  examId: string;
  teacherId: string;
  examStatus: 'draft' | 'published' | 'closed';
  orderIndex: number;
  createdAt?: unknown;
}

export type SubmissionReason = 'manual' | 'time_expired' | 'closed_by_teacher';

export interface ExamAttempt {
  id: string;
  examId: string;
  examTitle: string;
  subject: string;
  classId: string;
  term: string;
  assessmentType?: AssessmentType;
  maxMarks?: number;
  teacherId: string;
  studentUid: string;
  studentName: string;
  admissionNo: string;
  answers: Array<string | number>;
  correctCount: number;
  totalQuestions: number;
  examScore: number;
  durationUsedSeconds: number;
  autoSubmitted?: boolean;
  submissionReason?: SubmissionReason;
  gradedByAi?: boolean;
  aiFeedback?: string;
  itemPoints?: number[];
  itemFeedbacks?: string[];
  status: 'submitted';
  updatedBy?: string;
  submittedAt?: unknown;
}

export type ExamSessionStatus = 'in_progress' | 'submitted' | 'closed_by_teacher';

export interface ExamSession {
  id: string;
  examId: string;
  examTitle: string;
  subject: string;
  classId: string;
  term: string;
  teacherId: string;
  studentUid: string;
  studentName: string;
  admissionNo: string;
  status: ExamSessionStatus;
  answeredCount: number;
  totalQuestions: number;
  currentQuestionIndex: number;
  flaggedCount: number;
  answers: string[];
  startedAtMs: number;
  endsAtMs: number;
  closedBy: string;
  closedReason: string;
  startedAt?: unknown;
  updatedAt?: unknown;
}

export function normalizeGapAnswer(val: string): string {
  return val
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[.,;:!?"']+|[.,;:!?"']+$/g, '');
}

export function isQuestionAnswerCorrect(
  q: Pick<DraftQuestion, 'questionType' | 'correctIndex' | 'acceptedAnswers'>,
  rawAnswer: string | number | undefined
): boolean {
  if (q.questionType === 'fill_in_gap') {
    const typed = normalizeGapAnswer(String(rawAnswer ?? ''));
    if (!typed) return false;
    return (q.acceptedAnswers || []).some((acc) => normalizeGapAnswer(acc) === typed);
  }
  if (q.questionType === 'written') {
    const typed = normalizeGapAnswer(String(rawAnswer ?? ''));
    if (!typed || !q.acceptedAnswers || q.acceptedAnswers.length === 0) return false;
    return q.acceptedAnswers.some((acc) => normalizeGapAnswer(acc) === typed);
  }
  const selectedIdx = Number(rawAnswer ?? -1);
  return !Number.isNaN(selectedIdx) && selectedIdx >= 0 && selectedIdx === q.correctIndex;
}

export function getAssessmentTypeLabel(type?: AssessmentType): string {
  switch (type) {
    case 'weekly_assignment':
      return 'Weekly Assignment';
    case 'monthly_assessment':
      return 'Monthly Assessment';
    case 'gcse_mock':
      return 'GCSE Mock Test';
    case 'nat5_mock':
      return 'NAT5 Mock Test';
    case 'igcse_mock':
      return 'IGCSE Mock Test';
    case 'alevel_higher_mock':
      return 'A-Level / Higher Mock';
    case 'waec_neco_mock':
      return 'WAEC / NECO Mock Exam';
    case 'sat_ap_mock':
      return 'SAT / AP / ACT Mock';
    case 'other_exam':
      return 'Other Exam';
    case 'termly_exam':
    default:
      return 'Termly Exam';
  }
}

export function getDefaultMarksForAssessment(type: AssessmentType): number {
  switch (type) {
    case 'weekly_assignment':
      return 20;
    case 'monthly_assessment':
      return 30;
    case 'gcse_mock':
    case 'nat5_mock':
    case 'igcse_mock':
    case 'alevel_higher_mock':
    case 'waec_neco_mock':
    case 'sat_ap_mock':
    case 'other_exam':
      return 100;
    case 'termly_exam':
    default:
      return 70;
  }
}

export function getDefaultDurationForAssessment(type: AssessmentType): number {
  const found = ASSESSMENT_TYPE_OPTIONS.find((o) => o.id === type);
  return found ? found.defaultDuration : 40;
}

export function isExternalOtherExamType(type?: AssessmentType): boolean {
  return (
    type === 'igcse_mock' ||
    type === 'alevel_higher_mock' ||
    type === 'waec_neco_mock' ||
    type === 'sat_ap_mock' ||
    type === 'other_exam'
  );
}

export function getExamMaxMarks(exam?: Pick<Exam, 'totalMarks' | 'assessmentType'> | null): number {
  if (exam && typeof exam.totalMarks === 'number' && exam.totalMarks >= 10 && exam.totalMarks <= 100) {
    return exam.totalMarks;
  }
  return getDefaultMarksForAssessment(exam?.assessmentType || 'termly_exam');
}

export type LetterGrade = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface BroadsheetEntry {
  id: string;
  classId: string;
  subject: string;
  term: string;
  studentKey: string;
  studentUid: string;
  studentName: string;
  admissionNo: string;
  teacherId: string;
  examId: string;
  lastAttemptId: string;
  examScore: number;
  testScore: number;
  totalScore: number;
  grade: LetterGrade;
  examRecordedAuto: boolean;
  testRemarks?: string;
  testGradedByAi?: boolean;
  updatedBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AiTestGradingResult {
  mode: 'test_script';
  rawScore: number;
  rawMaxMarks: number;
  scaledScoreOutOf30: number;
  overallFeedback: string;
  summaryRemark: string;
  breakdown: Array<{
    criterion: string;
    marksAwarded: number;
    maxMarks: number;
    feedback: string;
  }>;
}

export interface AiCbtReviewResult {
  mode: 'cbt_review';
  recommendedCorrectCount: number;
  totalQuestions: number;
  recommendedScoreOutOf70: number;
  overallFeedback: string;
  summaryRemark: string;
  items: Array<{
    index: number;
    verdict: 'correct' | 'partial' | 'incorrect';
    points: number;
    feedback: string;
  }>;
}

export const PRIMARY_ADMIN_UID = 'adm_primary';

export function sanitizeId(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || 'id').slice(0, 120);
}

export function roundScore(val: number): number {
  return Math.round(val * 10) / 10;
}

export function computeGrade(totalScore: number): LetterGrade {
  if (totalScore >= 75) return 'A';
  if (totalScore >= 65) return 'B';
  if (totalScore >= 50) return 'C';
  if (totalScore >= 45) return 'D';
  if (totalScore >= 40) return 'E';
  return 'F';
}

export function getGradeRemark(grade: LetterGrade): string {
  switch (grade) {
    case 'A':
      return 'Distinction';
    case 'B':
      return 'Very Good';
    case 'C':
      return 'Credit';
    case 'D':
      return 'Pass';
    case 'E':
      return 'Fair';
    case 'F':
      return 'Needs Improvement';
  }
}

export function buildBroadsheetId(classId: string, subject: string, studentKey: string): string {
  return sanitizeId(`${classId}_${subject}_${studentKey}`);
}

export function buildRosterId(classId: string, admissionNo: string): string {
  return sanitizeId(`${classId}_${admissionNo}`);
}

export function buildExamSessionId(examId: string, studentUid: string): string {
  return sanitizeId(`sess_${examId}_${studentUid}`);
}

export type AttendanceStatus = 'PR' | 'AB' | 'RE' | 'LE';

export interface AttendanceRecord {
  id: string;
  date: string; // YYYY-MM-DD
  classId: string;
  subject: string;
  studentKey: string;
  studentUid: string;
  studentName: string;
  status: AttendanceStatus;
  topicTaught: string;
  notes: string;
  autoMarked: boolean;
  autoSource: string;
  markedBy: string;
  markedByName: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export function buildAttendanceId(date: string, classId: string, studentKey: string): string {
  return sanitizeId(`attd_${date}_${classId}_${studentKey}`);
}

