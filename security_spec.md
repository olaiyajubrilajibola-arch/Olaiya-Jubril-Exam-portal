# Security Specification — Meridian CBT Portal

## 1. Data Invariants

1. **Identity Integrity (`users/{userId}`)**: Every user profile document ID must equal `uid` and `request.auth.uid` on self-registration. Non-admin users can only self-register as `student` (or as `teacher` with an active, admin-issued `staffInvites` document matching their verified email) and can never elevate their own `role`.
2. **PII Isolation (`users` vs `rosters`)**: Verified email addresses are stored only in `users`, `admins`, `staffInvites`, and `teacherRequests`, all of which restrict `get` to `isOwner()` or `isAdmin()`. Class rosters (`rosters`) store only `admissionNo`, `fullName`, and `classId` with zero email/phone PII.
3. **Exam Ownership & Master Gate (`exams/{examId}/questions/{questionId}`)**: Questions cannot exist without a valid parent `exams/{examId}` document, and only the owning teacher (`teacherId == request.auth.uid`) or an Admin can create, edit, or delete questions.
4. **Immutable Exam Attempts (`attempts/{attemptId}`)**: Once a student submits a CBT exam (`status: 'submitted'`), the attempt record is locked against student or teacher edits/deletes. `examScore` must be strictly bounded to `[0, 70]`.
5. **70/30 Broadsheet Integrity & Atomicity (`broadsheets/{entryId}`)**:
   - `examScore` is bounded to `[0, 70]`.
   - `testScore` is bounded to `[0, 30]`.
   - `totalScore` must strictly equal `examScore + testScore` (`[0, 100]`).
   - Students recording an automatic CBT score must atomically write an `attempts` document in the same batch (`existsAfter(...)`) and can never alter `testScore`.
   - Teachers updating `testScore` can never alter `examScore` or `examRecordedAuto`.
6. **Temporal Integrity**: All `createdAt`, `startedAt`, and `updatedAt` timestamps must match `request.time`.
7. **Live Exam Session Integrity (`examSessions/{sessionId}`)**: Students can only create `'in_progress'` sessions for `'published'` exams and sync their own progress (`answers`, `answeredCount`, `currentQuestionIndex`, `flaggedCount`) while `status == 'in_progress'`; they can never forge `closedBy` or `endsAtMs` or reopen a `'closed_by_teacher'` session. Only the owning teacher (or Admin) can transition a session to `'closed_by_teacher'`, extend `endsAtMs`, or reopen a `'closed_by_teacher'` session.
8. **Attendance & Daily Topic Integrity (`attendance/{recordId}`)**: Attendance status must be one of `['PR', 'AB', 'RE', 'LE']` with a valid `YYYY-MM-DD` date. Students can only self-auto-mark `'PR'` (`autoMarked: true`) and cannot alter teacher-set `'AB'`, `'RE'`, or `'LE'` statuses; only teachers or admins can mark `'AB'`/`'RE'`/`'LE'` or edit manual records.

## 2. The "Dirty Dozen" Adversarial Payloads

1. **Privilege Escalation on Signup**: Student sends `{ uid: auth.uid, role: "admin", ... }` to `/users/{auth.uid}`. -> **DENIED**.
2. **Role Self-Upgrade on Update**: Student updates `/users/{auth.uid}` with `{ role: "teacher" }`. -> **DENIED**.
3. **Unverified Email Spoofing**: Request claims admin email with `email_verified: false`. -> **DENIED**.
4. **Shadow Field Injection on Exam**: Teacher creates `/exams/exam1` with extra ghost field `{ isApprovedByBoard: true }`. -> **DENIED** (`hasOnly`).
5. **Exam Score Overflow (>70)**: Student submits `/attempts/att1` with `{ examScore: 95 }`. -> **DENIED**.
6. **Test Score Overflow (>30)**: Teacher updates `/broadsheets/b1` with `{ testScore: 45, totalScore: 105 }`. -> **DENIED**.
7. **Broadsheet Math Tampering**: Teacher updates `/broadsheets/b1` with `{ testScore: 20, examScore: 50, totalScore: 99 }`. -> **DENIED**.
8. **Student Tampering with Test Score**: Student updates `/broadsheets/b1` changing `testScore` from `10` to `30`. -> **DENIED**.
9. **Teacher Overwriting Auto CBT Score**: Teacher updates `/broadsheets/b1` changing `examScore` from `42` to `70`. -> **DENIED**.
10. **Non-Atomic Broadsheet Write by Student**: Student creates `/broadsheets/b1` with `examScore: 70` without a matching `attempts` doc in the batch (`existsAfter`). -> **DENIED**.
11. **Path ID Poisoning**: Attacker writes to `/exams/../../../evil` or 500-char ID. -> **DENIED** (`isValidId`).
12. **PII Scraping List Query**: Student executes `list` on `/users` or `/broadsheets` without `studentUid == auth.uid`. -> **DENIED**.
13. **Session Self-Reopen / Time Tampering**: Student updates `/examSessions/sess_1` changing `status` from `'closed_by_teacher'` to `'in_progress'` or extending `endsAtMs`. -> **DENIED**.
14. **Attendance Status Override by Student**: Student updates `/attendance/attd_1` changing teacher-marked `'AB'` to `'PR'` or setting `'RE'`. -> **DENIED**.

