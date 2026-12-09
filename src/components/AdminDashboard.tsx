import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  BookOpenCheck,
  CalendarCheck2,
  Download,
  FileSpreadsheet,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Plus,
  Printer,
  Save,
  School,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import { db } from '../firebase';
import {
  AcademicClass,
  BroadsheetEntry,
  buildRosterId,
  computeGrade,
  CurriculumRegion,
  Exam,
  ExamAttempt,
  ExamSession,
  getAssessmentTypeLabel,
  RosterStudent,
  roundScore,
  sanitizeId,
  UserProfile,
} from '../types';
import { ApiTokenGetter, apiFetchWithAuth, readApiJson } from '../utils/apiClient';
import {
  DEFAULT_CLASSES,
  downloadBroadsheetCsv,
  ensureClassDocumentExists,
  formatTimestamp,
  getMergedClassCatalog,
  groupClassesByCurriculum,
  seedDefaultClasses,
} from '../utils/schoolData';
import { AttendancePanel } from './AttendancePanel';

interface AdminDashboardProps {
  profile: UserProfile;
  availableClasses: AcademicClass[];
  getApiToken: ApiTokenGetter;
  onCredentialsUpdated: (updatedProfile: UserProfile, nextToken: string) => void;
  onSignOut: () => Promise<void>;
  onSwitchWorkspace: (mode: 'admin' | 'teacher' | 'student') => void;
}

type AdminTab = 'overview' | 'classes' | 'users' | 'broadsheets' | 'attendance' | 'account';

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  profile,
  availableClasses,
  getApiToken,
  onCredentialsUpdated,
  onSignOut,
  onSwitchWorkspace,
}) => {
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [students, setStudents] = useState<UserProfile[]>([]);
  const [teachers, setTeachers] = useState<UserProfile[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [attempts, setAttempts] = useState<ExamAttempt[]>([]);
  const [examSessions, setExamSessions] = useState<ExamSession[]>([]);
  const [broadsheets, setBroadsheets] = useState<BroadsheetEntry[]>([]);
  const [rosters, setRosters] = useState<RosterStudent[]>([]);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);

  // Create Class State
  const [newClassCode, setNewClassCode] = useState('');
  const [newClassName, setNewClassName] = useState('');
  const [newClassTerm, setNewClassTerm] = useState('First Term 2026');
  const [newClassSubjects, setNewClassSubjects] = useState(
    'Mathematics, English Language, Sciences'
  );

  // Roster Add State
  const [rosterClassId, setRosterClassId] = useState('SS2');
  const [rosterName, setRosterName] = useState('');

  // Master Broadsheet Filters & Edits
  const [bsClassId, setBsClassId] = useState('SS2');
  const [bsSubject, setBsSubject] = useState('Mathematics');
  const [testEdits, setTestEdits] = useState<Record<string, string>>({});
  const [examEdits, setExamEdits] = useState<Record<string, string>>({});

  // Admin Account Update State
  const [currentPassword, setCurrentPassword] = useState('');
  const [nextUsername, setNextUsername] = useState(profile.identifier || '');
  const [nextDisplayName, setNextDisplayName] = useState(profile.displayName || '');
  const [nextPassword, setNextPassword] = useState('');
  const [confirmNextPassword, setConfirmNextPassword] = useState('');
  const [savingCredentials, setSavingCredentials] = useState(false);

  useEffect(() => {
    setNextUsername(profile.identifier || '');
    setNextDisplayName(profile.displayName || '');
  }, [profile.identifier, profile.displayName]);

  useEffect(() => {
    const unsubStudents = onSnapshot(
      query(collection(db, 'users'), where('role', '==', 'student'), where('email', '==', '')),
      (snap) => setStudents(snap.docs.map((d) => d.data() as UserProfile)),
      (err) => console.error('Failed to sync students:', err)
    );

    const unsubTeachers = onSnapshot(
      query(collection(db, 'users'), where('role', '==', 'teacher'), where('email', '==', '')),
      (snap) => setTeachers(snap.docs.map((d) => d.data() as UserProfile)),
      (err) => console.error('Failed to sync teachers:', err)
    );

    const unsubExams = onSnapshot(
      query(collection(db, 'exams'), where('status', 'in', ['draft', 'published', 'closed'])),
      (snap) => setExams(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Exam, 'id'>) }))),
      (err) => console.error('Failed to sync exams:', err)
    );

    const unsubAttempts = onSnapshot(
      query(collection(db, 'attempts'), where('status', '==', 'submitted')),
      (snap) =>
        setAttempts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExamAttempt, 'id'>) }))),
      (err) => console.error('Failed to sync attempts:', err)
    );

    const unsubBroadsheets = onSnapshot(
      query(collection(db, 'broadsheets'), where('grade', 'in', ['A', 'B', 'C', 'D', 'E', 'F'])),
      (snap) =>
        setBroadsheets(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BroadsheetEntry, 'id'>) }))
        ),
      (err) => console.error('Failed to sync broadsheets:', err)
    );

    const unsubRosters = onSnapshot(
      query(collection(db, 'rosters'), where('isActive', '==', true)),
      (snap) =>
        setRosters(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<RosterStudent, 'id'>) }))
        ),
      (err) => console.error('Failed to sync rosters:', err)
    );

    const unsubSessions = onSnapshot(
      query(
        collection(db, 'examSessions'),
        where('status', 'in', ['in_progress', 'submitted', 'closed_by_teacher'])
      ),
      (snap) =>
        setExamSessions(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExamSession, 'id'>) }))
        ),
      (err) => console.error('Failed to sync exam sessions:', err)
    );

    return () => {
      unsubStudents();
      unsubTeachers();
      unsubExams();
      unsubAttempts();
      unsubBroadsheets();
      unsubRosters();
      unsubSessions();
    };
  }, []);

  const users = useMemo(() => {
    return [...teachers, ...students].sort((a, b) =>
      a.displayName.localeCompare(b.displayName)
    );
  }, [teachers, students]);

  const classList = useMemo(
    () => getMergedClassCatalog(availableClasses),
    [availableClasses]
  );

  const classGroups = useMemo(
    () => groupClassesByCurriculum(classList),
    [classList]
  );

  const selectedClassSubjects = useMemo(() => {
    const found = classList.find((c) => c.code === bsClassId);
    return found?.subjects || ['Mathematics', 'English Language'];
  }, [classList, bsClassId]);

  const filteredBroadsheets = useMemo(() => {
    return broadsheets
      .filter((b) => b.classId === bsClassId && b.subject === bsSubject)
      .sort((a, b) => b.totalScore - a.totalScore);
  }, [broadsheets, bsClassId, bsSubject]);

  const handleSeedClassesRegion = async (region: 'all' | CurriculumRegion) => {
    setErrorNotice(null);
    const added = await seedDefaultClasses(profile.uid, region);
    const label =
      region === 'uk'
        ? 'UK International (Year 1–12)'
        : region === 'us_canada'
          ? 'US & Canada (Grade 1–12)'
          : region === 'nigeria'
            ? 'JSS1–SS3'
            : 'All Local & International (JSS1–SS3, UK Year 1–12, US/Canada Grade 1–12)';
    setStatusNotice(
      added > 0
        ? `Initialized ${added} class(es) for ${label}.`
        : `${label} classes are already configured.`
    );
  };

  const handleCreateClass = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorNotice(null);
    const code = sanitizeId(newClassCode.toUpperCase());
    if (code.length < 2 || !newClassName.trim()) return;
    const subjects = newClassSubjects
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20);
    if (subjects.length === 0) return;

    try {
      await setDoc(doc(db, 'classes', code), {
        code,
        name: newClassName.trim().slice(0, 80),
        term: newClassTerm.trim().slice(0, 60) || 'First Term 2026',
        subjects,
        isActive: true,
        createdBy: profile.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setNewClassCode('');
      setNewClassName('');
      setStatusNotice(`Created class ${code}.`);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : `Could not create class ${code}.`);
    }
  };

  const handleAddRosterStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorNotice(null);
    const cleanName = rosterName.trim();
    if (!cleanName) return;
    const normalizedKey = sanitizeId(cleanName.toLowerCase());
    const id = buildRosterId(rosterClassId, `name_${normalizedKey}`);
    try {
      await ensureClassDocumentExists(rosterClassId, profile.uid);
      await setDoc(doc(db, 'rosters', id), {
        admissionNo: '',
        fullName: cleanName.slice(0, 100),
        classId: rosterClassId,
        linkedUid: sanitizeId(`stu_${normalizedKey}`),
        isActive: true,
        createdBy: profile.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setRosterName('');
      setStatusNotice(`Enrolled ${cleanName} in ${rosterClassId}.`);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : `Could not enroll ${cleanName}.`);
    }
  };

  const handleSaveAdminTestEdits = async () => {
    const testKeys = Object.keys(testEdits);
    const examKeys = Object.keys(examEdits);
    if (testKeys.length === 0 && examKeys.length === 0) return;
    setErrorNotice(null);

    try {
      const batch = writeBatch(db);
      for (const entry of filteredBroadsheets) {
        const hasTestEdit = testEdits[entry.id] !== undefined;
        const hasExamEdit = examEdits[entry.id] !== undefined;
        if (!hasTestEdit && !hasExamEdit) continue;

        const testVal = hasTestEdit
          ? Math.max(0, Math.min(30, roundScore(Number(testEdits[entry.id]) || 0)))
          : entry.testScore;
        const examVal = hasExamEdit
          ? Math.max(0, Math.min(70, roundScore(Number(examEdits[entry.id]) || 0)))
          : entry.examScore;
        const total = roundScore(examVal + testVal);

        batch.update(doc(db, 'broadsheets', entry.id), {
          examScore: examVal,
          testScore: testVal,
          totalScore: total,
          grade: computeGrade(total),
          updatedBy: profile.uid,
          updatedAt: serverTimestamp(),
        });

        if (hasExamEdit && entry.lastAttemptId) {
          const attSnap = await getDoc(doc(db, 'attempts', entry.lastAttemptId));
          if (attSnap.exists()) {
            batch.update(doc(db, 'attempts', entry.lastAttemptId), {
              examScore: examVal,
              updatedBy: profile.uid,
            });
          }
        }
      }
      await batch.commit();
      setTestEdits({});
      setExamEdits({});
      setStatusNotice('Saved master broadsheet exam & test scores.');
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Unable to save broadsheet scores.');
    }
  };

  const handleUpdateCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorNotice(null);
    setStatusNotice(null);

    if (!currentPassword) {
      setErrorNotice('Enter your current password to confirm changes.');
      return;
    }
    if (nextPassword && nextPassword.length < 6) {
      setErrorNotice('New password must be at least 6 characters long.');
      return;
    }
    if (nextPassword && nextPassword !== confirmNextPassword) {
      setErrorNotice('New password and confirmation do not match.');
      return;
    }

    setSavingCredentials(true);
    try {
      const res = await apiFetchWithAuth(
        '/api/admin/auth/change-credentials',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            currentPassword,
            newUsername: nextUsername.trim(),
            newDisplayName: nextDisplayName.trim(),
            newPassword: nextPassword,
          }),
        },
        getApiToken,
        20_000
      );
      const data = await readApiJson<{
        token?: string;
        admin?: { uid: string; username: string; displayName: string };
      }>(res);
      if (!res.ok || !data.token || !data.admin) {
        setErrorNotice(data.error || 'Could not update administrator credentials.');
        return;
      }

      const updatedProfile: UserProfile = {
        ...profile,
        displayName: data.admin.displayName,
        identifier: data.admin.username,
      };
      try {
        await updateDoc(doc(db, 'users', profile.uid), {
          displayName: updatedProfile.displayName,
          identifier: updatedProfile.identifier,
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Non-blocking profile display sync
      }

      onCredentialsUpdated(updatedProfile, data.token);
      setCurrentPassword('');
      setNextPassword('');
      setConfirmNextPassword('');
      setStatusNotice('Updated administrator username and password credentials.');
    } catch (err) {
      setErrorNotice(
        err instanceof Error ? err.message : 'Unable to update administrator credentials.'
      );
    } finally {
      setSavingCredentials(false);
    }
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
            <p className="text-xs text-slate-500 mt-1">Administrator Console</p>
          </div>

          <nav className="space-y-1">
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'overview'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <LayoutDashboard className="w-4 h-4 shrink-0" />
              <span>School Overview</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('classes')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'classes'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <School className="w-4 h-4 shrink-0" />
              <span>Classes & Subjects</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('users')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'users'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <Users className="w-4 h-4 shrink-0" />
              <span>Users & Rosters ({users.length})</span>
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
              <span>Master Broadsheets</span>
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

            <button
              type="button"
              onClick={() => setActiveTab('account')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                activeTab === 'account'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <KeyRound className="w-4 h-4 shrink-0" />
              <span>Admin Credentials</span>
            </button>
          </nav>

          <div className="mt-6 pt-5 border-t border-slate-100 space-y-1.5">
            <p className="px-3.5 text-[11px] font-semibold text-slate-400">Portal Switcher</p>
            <button
              type="button"
              onClick={() => onSwitchWorkspace('teacher')}
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg whitespace-nowrap"
            >
              <BookOpenCheck className="w-4 h-4 text-blue-700 shrink-0" />
              <span>Open Teacher Workbench</span>
            </button>
            <button
              type="button"
              onClick={() => onSwitchWorkspace('student')}
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg whitespace-nowrap"
            >
              <GraduationCap className="w-4 h-4 text-blue-700 shrink-0" />
              <span>Open Student Portal</span>
            </button>
          </div>
        </div>

        <div className="pt-4 border-t border-slate-100">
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

      {/* Main Viewport */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="no-print bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 min-w-0">
            <ShieldCheck className="w-4 h-4 text-blue-700 shrink-0" />
            <span className="text-sm font-semibold text-slate-900 truncate">
              {profile.displayName}
            </span>
            <span className="text-xs text-slate-400" aria-hidden="true">
              ·
            </span>
            <span className="text-xs font-mono text-slate-600 truncate">
              {profile.identifier ? `@${profile.identifier}` : 'Administrator'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onSwitchWorkspace('teacher')}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap"
            >
              Teacher View
            </button>
            <button
              type="button"
              onClick={() => onSwitchWorkspace('student')}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap"
            >
              Student View
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="md:hidden px-3 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 rounded-lg whitespace-nowrap"
            >
              Sign Out
            </button>
          </div>
        </header>

        {/* Mobile Nav */}
        <div className="no-print md:hidden bg-white border-b border-slate-200 px-4 py-2 flex gap-2 overflow-x-auto">
          {(
            [
              ['overview', 'Overview'],
              ['classes', 'Classes'],
              ['users', 'Users & Rosters'],
              ['broadsheets', 'Broadsheets'],
              ['attendance', 'Attendance'],
              ['account', 'Credentials'],
            ] as Array<[AdminTab, string]>
          ).map(([tab, label]) => (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveTab(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap ${
                activeTab === tab
                  ? 'bg-blue-50 text-blue-700 font-semibold'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <main className="flex-1 p-6 sm:p-8 max-w-6xl w-full mx-auto space-y-6">
          {statusNotice && (
            <div className="no-print p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs sm:text-sm text-blue-800 flex items-center justify-between gap-4">
              <span>{statusNotice}</span>
              <button
                type="button"
                onClick={() => setStatusNotice(null)}
                className="text-xs font-semibold hover:underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {errorNotice && (
            <div className="no-print p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700 flex items-center justify-between gap-4">
              <span>{errorNotice}</span>
              <button
                type="button"
                onClick={() => setErrorNotice(null)}
                className="text-xs font-semibold hover:underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {activeTab === 'overview' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">
                    School Examination Administration
                  </h1>
                  <p className="text-sm text-slate-600 mt-1">
                    Monitor CBT examinations, class rosters, and 70/30 broadsheets across all classes.
                  </p>
                </div>
                {availableClasses.length < 30 && (
                  <button
                    type="button"
                    onClick={() => void handleSeedClassesRegion('all')}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                    Initialize Local & International Classes
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 tabular-nums">
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Active Classes</p>
                  <p className="font-mono text-2xl font-bold text-slate-900 mt-1">
                    {availableClasses.length}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Teachers & Students</p>
                  <p className="font-mono text-2xl font-bold text-slate-900 mt-1">{users.length}</p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Scheduled Assessments</p>
                  <p className="font-mono text-2xl font-bold text-blue-700 mt-1">{exams.length}</p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Submitted Attempts</p>
                  <p className="font-mono text-2xl font-bold text-emerald-700 mt-1">
                    {attempts.length}
                  </p>
                </div>
              </div>

              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200">
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    Recent CBT Submissions (Exams, Monthly & Weekly)
                  </h2>
                </div>
                {attempts.length === 0 ? (
                  <div className="p-8 text-sm text-slate-500">
                    No student CBT submissions recorded yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="py-3 px-5">Student</th>
                          <th className="py-3 px-4">Class</th>
                          <th className="py-3 px-4">Subject & Type</th>
                          <th className="py-3 px-4 text-right">Points</th>
                          <th className="py-3 px-4 text-right">Score</th>
                          <th className="py-3 px-5 text-right">Date</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 tabular-nums">
                        {attempts.slice(0, 15).map((att) => (
                          <tr key={att.id}>
                            <td className="py-3 px-5 font-medium text-slate-900">
                              {att.studentName}
                            </td>
                            <td className="py-3 px-4 font-mono text-xs text-slate-700">
                              {att.classId}
                            </td>
                            <td className="py-3 px-4 text-slate-700">
                              <span>{att.subject}</span>
                              <span className="text-xs text-slate-400 ml-1.5">
                                · {getAssessmentTypeLabel(att.assessmentType)}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-right font-mono text-slate-600">
                              {att.correctCount}/{att.totalQuestions}
                            </td>
                            <td className="py-3 px-4 text-right font-mono font-semibold text-blue-700">
                              {att.examScore.toFixed(1)}/{att.maxMarks || 70}
                            </td>
                            <td className="py-3 px-5 text-right text-xs text-slate-500">
                              {formatTimestamp(att.submittedAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          {activeTab === 'classes' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">
                    Academic Classes & Curricula
                  </h1>
                  <p className="text-sm text-slate-600 mt-1">
                    Configure Nigeria (JSS1–SS3), UK &amp; GCSE (Year 1–13), Scotland SQA (S3–S6 NAT5/Higher), US/Canada (Grade 1–12), and Mock Exam tracks.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSeedClassesRegion('nigeria')}
                    className="px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                  >
                    Seed JSS1–SS3
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSeedClassesRegion('uk')}
                    className="px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                  >
                    Seed UK &amp; GCSE
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSeedClassesRegion('scotland')}
                    className="px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                  >
                    Seed Scotland NAT5
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSeedClassesRegion('us_canada')}
                    className="px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                  >
                    Seed US/Canada
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSeedClassesRegion('mock_exams')}
                    className="px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
                  >
                    Seed Mock Tracks
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSeedClassesRegion('all')}
                    className="px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap shrink-0"
                  >
                    Seed All ({DEFAULT_CLASSES.length})
                  </button>
                </div>
              </div>

              <form
                onSubmit={handleCreateClass}
                className="bg-white border border-slate-200 rounded-xl p-6 grid grid-cols-1 sm:grid-cols-12 gap-4 items-end"
              >
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Class Code
                  </label>
                  <input
                    type="text"
                    required
                    value={newClassCode}
                    onChange={(e) => setNewClassCode(e.target.value)}
                    placeholder="e.g. SS2A"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Class Name
                  </label>
                  <input
                    type="text"
                    required
                    value={newClassName}
                    onChange={(e) => setNewClassName(e.target.value)}
                    placeholder="Senior Secondary 2A"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">Term</label>
                  <input
                    type="text"
                    value={newClassTerm}
                    onChange={(e) => setNewClassTerm(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Subjects (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={newClassSubjects}
                    onChange={(e) => setNewClassSubjects(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="submit"
                    className="w-full px-4 py-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap"
                  >
                    Add Class
                  </button>
                </div>
              </form>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="py-3.5 px-5">Code</th>
                      <th className="py-3.5 px-4">Class Name</th>
                      <th className="py-3.5 px-4">Subjects</th>
                      <th className="py-3.5 px-5 text-right">Remove</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {availableClasses.map((cls) => (
                      <tr key={cls.code}>
                        <td className="py-3.5 px-5 font-mono font-semibold text-slate-900">
                          {cls.code}
                        </td>
                        <td className="py-3.5 px-4 text-slate-800">{cls.name}</td>
                        <td className="py-3.5 px-4 text-xs text-slate-600">
                          {cls.subjects.join(' · ')}
                        </td>
                        <td className="py-3.5 px-5 text-right">
                          <button
                            type="button"
                            onClick={() => deleteDoc(doc(db, 'classes', cls.code))}
                            className="p-1.5 text-slate-400 hover:text-red-600 rounded-lg"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeTab === 'users' && (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">
                  Users, Teachers & Class Rosters
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Students and teachers sign in directly by name without approval waits or registration numbers. Review active portal users and enroll students into classes below.
                </p>
              </div>

              {/* Registered Users Table */}
              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200">
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    Active Teachers & Students ({users.length})
                  </h2>
                </div>
                {users.length === 0 ? (
                  <div className="p-8 text-sm text-slate-500">
                    No teachers or students have signed in yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="py-3 px-5">Name</th>
                          <th className="py-3 px-4">Class / Portal</th>
                          <th className="py-3 px-5 text-right">Role</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {users.map((u) => (
                          <tr key={u.uid}>
                            <td className="py-3 px-5">
                              <p className="font-medium text-slate-900">{u.displayName}</p>
                            </td>
                            <td className="py-3 px-4 font-mono text-xs text-slate-600">
                              {u.classId ? u.classId : 'Name-only portal'}
                            </td>
                            <td className="py-3 px-5 text-right">
                              <span
                                className={`inline-block px-2.5 py-1 text-xs font-semibold rounded-md capitalize ${
                                  u.role === 'teacher'
                                    ? 'bg-blue-50 text-blue-700'
                                    : 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {u.role}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Enroll Class Roster Student */}
              <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Class Enrollment Roster ({rosters.length} Students)
                </h2>
                <form onSubmit={handleAddRosterStudent} className="flex flex-wrap gap-3 items-end">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Class</label>
                    <select
                      value={rosterClassId}
                      onChange={(e) => setRosterClassId(e.target.value)}
                      className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    >
                      {classGroups.map((group) => (
                        <optgroup key={group.id} label={group.label}>
                          {group.classes.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.code} — {c.name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                  <div className="flex-1 min-w-[180px]">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Student Name
                    </label>
                    <input
                      type="text"
                      required
                      value={rosterName}
                      onChange={(e) => setRosterName(e.target.value)}
                      placeholder="Full Name"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-4 py-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap"
                  >
                    Enroll Student
                  </button>
                </form>
              </section>
            </div>
          )}

          {activeTab === 'broadsheets' && (
            <div className="space-y-6">
              <div className="no-print flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">
                    School Master Broadsheets
                  </h1>
                  <p className="text-sm text-slate-600 mt-1">
                    Audit and print official 70 Exam + 30 Test class broadsheets across every class and subject.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => downloadBroadsheetCsv(bsClassId, bsSubject, filteredBroadsheets)}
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
                    Print Master Sheet
                  </button>
                  <button
                    type="button"
                    disabled={Object.keys(testEdits).length === 0 && Object.keys(examEdits).length === 0}
                    onClick={handleSaveAdminTestEdits}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Save Changes
                  </button>
                </div>
              </div>

              <div className="no-print bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-500 mb-1">Class</label>
                  <select
                    value={bsClassId}
                    onChange={(e) => {
                      const code = e.target.value;
                      setBsClassId(code);
                      const cls = classList.find((c) => c.code === code);
                      if (cls?.subjects[0]) setBsSubject(cls.subjects[0]);
                      setTestEdits({});
                      setExamEdits({});
                    }}
                    className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {classGroups.map((group) => (
                      <optgroup key={group.id} label={group.label}>
                        {group.classes.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.code} — {c.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-500 mb-1">Subject</label>
                  <select
                    value={bsSubject}
                    onChange={(e) => {
                      setBsSubject(e.target.value);
                      setTestEdits({});
                      setExamEdits({});
                    }}
                    className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {selectedClassSubjects.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="print-sheet bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900">
                      Master Broadsheet: {bsClassId} · {bsSubject}
                    </h2>
                    <p className="text-xs text-slate-500">
                      Test Score (30 Marks) + CBT Exam Score (70 Marks) = Total (100 Marks)
                    </p>
                  </div>
                  <span className="font-mono text-xs text-slate-600 tabular-nums">
                    {filteredBroadsheets.length} Record(s)
                  </span>
                </div>

                {filteredBroadsheets.length === 0 ? (
                  <div className="p-10 text-center text-sm text-slate-500">
                    No broadsheet entries recorded for {bsClassId} {bsSubject} yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="py-3 px-4">Pos.</th>
                          <th className="py-3 px-4">Student Name</th>
                          <th className="py-3 px-4 text-right">Test (/30)</th>
                          <th className="py-3 px-4 text-right">Exam (/70)</th>
                          <th className="py-3 px-4 text-right">Total (/100)</th>
                          <th className="py-3 px-4 text-center">Grade</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 tabular-nums">
                        {filteredBroadsheets.map((row, idx) => {
                          const testVal =
                            testEdits[row.id] !== undefined
                              ? testEdits[row.id]
                              : String(row.testScore);
                          const examVal =
                            examEdits[row.id] !== undefined
                              ? examEdits[row.id]
                              : String(row.examScore);
                          const numTest =
                            testEdits[row.id] !== undefined
                              ? Math.max(
                                  0,
                                  Math.min(30, roundScore(Number(testEdits[row.id]) || 0))
                                )
                              : row.testScore;
                          const numExam =
                            examEdits[row.id] !== undefined
                              ? Math.max(
                                  0,
                                  Math.min(70, roundScore(Number(examEdits[row.id]) || 0))
                                )
                              : row.examScore;
                          const total = roundScore(numExam + numTest);
                          return (
                            <tr key={row.id}>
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
                                  value={testVal}
                                  onChange={(e) =>
                                    setTestEdits((prev) => ({
                                      ...prev,
                                      [row.id]: e.target.value,
                                    }))
                                  }
                                  aria-label={`Test score out of 30 for ${row.studentName}`}
                                  className="no-print w-20 px-2.5 py-1 text-right font-mono text-sm border border-slate-300 rounded-md"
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
                                  value={examVal}
                                  onChange={(e) =>
                                    setExamEdits((prev) => ({
                                      ...prev,
                                      [row.id]: e.target.value,
                                    }))
                                  }
                                  aria-label={`Exam score out of 70 for ${row.studentName}`}
                                  className="no-print w-20 px-2.5 py-1 text-right font-mono text-sm border border-slate-300 rounded-md"
                                />
                                <span className="hidden print-only font-mono">
                                  {row.examScore.toFixed(1)}
                                </span>
                              </td>
                              <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">
                                {total.toFixed(1)}
                              </td>
                              <td className="py-3 px-4 text-center font-mono font-bold text-blue-700">
                                {computeGrade(total)}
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

          {activeTab === 'account' && (
            <div className="space-y-6 max-w-2xl">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">
                  Administrator Credentials
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Update your administrator display name, username, or password. Changes take effect immediately for future sign-ins.
                </p>
              </div>

              <form
                onSubmit={handleUpdateCredentials}
                className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
              >
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Administrator Display Name
                  </label>
                  <input
                    type="text"
                    required
                    value={nextDisplayName}
                    onChange={(e) => setNextDisplayName(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Username
                  </label>
                  <input
                    type="text"
                    required
                    value={nextUsername}
                    onChange={(e) => setNextUsername(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      New Password (leave blank to keep current)
                    </label>
                    <input
                      type="password"
                      minLength={6}
                      autoComplete="new-password"
                      value={nextPassword}
                      onChange={(e) => setNextPassword(e.target.value)}
                      placeholder="New password"
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Confirm New Password
                    </label>
                    <input
                      type="password"
                      minLength={6}
                      autoComplete="new-password"
                      value={confirmNextPassword}
                      onChange={(e) => setConfirmNextPassword(e.target.value)}
                      placeholder="Confirm new password"
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-100">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Current Password (required to save changes)
                  </label>
                  <input
                    type="password"
                    required
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Enter current password"
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
                  />
                </div>

                <button
                  type="submit"
                  disabled={savingCredentials}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
                >
                  <Save className="w-4 h-4" />
                  <span>{savingCredentials ? 'Saving Credentials...' : 'Update Credentials'}</span>
                </button>
              </form>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};
