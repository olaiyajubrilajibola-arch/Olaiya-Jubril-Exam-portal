/**
 * Security Rules Verification Spec for Meridian CBT Portal
 * Verifies the "Dirty Dozen" adversarial payloads against firestore.rules invariants.
 */

export interface DirtyDozenCase {
  id: string;
  collection: string;
  operation: 'create' | 'update' | 'get' | 'list' | 'delete';
  actor: 'student' | 'teacher' | 'unverified' | 'attacker';
  payload: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
  enforcingRule: string;
}

export const dirtyDozenPayloads: DirtyDozenCase[] = [
  {
    id: 'DD-01',
    collection: 'users/{studentUid}',
    operation: 'create',
    actor: 'student',
    payload: {
      uid: 'student_1',
      email: 'student@school.edu',
      displayName: 'Malicious Student',
      role: 'admin',
      classId: 'SS2',
      identifier: 'STD-001',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'users create enforces incoming().role == "student" unless admin or verified staffInvite',
  },
  {
    id: 'DD-02',
    collection: 'users/{studentUid}',
    operation: 'update',
    actor: 'student',
    payload: { role: 'teacher' },
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'users update enforces incoming().role == existing().role for non-admins',
  },
  {
    id: 'DD-03',
    collection: 'classes/SS2',
    operation: 'create',
    actor: 'unverified',
    payload: { code: 'SS2', name: 'SS 2', term: 'First Term', subjects: ['Math'], isActive: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'isAdmin() requires request.auth.token.email_verified == true',
  },
  {
    id: 'DD-04',
    collection: 'exams/exam_01',
    operation: 'create',
    actor: 'teacher',
    payload: {
      title: 'Physics Exam',
      subject: 'Physics',
      classId: 'SS2',
      term: 'First Term 2026',
      instructions: 'Answer all',
      durationMinutes: 45,
      totalMarks: 70,
      questionCount: 10,
      status: 'published',
      teacherId: 'teacher_1',
      teacherName: 'Dr. Ade',
      ghostField: true,
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'isValidExam enforces data.keys().hasOnly(...)',
  },
  {
    id: 'DD-05',
    collection: 'attempts/att_01',
    operation: 'create',
    actor: 'student',
    payload: { examId: 'exam_01', examScore: 95, correctCount: 10, totalQuestions: 10, status: 'submitted' },
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'isValidAttempt enforces examScore >= 0 && examScore <= 70',
  },
  {
    id: 'DD-06',
    collection: 'broadsheets/SS2_Math_STD01',
    operation: 'update',
    actor: 'teacher',
    payload: { testScore: 45, examScore: 60, totalScore: 105 },
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'isValidBroadsheet enforces testScore <= 30 and totalScore <= 100',
  },
  {
    id: 'DD-07',
    collection: 'broadsheets/SS2_Math_STD01',
    operation: 'update',
    actor: 'teacher',
    payload: { testScore: 20, examScore: 50, totalScore: 99 },
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'isValidBroadsheet enforces totalScore == examScore + testScore',
  },
  {
    id: 'DD-08',
    collection: 'broadsheets/SS2_Math_STD01',
    operation: 'update',
    actor: 'student',
    payload: { testScore: 30, examScore: 50, totalScore: 80 },
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'student broadsheet update enforces incoming().testScore == existing().testScore',
  },
  {
    id: 'DD-09',
    collection: 'broadsheets/SS2_Math_STD01',
    operation: 'update',
    actor: 'teacher',
    payload: { testScore: 25, examScore: 70, totalScore: 95 },
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'teacher broadsheet update enforces incoming().examScore == existing().examScore',
  },
  {
    id: 'DD-10',
    collection: 'broadsheets/SS2_Math_STD01',
    operation: 'create',
    actor: 'student',
    payload: { examId: 'exam_01', lastAttemptId: 'missing_attempt', examScore: 70, testScore: 0, totalScore: 70 },
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'student broadsheet create enforces existsAfter(/attempts/$(incoming().lastAttemptId))',
  },
  {
    id: 'DD-11',
    collection: 'exams/' + 'x'.repeat(200),
    operation: 'create',
    actor: 'attacker',
    payload: { title: 'Poisoned ID' },
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'isValidId enforces id.size() <= 128 and alphanumeric/underscore/hyphen regex',
  },
  {
    id: 'DD-12',
    collection: 'users',
    operation: 'list',
    actor: 'student',
    payload: {},
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'users list enforces isBootstrapAdmin() || resource.data.uid == request.auth.uid',
  },
  {
    id: 'DD-13',
    collection: 'examSessions/sess_exam_01_student_1',
    operation: 'update',
    actor: 'student',
    payload: { status: 'in_progress', endsAtMs: 9999999999999 },
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'examSessions update forbids students from modifying endsAtMs or reopening a closed_by_teacher session',
  },
  {
    id: 'DD-14',
    collection: 'attendance/attd_2026-12-09_SS2_stu_ada',
    operation: 'update',
    actor: 'student',
    payload: { status: 'PR', autoMarked: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcingRule: 'attendance update forbids students from overriding teacher-marked AB/RE/LE statuses',
  },
];
