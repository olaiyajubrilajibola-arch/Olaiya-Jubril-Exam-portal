import { doc, getDoc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { AcademicClass, BroadsheetEntry } from '../types';

export const DEFAULT_CLASSES: Array<{ code: string; name: string; term: string; subjects: string[] }> = [
  {
    code: 'JSS1',
    name: 'Junior Secondary 1',
    term: 'First Term 2026',
    subjects: ['Mathematics', 'English Language', 'Basic Science', 'Civic Education', 'Computer Studies'],
  },
  {
    code: 'JSS2',
    name: 'Junior Secondary 2',
    term: 'First Term 2026',
    subjects: ['Mathematics', 'English Language', 'Basic Science', 'Civic Education', 'Computer Studies'],
  },
  {
    code: 'JSS3',
    name: 'Junior Secondary 3',
    term: 'First Term 2026',
    subjects: ['Mathematics', 'English Language', 'Basic Science', 'Civic Education', 'Computer Studies'],
  },
  {
    code: 'SS1',
    name: 'Senior Secondary 1',
    term: 'First Term 2026',
    subjects: ['Mathematics', 'English Language', 'Physics', 'Chemistry', 'Biology', 'Economics'],
  },
  {
    code: 'SS2',
    name: 'Senior Secondary 2',
    term: 'First Term 2026',
    subjects: ['Mathematics', 'English Language', 'Physics', 'Chemistry', 'Biology', 'Economics'],
  },
  {
    code: 'SS3',
    name: 'Senior Secondary 3',
    term: 'First Term 2026',
    subjects: ['Mathematics', 'English Language', 'Physics', 'Chemistry', 'Biology', 'Economics'],
  },
];

export async function seedDefaultClasses(adminUid: string): Promise<void> {
  const batch = writeBatch(db);
  let pending = 0;
  for (const cls of DEFAULT_CLASSES) {
    const ref = doc(db, 'classes', cls.code);
    const snap = await getDoc(ref);
    if (snap.exists()) continue;
    const payload: Omit<AcademicClass, 'createdAt' | 'updatedAt'> & {
      createdAt: unknown;
      updatedAt: unknown;
    } = {
      code: cls.code,
      name: cls.name,
      term: cls.term,
      subjects: cls.subjects,
      isActive: true,
      createdBy: adminUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    batch.set(ref, payload);
    pending += 1;
  }
  if (pending === 0) return;
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'classes');
  }
}

export const SAMPLE_QUESTION_SHEET = `1. If 3x - 7 = 14, what is the value of x?
A) 5
B) 7
C) 9
D) 21
Answer: B
Explanation: Adding 7 to both sides gives 3x = 21, so x = 7.

2. Fill in the gap: The SI unit of electrical resistance is the ______.
Answer: Ohm, Ohms
Explanation: Electrical resistance is measured in Ohms.

3. What is the gradient of the straight line represented by y = 4x - 5?
A) -5
B) 4/5
C) 4
D) 5
Answer: C
Explanation: In the slope-intercept form y = mx + c, the coefficient m = 4 is the gradient.

4. Fill in the gap: A triangle has interior angles that sum up to ______ degrees.
Answer: 180
Explanation: The sum of interior angles in any Euclidean triangle is always 180 degrees.

5. Simplify (2^3) x (2^4).
A) 2^7
B) 2^12
C) 4^7
D) 4^12
Answer: A
Explanation: When multiplying powers with the same base, add the exponents: 3 + 4 = 7.`;

export function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatTimestamp(ts: unknown): string {
  if (!ts) return 'Just now';
  if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    return (ts as { toDate: () => Date }).toDate().toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  }
  return 'Just now';
}

export function downloadBroadsheetCsv(classId: string, subject: string, rows: BroadsheetEntry[]): void {
  const headers = ['Student Name', 'Class', 'Subject', 'Term', 'Test Score (/30)', 'Exam Score (/70)', 'Total (/100)', 'Grade'];
  const csvRows = [
    headers.join(','),
    ...rows.map((r) =>
      [
        `"${r.studentName.replace(/"/g, '""')}"`,
        `"${r.classId}"`,
        `"${r.subject}"`,
        `"${r.term}"`,
        r.testScore,
        r.examScore,
        r.totalScore,
        r.grade,
      ].join(',')
    ),
  ];
  const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Broadsheet_${classId}_${subject.replace(/\s+/g, '_')}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
