import React, { useEffect, useState } from 'react';
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  ArrowRight,
  BookOpenCheck,
  Eye,
  EyeOff,
  GraduationCap,
  ShieldCheck,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { db } from '../firebase';
import {
  AcademicClass,
  buildRosterId,
  PRIMARY_ADMIN_UID,
  sanitizeId,
  UserProfile,
  UserRole,
} from '../types';
import { fetchNameSessionToken, fetchWithTimeout, readApiJson } from '../utils/apiClient';
import { autoMarkStudentAttendance } from '../utils/attendance';
import { getMergedClassCatalog, groupClassesByCurriculum, seedDefaultClasses } from '../utils/schoolData';

interface LoginPortalProps {
  availableClasses: AcademicClass[];
  selectedPortal: UserRole;
  onSelectPortal: (role: UserRole) => void;
  onProfileCreated: (profile: UserProfile, sessionToken: string | null) => void;
  authError: string | null;
}

const PORTAL_DETAILS: Record<
  UserRole,
  {
    title: string;
    subtitle: string;
    icon: React.ComponentType<{ className?: string }>;
    highlights: string[];
  }
> = {
  student: {
    title: 'Student Examination Portal',
    subtitle: 'Enter your full name to access weekly assignments, monthly assessments, CBT exams, and your interactive whiteboard.',
    icon: GraduationCap,
    highlights: [
      'Name-only access supporting Nigeria (JSS1–SS3), UK (Year 1–13), Scotland SQA (S3–S6 NAT5), and US/Canada (Grade 1–12)',
      'Built-in interactive whiteboard with pencil colors, sizes, highlighter, shapes, and math grids',
      'GCSE Mock Tests, NAT5 Mock Tests, IGCSE/WAEC/SAT mocks, weekly assignments, and termly 70/30 CBT exams',
    ],
  },
  teacher: {
    title: 'Teacher Examination Workbench',
    subtitle: 'Log in immediately with your name to convert question photos, set marking schemes, monitor live sessions, and grade.',
    icon: BookOpenCheck,
    highlights: [
      'Create GCSE Mock Tests, NAT5 Mock Tests, IGCSE/A-Level/WAEC/SAT mocks, weekly assignments, monthly tests, and termly exams',
      'Snap or upload question paper pictures to auto-extract OBJ, Fill-in-the-Gap, and Written questions',
      'Balanced marking-scheme correlation grading, custom score overrides, and manual review',
    ],
  },
  admin: {
    title: 'School Administration Console',
    subtitle: 'Sign in with your administrator username and password to manage classes, student rosters, and master broadsheets.',
    icon: ShieldCheck,
    highlights: [
      'Create your own administrator username and password for secure school management',
      'Manage JSS1–SS3, UK Year 1–13, Scotland NAT5/Higher, US & Canada Grade 1–12, and Mock Exam tracks',
      'Inspect, edit, and print school-wide 70/30 academic broadsheets',
    ],
  },
};

export const LoginPortal: React.FC<LoginPortalProps> = ({
  availableClasses,
  selectedPortal,
  onSelectPortal,
  onProfileCreated,
  authError,
}) => {
  const [imageFailed, setImageFailed] = useState(false);
  const [studentName, setStudentName] = useState('');
  const [teacherName, setTeacherName] = useState('');
  const [classId, setClassId] = useState(availableClasses[4]?.code || 'SS2');
  const [setupError, setSetupError] = useState<string | null>(null);
  const [savingSetup, setSavingSetup] = useState(false);

  // Admin Username & Password State
  const [adminConfigured, setAdminConfigured] = useState<boolean | null>(null);
  const [adminUsername, setAdminUsername] = useState('');
  const [adminDisplayName, setAdminDisplayName] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');
  const [showAdminPassword, setShowAdminPassword] = useState(false);

  useEffect(() => {
    let active = true;
    const loadAdminStatus = async () => {
      try {
        const res = await fetchWithTimeout('/api/admin/auth/status', {}, 15_000);
        if (!res.ok) return;
        const data = await readApiJson<{ configured?: boolean }>(res);
        if (active) {
          setAdminConfigured(Boolean(data.configured));
        }
      } catch {
        if (active) setAdminConfigured(false);
      }
    };
    void loadAdminStatus();
    return () => {
      active = false;
    };
  }, []);

  const classOptions = getMergedClassCatalog(availableClasses);
  const classGroups = groupClassesByCurriculum(classOptions);

  const activeDetails = PORTAL_DETAILS[selectedPortal];
  const PortalIcon = activeDetails.icon;

  const handleStudentNameLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = studentName.trim();
    if (cleanName.replace(/[^a-zA-Z0-9]/g, '').length < 2) {
      setSetupError('Please enter your full name (at least 2 letters or characters).');
      return;
    }

    setSavingSetup(true);
    setSetupError(null);
    try {
      const normalizedKey = sanitizeId(cleanName.toLowerCase());
      const studentUid = sanitizeId(`stu_${normalizedKey}`);
      const selectedClass = classId || 'SS2';
      const userRef = doc(db, 'users', studentUid);
      const existingSnap = await getDoc(userRef);

      let profileData: UserProfile;
      if (existingSnap.exists()) {
        const prev = existingSnap.data() as Partial<UserProfile>;
        profileData = {
          uid: studentUid,
          email: typeof prev.email === 'string' ? prev.email : '',
          displayName: cleanName.slice(0, 100),
          role: 'student',
          classId: selectedClass || prev.classId || 'SS2',
          identifier: typeof prev.identifier === 'string' ? prev.identifier : '',
        };
        if (
          prev.displayName !== profileData.displayName ||
          prev.classId !== profileData.classId ||
          prev.role !== 'student' ||
          prev.uid !== studentUid
        ) {
          await updateDoc(userRef, {
            uid: studentUid,
            role: 'student',
            displayName: profileData.displayName,
            classId: profileData.classId,
            updatedAt: serverTimestamp(),
          });
        }
      } else {
        profileData = {
          uid: studentUid,
          email: '',
          displayName: cleanName.slice(0, 100),
          role: 'student',
          classId: selectedClass,
          identifier: '',
        };
        await setDoc(userRef, {
          ...profileData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      try {
        const classSnap = await getDoc(doc(db, 'classes', selectedClass));
        if (classSnap.exists()) {
          const rosterId = buildRosterId(selectedClass, `name_${normalizedKey}`);
          const rosterRef = doc(db, 'rosters', rosterId);
          const rosterSnap = await getDoc(rosterRef);
          if (rosterSnap.exists()) {
            await updateDoc(rosterRef, {
              fullName: profileData.displayName,
              classId: selectedClass,
              linkedUid: studentUid,
              updatedAt: serverTimestamp(),
            });
          } else {
            await setDoc(rosterRef, {
              admissionNo: '',
              fullName: profileData.displayName,
              classId: selectedClass,
              linkedUid: studentUid,
              isActive: true,
              createdBy: studentUid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        }
      } catch {
        // Non-blocking: student can still enter portal and take exams
      }

      await autoMarkStudentAttendance({
        studentUid: profileData.uid,
        studentName: profileData.displayName,
        classId: selectedClass,
        subject: 'General',
        topicTaught: 'Portal Check-in',
        autoSource: 'student_login',
      });

      const token = await fetchNameSessionToken({
        uid: profileData.uid,
        displayName: profileData.displayName,
        role: 'student',
      });
      onProfileCreated(profileData, token);
    } catch (err) {
      setSetupError(
        err instanceof Error ? err.message : 'Unable to sign in with your name. Please try again.'
      );
    } finally {
      setSavingSetup(false);
    }
  };

  const handleTeacherNameLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = teacherName.trim();
    if (cleanName.length < 2) {
      setSetupError('Please enter your name (at least 2 characters).');
      return;
    }

    setSavingSetup(true);
    setSetupError(null);
    try {
      const normalizedKey = sanitizeId(cleanName.toLowerCase());
      const teacherUid = sanitizeId(`tch_${normalizedKey}`);
      const userRef = doc(db, 'users', teacherUid);
      const existingSnap = await getDoc(userRef);

      let profileData: UserProfile;
      if (existingSnap.exists()) {
        const prev = existingSnap.data() as Partial<UserProfile>;
        profileData = {
          uid: teacherUid,
          email: typeof prev.email === 'string' ? prev.email : '',
          displayName: cleanName.slice(0, 100),
          role: 'teacher',
          classId: typeof prev.classId === 'string' ? prev.classId : '',
          identifier: typeof prev.identifier === 'string' ? prev.identifier : '',
        };
        if (
          prev.displayName !== profileData.displayName ||
          prev.role !== 'teacher' ||
          prev.uid !== teacherUid
        ) {
          await updateDoc(userRef, {
            uid: teacherUid,
            role: 'teacher',
            displayName: profileData.displayName,
            updatedAt: serverTimestamp(),
          });
        }
      } else {
        profileData = {
          uid: teacherUid,
          email: '',
          displayName: cleanName.slice(0, 100),
          role: 'teacher',
          classId: '',
          identifier: '',
        };
        await setDoc(userRef, {
          ...profileData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      const token = await fetchNameSessionToken({
        uid: profileData.uid,
        displayName: profileData.displayName,
        role: 'teacher',
      });
      onProfileCreated(profileData, token);
    } catch (err) {
      setSetupError(
        err instanceof Error ? err.message : 'Unable to enter teacher workbench. Please try again.'
      );
    } finally {
      setSavingSetup(false);
    }
  };

  const syncPrimaryAdminInFirestore = async (adminData: {
    uid: string;
    username: string;
    displayName: string;
  }): Promise<UserProfile> => {
    const adminUid = PRIMARY_ADMIN_UID;
    const userRef = doc(db, 'users', adminUid);
    const grantRef = doc(db, 'admins', adminUid);

    const [userSnap, grantSnap] = await Promise.all([getDoc(userRef), getDoc(grantRef)]);

    const profileData: UserProfile = {
      uid: adminUid,
      email: '',
      displayName: adminData.displayName.slice(0, 100) || 'Portal Administrator',
      role: 'admin',
      classId: '',
      identifier: adminData.username.slice(0, 40),
    };

    if (!userSnap.exists() && !grantSnap.exists()) {
      const batch = writeBatch(db);
      batch.set(userRef, {
        ...profileData,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(grantRef, {
        uid: adminUid,
        email: '',
        grantedBy: adminUid,
        createdAt: serverTimestamp(),
      });
      await batch.commit();
    } else if (userSnap.exists()) {
      const prev = userSnap.data() as UserProfile;
      if (prev.displayName !== profileData.displayName || prev.identifier !== profileData.identifier) {
        await updateDoc(userRef, {
          displayName: profileData.displayName,
          identifier: profileData.identifier,
          updatedAt: serverTimestamp(),
        });
      }
    }

    try {
      await seedDefaultClasses(adminUid);
    } catch {
      // Classes can still be initialized from AdminDashboard
    }

    return profileData;
  };

  const handleAdminCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUsername = adminUsername.trim();
    if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(cleanUsername)) {
      setSetupError(
        'Username must be 3–40 characters using letters, numbers, underscores, dots, or hyphens.'
      );
      return;
    }
    if (adminPassword.length < 6) {
      setSetupError('Password must be at least 6 characters long.');
      return;
    }
    if (adminPassword !== adminConfirmPassword) {
      setSetupError('Passwords do not match. Please re-enter the same password.');
      return;
    }

    setSavingSetup(true);
    setSetupError(null);
    try {
      const res = await fetchWithTimeout(
        '/api/admin/auth/register',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: cleanUsername,
            password: adminPassword,
            displayName: adminDisplayName.trim() || cleanUsername,
          }),
        },
        15_000
      );
      const data = await readApiJson<{
        token?: string;
        admin?: { uid: string; username: string; displayName: string };
      }>(res);
      if (!res.ok || !data.token || !data.admin) {
        if (res.status === 409) {
          setAdminConfigured(true);
        }
        setSetupError(data.error || 'Could not create administrator account.');
        return;
      }

      const profileData = await syncPrimaryAdminInFirestore(data.admin);
      setAdminConfigured(true);
      setAdminPassword('');
      setAdminConfirmPassword('');
      onProfileCreated(profileData, data.token);
    } catch (err) {
      setSetupError(
        err instanceof Error ? err.message : 'Unable to create administrator account.'
      );
    } finally {
      setSavingSetup(false);
    }
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUsername = adminUsername.trim();
    if (!cleanUsername || !adminPassword) {
      setSetupError('Please enter both your administrator username and password.');
      return;
    }

    setSavingSetup(true);
    setSetupError(null);
    try {
      const res = await fetchWithTimeout(
        '/api/admin/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: cleanUsername,
            password: adminPassword,
          }),
        },
        15_000
      );
      const data = await readApiJson<{
        token?: string;
        admin?: { uid: string; username: string; displayName: string };
      }>(res);
      if (!res.ok || !data.token || !data.admin) {
        if (res.status === 404) {
          setAdminConfigured(false);
        }
        setSetupError(data.error || 'Invalid administrator username or password.');
        return;
      }

      const profileData = await syncPrimaryAdminInFirestore(data.admin);
      setAdminPassword('');
      onProfileCreated(profileData, data.token);
    } catch (err) {
      setSetupError(
        err instanceof Error ? err.message : 'Unable to sign in to administrator console.'
      );
    } finally {
      setSavingSetup(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="w-full bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            Meridian CBT
          </span>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <button
              type="button"
              onClick={() => {
                onSelectPortal('student');
                setSetupError(null);
              }}
              className={`whitespace-nowrap shrink-0 transition-colors ${
                selectedPortal === 'student' ? 'text-blue-700 font-semibold' : 'hover:text-slate-900'
              }`}
            >
              Student Portal
            </button>
            <button
              type="button"
              onClick={() => {
                onSelectPortal('teacher');
                setSetupError(null);
              }}
              className={`whitespace-nowrap shrink-0 transition-colors ${
                selectedPortal === 'teacher' ? 'text-blue-700 font-semibold' : 'hover:text-slate-900'
              }`}
            >
              Teacher Portal
            </button>
            <button
              type="button"
              onClick={() => {
                onSelectPortal('admin');
                setSetupError(null);
              }}
              className={`whitespace-nowrap shrink-0 transition-colors ${
                selectedPortal === 'admin' ? 'text-blue-700 font-semibold' : 'hover:text-slate-900'
              }`}
            >
              Admin Console
            </button>
          </nav>
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => {
                onSelectPortal('admin');
                setSetupError(null);
              }}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Admin Login
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        {/* Left Column: Portal Selector & Auth Forms */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg mb-8 w-full sm:w-fit">
              {(['student', 'teacher', 'admin'] as UserRole[]).map((role) => (
                <button
                  key={role}
                  type="button"
                  onClick={() => {
                    onSelectPortal(role);
                    setSetupError(null);
                  }}
                  className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors capitalize whitespace-nowrap shrink-0 ${
                    selectedPortal === role
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {role} Login
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3 mb-3">
              <div className="w-10 h-10 rounded-lg bg-blue-50 text-blue-700 flex items-center justify-center shrink-0">
                <PortalIcon className="w-5 h-5" />
              </div>
              <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight">
                {activeDetails.title}
              </h1>
            </div>

            <p className="text-sm sm:text-base text-slate-600 leading-relaxed mb-6">
              {activeDetails.subtitle}
            </p>

            {(authError || setupError) && (
              <div className="mb-6 p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700">
                {setupError || authError}
              </div>
            )}

            {selectedPortal === 'student' && (
              <div className="space-y-6">
                <ul className="space-y-2.5 text-sm text-slate-700 border-t border-b border-slate-100 py-4">
                  {activeDetails.highlights.map((item) => (
                    <li key={item} className="flex items-start gap-2.5">
                      <UserCheck className="w-4 h-4 text-blue-700 mt-0.5 shrink-0" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>

                <form onSubmit={handleStudentNameLogin} className="space-y-4">
                  <div>
                    <label
                      htmlFor="student-name-input"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Student Full Name
                    </label>
                    <input
                      id="student-name-input"
                      type="text"
                      required
                      value={studentName}
                      onChange={(e) => setStudentName(e.target.value)}
                      placeholder="Enter your full name (e.g., Amina Yusuf)"
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="student-class-select"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Class
                    </label>
                    <select
                      id="student-class-select"
                      value={classId}
                      onChange={(e) => setClassId(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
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

                  <button
                    type="submit"
                    disabled={savingSetup}
                    className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <span>{savingSetup ? 'Entering Student Portal...' : 'Enter Student Portal'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </form>
              </div>
            )}

            {selectedPortal === 'teacher' && (
              <div className="space-y-6">
                <ul className="space-y-2.5 text-sm text-slate-700 border-t border-b border-slate-100 py-4">
                  {activeDetails.highlights.map((item) => (
                    <li key={item} className="flex items-start gap-2.5">
                      <UserCheck className="w-4 h-4 text-blue-700 mt-0.5 shrink-0" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>

                <form onSubmit={handleTeacherNameLogin} className="space-y-4">
                  <div>
                    <label
                      htmlFor="teacher-name-input"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Teacher Name
                    </label>
                    <input
                      id="teacher-name-input"
                      type="text"
                      required
                      value={teacherName}
                      onChange={(e) => setTeacherName(e.target.value)}
                      placeholder="Enter your name (e.g., Mr. David Okafor)"
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={savingSetup}
                    className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <span>
                      {savingSetup ? 'Opening Teacher Workbench...' : 'Enter Teacher Workbench'}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </form>
              </div>
            )}

            {selectedPortal === 'admin' && (
              <div className="space-y-6">
                <ul className="space-y-2.5 text-sm text-slate-700 border-t border-b border-slate-100 py-4">
                  {activeDetails.highlights.map((item) => (
                    <li key={item} className="flex items-start gap-2.5">
                      <UserCheck className="w-4 h-4 text-blue-700 mt-0.5 shrink-0" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>

                {adminConfigured === null ? (
                  <p className="text-sm text-slate-500">Checking administrator setup...</p>
                ) : !adminConfigured ? (
                  <form onSubmit={handleAdminCreateAccount} className="space-y-4">
                    <div className="p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900">
                      First-time setup: Create your administrator username and password to secure the School Administration Console.
                    </div>

                    <div>
                      <label
                        htmlFor="admin-create-name"
                        className="block text-xs font-medium text-slate-700 mb-1.5"
                      >
                        Administrator Name (Optional)
                      </label>
                      <input
                        id="admin-create-name"
                        type="text"
                        value={adminDisplayName}
                        onChange={(e) => setAdminDisplayName(e.target.value)}
                        placeholder="e.g., Principal Ajibola"
                        className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="admin-create-username"
                        className="block text-xs font-medium text-slate-700 mb-1.5"
                      >
                        Username
                      </label>
                      <input
                        id="admin-create-username"
                        type="text"
                        required
                        autoComplete="username"
                        value={adminUsername}
                        onChange={(e) => setAdminUsername(e.target.value)}
                        placeholder="Choose an admin username (e.g., school_admin)"
                        className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="admin-create-password"
                          className="block text-xs font-medium text-slate-700 mb-1.5"
                        >
                          Password (min 6 chars)
                        </label>
                        <div className="relative">
                          <input
                            id="admin-create-password"
                            type={showAdminPassword ? 'text' : 'password'}
                            required
                            minLength={6}
                            autoComplete="new-password"
                            value={adminPassword}
                            onChange={(e) => setAdminPassword(e.target.value)}
                            placeholder="Create password"
                            className="w-full px-3.5 py-2.5 pr-10 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                          />
                          <button
                            type="button"
                            onClick={() => setShowAdminPassword((v) => !v)}
                            aria-label={showAdminPassword ? 'Hide password' : 'Show password'}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                          >
                            {showAdminPassword ? (
                              <EyeOff className="w-4 h-4" />
                            ) : (
                              <Eye className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="admin-confirm-password"
                          className="block text-xs font-medium text-slate-700 mb-1.5"
                        >
                          Confirm Password
                        </label>
                        <input
                          id="admin-confirm-password"
                          type={showAdminPassword ? 'text' : 'password'}
                          required
                          minLength={6}
                          autoComplete="new-password"
                          value={adminConfirmPassword}
                          onChange={(e) => setAdminConfirmPassword(e.target.value)}
                          placeholder="Confirm password"
                          className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={savingSetup}
                      className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <UserPlus className="w-4 h-4" />
                      <span>
                        {savingSetup
                          ? 'Creating Admin Account...'
                          : 'Create Admin Account & Enter Console'}
                      </span>
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleAdminLogin} className="space-y-4">
                    <div>
                      <label
                        htmlFor="admin-login-username"
                        className="block text-xs font-medium text-slate-700 mb-1.5"
                      >
                        Administrator Username
                      </label>
                      <input
                        id="admin-login-username"
                        type="text"
                        required
                        autoComplete="username"
                        value={adminUsername}
                        onChange={(e) => setAdminUsername(e.target.value)}
                        placeholder="Enter your admin username"
                        className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="admin-login-password"
                        className="block text-xs font-medium text-slate-700 mb-1.5"
                      >
                        Password
                      </label>
                      <div className="relative">
                        <input
                          id="admin-login-password"
                          type={showAdminPassword ? 'text' : 'password'}
                          required
                          autoComplete="current-password"
                          value={adminPassword}
                          onChange={(e) => setAdminPassword(e.target.value)}
                          placeholder="Enter your password"
                          className="w-full px-3.5 py-2.5 pr-10 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                        <button
                          type="button"
                          onClick={() => setShowAdminPassword((v) => !v)}
                          aria-label={showAdminPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        >
                          {showAdminPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={savingSetup}
                      className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <span>{savingSetup ? 'Signing In...' : 'Sign In to Admin Console'}</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>

          <div className="mt-8 pt-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 tabular-nums">
            <span>Grading Standard: 70 Exam · 30 Test</span>
            <span>Total: 100 Marks</span>
          </div>
        </section>

        {/* Right Column: Editorial Architectural Visual */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="relative flex-1 min-h-[320px] lg:min-h-[480px] bg-slate-900">
            {!imageFailed ? (
              <img
                src="/src/assets/images/cbt_portal_campus_1795419286419.jpg"
                alt="University examination hall and sunlit study courtyard"
                referrerPolicy="no-referrer"
                onError={() => setImageFailed(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center p-8 text-slate-300 bg-slate-900">
                <GraduationCap className="w-12 h-12 mb-3 text-blue-400" />
                <p className="font-display text-lg font-semibold text-white">Meridian Examination Hall</p>
                <p className="text-xs text-slate-400 mt-1">Structured Computer-Based Assessment & Broadsheets</p>
              </div>
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/30 to-transparent flex flex-col justify-end p-8">
              <p className="text-xs font-medium text-blue-300 mb-1.5">
                Unified Academic Assessment
              </p>
              <h2 className="font-display text-xl sm:text-2xl font-bold text-white leading-snug max-w-md">
                From uploaded question paper to automatic class broadsheet in minutes.
              </h2>
              <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-slate-200 tabular-nums">
                <span>Exam Weight: 70 Marks</span>
                <span aria-hidden="true">·</span>
                <span>Test Weight: 30 Marks</span>
                <span aria-hidden="true">·</span>
                <span>Instant Result Printing</span>
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
};
