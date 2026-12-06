import { doc, getDoc, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { AcademicClass, BroadsheetEntry, CurriculumRegion } from '../types';

export interface ClassTemplate {
  code: string;
  name: string;
  term: string;
  curriculum: CurriculumRegion;
  subjects: string[];
}

const UK_PRIMARY_SUBJECTS = [
  'Mathematics',
  'English Literacy',
  'Science',
  'Computing',
  'Geography',
  'History',
];

const UK_KS3_SUBJECTS = [
  'Mathematics',
  'English Language & Literature',
  'Combined Science',
  'Computing',
  'Geography',
  'History',
  'French',
];

const UK_UPPER_SUBJECTS = [
  'Mathematics',
  'English Language',
  'English Literature',
  'Physics',
  'Chemistry',
  'Biology',
  'Computer Science',
  'Economics',
];

const US_CA_ELEMENTARY_SUBJECTS = [
  'Mathematics',
  'English Language Arts',
  'Science',
  'Social Studies',
  'Computer Literacy',
];

const US_CA_MIDDLE_SUBJECTS = [
  'Mathematics',
  'English Language Arts',
  'Life & Physical Science',
  'Social Studies & History',
  'Computer Science',
  'World Languages',
];

const US_CA_HIGH_SUBJECTS = [
  'Mathematics (Algebra / Calculus)',
  'English Language Arts',
  'Physics',
  'Chemistry',
  'Biology',
  'Economics',
  'Computer Science',
  'World History',
];

const SCOTLAND_NAT5_HIGHER_SUBJECTS = [
  'Mathematics',
  'Applications of Mathematics',
  'English',
  'Physics',
  'Chemistry',
  'Biology',
  'Computing Science',
  'History',
  'Geography',
  'Modern Studies',
  'French',
];

const MOCK_EXAM_ALL_SUBJECTS = [
  'Mathematics',
  'English Language',
  'English Literature',
  'Physics',
  'Chemistry',
  'Biology',
  'Combined Science',
  'Computer Science',
  'Economics',
  'Geography',
  'History',
];

export const DEFAULT_CLASSES: ClassTemplate[] = [
  // Nigerian Secondary Classes
  {
    code: 'JSS1',
    name: 'Junior Secondary 1',
    term: 'First Term 2026',
    curriculum: 'nigeria',
    subjects: ['Mathematics', 'English Language', 'Basic Science', 'Civic Education', 'Computer Studies'],
  },
  {
    code: 'JSS2',
    name: 'Junior Secondary 2',
    term: 'First Term 2026',
    curriculum: 'nigeria',
    subjects: ['Mathematics', 'English Language', 'Basic Science', 'Civic Education', 'Computer Studies'],
  },
  {
    code: 'JSS3',
    name: 'Junior Secondary 3',
    term: 'First Term 2026',
    curriculum: 'nigeria',
    subjects: ['Mathematics', 'English Language', 'Basic Science', 'Civic Education', 'Computer Studies'],
  },
  {
    code: 'SS1',
    name: 'Senior Secondary 1',
    term: 'First Term 2026',
    curriculum: 'nigeria',
    subjects: ['Mathematics', 'English Language', 'Physics', 'Chemistry', 'Biology', 'Economics'],
  },
  {
    code: 'SS2',
    name: 'Senior Secondary 2',
    term: 'First Term 2026',
    curriculum: 'nigeria',
    subjects: ['Mathematics', 'English Language', 'Physics', 'Chemistry', 'Biology', 'Economics'],
  },
  {
    code: 'SS3',
    name: 'Senior Secondary 3',
    term: 'First Term 2026',
    curriculum: 'nigeria',
    subjects: ['Mathematics', 'English Language', 'Physics', 'Chemistry', 'Biology', 'Economics'],
  },

  // UK International Classes (Year 1 - Year 13)
  ...Array.from({ length: 13 }, (_, idx): ClassTemplate => {
    const yr = idx + 1;
    const stage =
      yr <= 2
        ? 'KS1 Primary'
        : yr <= 6
          ? 'KS2 Primary'
          : yr <= 9
            ? 'KS3 Secondary'
            : yr <= 11
              ? 'GCSE'
              : yr === 12
                ? 'Sixth Form / AS'
                : 'Sixth Form / A-Level';
    return {
      code: `YEAR${yr}`,
      name: `Year ${yr} (${stage})`,
      term: 'Autumn Term 2026',
      curriculum: 'uk',
      subjects:
        yr <= 6 ? UK_PRIMARY_SUBJECTS : yr <= 9 ? UK_KS3_SUBJECTS : UK_UPPER_SUBJECTS,
    };
  }),

  // Scotland SQA Secondary Classes (S3 - S6 including NAT5 & Higher)
  {
    code: 'S3',
    name: 'Scotland S3 (Broad General / Pre-NAT5)',
    term: 'Session 2026',
    curriculum: 'scotland',
    subjects: SCOTLAND_NAT5_HIGHER_SUBJECTS,
  },
  {
    code: 'S4',
    name: 'Scotland S4 (National 4 / NAT5)',
    term: 'Session 2026',
    curriculum: 'scotland',
    subjects: SCOTLAND_NAT5_HIGHER_SUBJECTS,
  },
  {
    code: 'S5',
    name: 'Scotland S5 (NAT5 / Higher)',
    term: 'Session 2026',
    curriculum: 'scotland',
    subjects: SCOTLAND_NAT5_HIGHER_SUBJECTS,
  },
  {
    code: 'S6',
    name: 'Scotland S6 (Higher / Advanced Higher)',
    term: 'Session 2026',
    curriculum: 'scotland',
    subjects: SCOTLAND_NAT5_HIGHER_SUBJECTS,
  },

  // US & Canada International Classes (Grade 1 - Grade 12)
  ...Array.from({ length: 12 }, (_, idx): ClassTemplate => {
    const gr = idx + 1;
    const stage =
      gr <= 5
        ? 'Elementary'
        : gr <= 8
          ? 'Middle School'
          : 'High School';
    return {
      code: `GRADE${gr}`,
      name: `Grade ${gr} (${stage})`,
      term: 'Fall Semester 2026',
      curriculum: 'us_canada',
      subjects:
        gr <= 5
          ? US_CA_ELEMENTARY_SUBJECTS
          : gr <= 8
            ? US_CA_MIDDLE_SUBJECTS
            : US_CA_HIGH_SUBJECTS,
    };
  }),

  // Dedicated Mock & External Exam Tracks
  {
    code: 'GCSE_MOCK',
    name: 'GCSE Mock Test Track',
    term: 'Mock Series 2026',
    curriculum: 'mock_exams',
    subjects: MOCK_EXAM_ALL_SUBJECTS,
  },
  {
    code: 'NAT5_MOCK',
    name: 'NAT5 Mock Test Track (SQA)',
    term: 'Mock Series 2026',
    curriculum: 'mock_exams',
    subjects: SCOTLAND_NAT5_HIGHER_SUBJECTS,
  },
  {
    code: 'EXAM_PREP',
    name: 'External & Other Exams Track (IGCSE / WAEC / SAT)',
    term: 'Exam Series 2026',
    curriculum: 'mock_exams',
    subjects: MOCK_EXAM_ALL_SUBJECTS,
  },
];

export function inferCurriculumFromClassCode(code: string): CurriculumRegion {
  const upper = code.trim().toUpperCase();
  if (upper.startsWith('YEAR')) return 'uk';
  if (upper === 'S3' || upper === 'S4' || upper === 'S5' || upper === 'S6' || upper.startsWith('S4_') || upper.startsWith('S5_')) {
    return 'scotland';
  }
  if (upper.startsWith('GRADE')) return 'us_canada';
  if (upper === 'GCSE_MOCK' || upper === 'NAT5_MOCK' || upper === 'EXAM_PREP' || upper.includes('MOCK')) {
    return 'mock_exams';
  }
  return 'nigeria';
}

export function getMergedClassCatalog(firestoreClasses: AcademicClass[]): AcademicClass[] {
  const map = new Map<string, AcademicClass>();
  for (const tmpl of DEFAULT_CLASSES) {
    map.set(tmpl.code, {
      code: tmpl.code,
      name: tmpl.name,
      term: tmpl.term,
      subjects: tmpl.subjects,
      isActive: true,
      createdBy: 'system',
    });
  }
  for (const cls of firestoreClasses) {
    if (cls.isActive) {
      map.set(cls.code, cls);
    }
  }
  const orderIndex = (code: string): number => {
    const idx = DEFAULT_CLASSES.findIndex((c) => c.code === code);
    return idx >= 0 ? idx : 999;
  };
  return Array.from(map.values()).sort((a, b) => {
    const oa = orderIndex(a.code);
    const ob = orderIndex(b.code);
    if (oa !== ob) return oa - ob;
    return a.code.localeCompare(b.code);
  });
}

export function groupClassesByCurriculum(classes: AcademicClass[]): Array<{
  id: CurriculumRegion;
  label: string;
  classes: AcademicClass[];
}> {
  const nigeria: AcademicClass[] = [];
  const uk: AcademicClass[] = [];
  const scotland: AcademicClass[] = [];
  const usCanada: AcademicClass[] = [];
  const mockExams: AcademicClass[] = [];
  for (const cls of classes) {
    const cur = inferCurriculumFromClassCode(cls.code);
    if (cur === 'uk') uk.push(cls);
    else if (cur === 'scotland') scotland.push(cls);
    else if (cur === 'us_canada') usCanada.push(cls);
    else if (cur === 'mock_exams') mockExams.push(cls);
    else nigeria.push(cls);
  }
  const groups: Array<{ id: CurriculumRegion; label: string; classes: AcademicClass[] }> = [];
  if (nigeria.length > 0) groups.push({ id: 'nigeria', label: 'Nigeria (JSS1–SS3)', classes: nigeria });
  if (uk.length > 0) groups.push({ id: 'uk', label: 'United Kingdom & GCSE (Year 1–13)', classes: uk });
  if (scotland.length > 0) groups.push({ id: 'scotland', label: 'Scotland SQA (S3–S6 · NAT5 & Higher)', classes: scotland });
  if (usCanada.length > 0) {
    groups.push({ id: 'us_canada', label: 'US & Canada (Grade 1–12)', classes: usCanada });
  }
  if (mockExams.length > 0) {
    groups.push({ id: 'mock_exams', label: 'Mock & External Exams (GCSE / NAT5 / Other)', classes: mockExams });
  }
  return groups;
}

export async function ensureClassDocumentExists(classCode: string, creatorUid: string): Promise<void> {
  const normalized = classCode.trim().toUpperCase();
  if (!normalized) return;
  const ref = doc(db, 'classes', normalized);
  const snap = await getDoc(ref);
  if (snap.exists()) return;

  const tmpl = DEFAULT_CLASSES.find((c) => c.code === normalized);
  const payload: Omit<AcademicClass, 'createdAt' | 'updatedAt'> & {
    createdAt: unknown;
    updatedAt: unknown;
  } = {
    code: normalized,
    name: tmpl?.name || normalized,
    term: tmpl?.term || 'First Term 2026',
    subjects: tmpl?.subjects || ['Mathematics', 'English Language', 'Science', 'General Studies'],
    isActive: true,
    createdBy: creatorUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(ref, payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `classes/${normalized}`);
  }
}

export async function seedDefaultClasses(
  adminUid: string,
  regionFilter: 'all' | CurriculumRegion = 'all'
): Promise<number> {
  const targets =
    regionFilter === 'all'
      ? DEFAULT_CLASSES
      : DEFAULT_CLASSES.filter((c) => c.curriculum === regionFilter);

  const snaps = await Promise.all(
    targets.map((cls) => getDoc(doc(db, 'classes', cls.code)))
  );

  const batch = writeBatch(db);
  let pending = 0;

  targets.forEach((cls, idx) => {
    if (snaps[idx]?.exists()) return;
    const ref = doc(db, 'classes', cls.code);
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
  });

  if (pending === 0) return 0;
  try {
    await batch.commit();
    return pending;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'classes');
    return 0;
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

3. Written Response: Explain why green plants carry out photosynthesis during daylight hours and state the primary energy source.
Marking Scheme: Chlorophyll in leaves absorbs sunlight (light energy) to convert carbon dioxide and water into glucose (food) and oxygen. Sunlight is the primary energy source. Award partial credit if student mentions light absorption or glucose production accurately.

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
