export type UserRole = 'student' | 'teacher' | 'admin';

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

export type QuestionType = 'obj' | 'fill_in_gap';

export interface DraftQuestion {
  questionType: QuestionType;
  prompt: string;
  options: string[];
  correctIndex: number;
  acceptedAnswers: string[];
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
  const selectedIdx = Number(rawAnswer ?? -1);
  return !Number.isNaN(selectedIdx) && selectedIdx >= 0 && selectedIdx === q.correctIndex;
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
