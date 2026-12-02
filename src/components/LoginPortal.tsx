import React, { useState } from 'react';
import { User } from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { ArrowRight, BookOpenCheck, GraduationCap, ShieldCheck, UserCheck } from 'lucide-react';
import { fetchNameSessionToken } from '../App';
import { db } from '../firebase';
import {
  AcademicClass,
  BOOTSTRAP_ADMIN_EMAIL,
  buildRosterId,
  sanitizeId,
  UserProfile,
  UserRole,
} from '../types';
import { DEFAULT_CLASSES } from '../utils/schoolData';

interface LoginPortalProps {
  firebaseUser: User | null;
  availableClasses: AcademicClass[];
  selectedPortal: UserRole;
  onSelectPortal: (role: UserRole) => void;
  onGoogleSignIn: (targetRole: UserRole) => Promise<void>;
  onSignOut: () => Promise<void>;
  onProfileCreated: (profile: UserProfile, sessionToken: string | null) => void;
  authError: string | null;
  signingIn: boolean;
}

const PORTAL_DETAILS: Record<
  UserRole,
  {
    title: string;
    subtitle: string;
    actionLabel: string;
    icon: React.ComponentType<{ className?: string }>;
    highlights: string[];
  }
> = {
  student: {
    title: 'Student Examination Portal',
    subtitle: 'Enter your full name to access scheduled CBT exams, auto-graded 70-mark results, and printable term slips.',
    actionLabel: 'Enter Student Portal',
    icon: GraduationCap,
    highlights: [
      'Log in immediately using your name only — no exam or registration number required',
      'Timed OBJ and Fill-in-the-Gap CBT runner with auto-submission at 00:00',
      'Combined 70 Exam + 30 Test printable result slips and grade trends',
    ],
  },
  teacher: {
    title: 'Teacher Examination Workbench',
    subtitle: 'Log in immediately with your name to upload questions, monitor live exams, and record 30% test scores.',
    actionLabel: 'Enter Teacher Workbench',
    icon: BookOpenCheck,
    highlights: [
      'Direct name-only teacher access — no admin approval or linked account required',
      'Upload TXT, CSV, JSON, PDF, or paper images to auto-convert into CBT exams',
      'Live exam monitoring, manual closure controls, and 70/30 broadsheets with AI grading',
    ],
  },
  admin: {
    title: 'School Administration Console',
    subtitle: 'Manage school classes, review registered staff and students, and audit master academic broadsheets.',
    actionLabel: 'Continue as Administrator',
    icon: ShieldCheck,
    highlights: [
      'Configure school classes (JSS1–SS3) and subject allocations',
      'Manage student class rosters and review portal users',
      'Inspect and print school-wide 70/30 academic broadsheets',
    ],
  },
};

export const LoginPortal: React.FC<LoginPortalProps> = ({
  firebaseUser,
  availableClasses,
  selectedPortal,
  onSelectPortal,
  onGoogleSignIn,
  onSignOut,
  onProfileCreated,
  authError,
  signingIn,
}) => {
  const [imageFailed, setImageFailed] = useState(false);
  const [studentName, setStudentName] = useState('');
  const [teacherName, setTeacherName] = useState('');
  const [classId, setClassId] = useState(availableClasses[4]?.code || 'SS2');
  const [setupError, setSetupError] = useState<string | null>(null);
  const [savingSetup, setSavingSetup] = useState(false);

  const classOptions =
    availableClasses.length > 0
      ? availableClasses.map((c) => ({ code: c.code, name: c.name }))
      : DEFAULT_CLASSES.map((c) => ({ code: c.code, name: c.name }));

  const activeDetails = PORTAL_DETAILS[selectedPortal];
  const PortalIcon = activeDetails.icon;

  const isBootstrapAdmin =
    firebaseUser?.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase() &&
    firebaseUser.emailVerified;

  const handleStudentNameLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = studentName.trim();
    if (cleanName.length < 2) {
      setSetupError('Please enter your full name (at least 2 characters).');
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
        const prev = existingSnap.data() as UserProfile;
        profileData = {
          ...prev,
          displayName: cleanName.slice(0, 100),
          classId: selectedClass || prev.classId || 'SS2',
        };
        await updateDoc(userRef, {
          displayName: profileData.displayName,
          classId: profileData.classId,
          updatedAt: serverTimestamp(),
        });
      } else {
        profileData = {
          uid: studentUid,
          email: '',
          displayName: cleanName.slice(0, 100),
          role: 'student',
          classId: selectedClass,
          identifier: '',
        };

        const classSnap = await getDoc(doc(db, 'classes', selectedClass));
        if (classSnap.exists()) {
          const rosterId = buildRosterId(selectedClass, `name_${normalizedKey}`);
          const rosterRef = doc(db, 'rosters', rosterId);
          const rosterSnap = await getDoc(rosterRef);

          const batch = writeBatch(db);
          batch.set(userRef, {
            ...profileData,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          if (rosterSnap.exists()) {
            batch.update(rosterRef, {
              fullName: profileData.displayName,
              classId: selectedClass,
              linkedUid: studentUid,
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.set(rosterRef, {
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
          await batch.commit();
        } else {
          await setDoc(userRef, {
            ...profileData,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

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
        const prev = existingSnap.data() as UserProfile;
        profileData = {
          ...prev,
          displayName: cleanName.slice(0, 100),
        };
        if (prev.displayName !== profileData.displayName) {
          await updateDoc(userRef, {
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

  const handleBootstrapAdminEntry = async () => {
    if (!firebaseUser || !isBootstrapAdmin) return;
    setSavingSetup(true);
    setSetupError(null);
    try {
      const profileData: UserProfile = {
        uid: firebaseUser.uid,
        email: firebaseUser.email || BOOTSTRAP_ADMIN_EMAIL,
        displayName: (firebaseUser.displayName || 'Portal Administrator').slice(0, 100),
        role: 'admin',
        classId: '',
        identifier: 'ADM-001',
      };
      await setDoc(doc(db, 'users', firebaseUser.uid), {
        ...profileData,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      onProfileCreated(profileData, null);
    } catch (err) {
      setSetupError(err instanceof Error ? err.message : 'Unable to initialize administrator profile.');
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
            {firebaseUser ? (
              <button
                type="button"
                onClick={onSignOut}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Sign Out
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onSelectPortal('admin')}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Admin Login
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        {/* Left Column: Portal Selector & Direct Name-Only Login */}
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
                {authError || setupError}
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
                      {classOptions.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.code} — {c.name}
                        </option>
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
                {!firebaseUser ? (
                  <>
                    <ul className="space-y-2.5 text-sm text-slate-700 border-t border-b border-slate-100 py-4">
                      {activeDetails.highlights.map((item) => (
                        <li key={item} className="flex items-start gap-2.5">
                          <UserCheck className="w-4 h-4 text-blue-700 mt-0.5 shrink-0" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>

                    <button
                      type="button"
                      onClick={() => onGoogleSignIn('admin')}
                      disabled={signingIn}
                      className="w-full inline-flex items-center justify-center gap-3 px-5 py-3 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <span>
                        {signingIn
                          ? 'Connecting with Google...'
                          : `Sign in with Google — ${activeDetails.actionLabel}`}
                      </span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </>
                ) : (
                  <div className="border-t border-slate-100 pt-6 space-y-4">
                    <div className="flex items-center justify-between gap-4 text-xs text-slate-500">
                      <span>Signed in as {firebaseUser.email}</span>
                      <button
                        type="button"
                        onClick={onSignOut}
                        className="text-blue-700 hover:underline font-medium whitespace-nowrap shrink-0"
                      >
                        Switch Account
                      </button>
                    </div>

                    {isBootstrapAdmin ? (
                      <div className="space-y-4">
                        <p className="text-sm text-slate-700">
                          Your verified administrator email is recognized. Initialize your Admin Console profile to manage classes and master broadsheets.
                        </p>
                        <button
                          type="button"
                          onClick={handleBootstrapAdminEntry}
                          disabled={savingSetup}
                          className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors"
                        >
                          {savingSetup ? 'Initializing Admin Console...' : 'Enter Admin Console'}
                        </button>
                      </div>
                    ) : (
                      <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-800">
                        Administrator access requires an authorized admin account ({BOOTSTRAP_ADMIN_EMAIL} or an account granted admin privileges by an existing administrator).
                      </div>
                    )}
                  </div>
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
