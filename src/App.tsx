/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { AdminDashboard } from './components/AdminDashboard';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginPortal } from './components/LoginPortal';
import { StudentDashboard } from './components/StudentDashboard';
import { TeacherDashboard } from './components/TeacherDashboard';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from './firebase';
import {
  AcademicClass,
  BOOTSTRAP_ADMIN_EMAIL,
  UserProfile,
  UserRole,
} from './types';
import { seedDefaultClasses } from './utils/schoolData';

const NAME_SESSION_STORAGE_KEY = 'meridian_name_session_v1';

interface StoredNameIdentity {
  uid: string;
  displayName: string;
  role: 'student' | 'teacher';
  classId: string;
}

export async function fetchNameSessionToken(identity: {
  uid: string;
  displayName: string;
  role: 'student' | 'teacher';
}): Promise<string | null> {
  try {
    const res = await fetch('/api/auth/name-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uid: identity.uid,
        displayName: identity.displayName,
        role: identity.role,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { token?: string };
    return typeof data.token === 'string' ? data.token : null;
  } catch {
    return null;
  }
}

function readStoredNameSession(): StoredNameIdentity | null {
  try {
    const raw = window.sessionStorage.getItem(NAME_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredNameIdentity>;
    if (
      typeof parsed.uid === 'string' &&
      parsed.uid.length > 0 &&
      typeof parsed.displayName === 'string' &&
      parsed.displayName.length > 0 &&
      (parsed.role === 'student' || parsed.role === 'teacher')
    ) {
      return {
        uid: parsed.uid,
        displayName: parsed.displayName,
        role: parsed.role,
        classId: typeof parsed.classId === 'string' ? parsed.classId : '',
      };
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

function writeStoredNameSession(identity: StoredNameIdentity | null) {
  try {
    if (!identity) {
      window.sessionStorage.removeItem(NAME_SESSION_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(NAME_SESSION_STORAGE_KEY, JSON.stringify(identity));
    }
  } catch {
    // Ignore storage write errors
  }
}

function AppContent() {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [availableClasses, setAvailableClasses] = useState<AcademicClass[]>([]);
  const [selectedPortal, setSelectedPortal] = useState<UserRole>('student');
  const [adminWorkspaceMode, setAdminWorkspaceMode] = useState<UserRole>('admin');
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      setAuthError(null);

      if (!user) {
        // Restore any active name-only student/teacher session if no Google admin is signed in
        const saved = readStoredNameSession();
        if (saved) {
          setLoadingProfile(true);
          try {
            const userRef = doc(db, 'users', saved.uid);
            const snap = await getDoc(userRef);
            if (snap.exists()) {
              setProfile(snap.data() as UserProfile);
            } else {
              const restored: UserProfile = {
                uid: saved.uid,
                email: '',
                displayName: saved.displayName,
                role: saved.role,
                classId: saved.classId || '',
                identifier: '',
              };
              await setDoc(userRef, {
                ...restored,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
              setProfile(restored);
            }
            const freshToken = await fetchNameSessionToken(saved);
            setSessionToken(freshToken);
          } catch (err) {
            handleFirestoreError(err, OperationType.GET, `users/${saved.uid}`);
          } finally {
            setLoadingProfile(false);
            setAuthReady(true);
          }
          return;
        }

        setProfile(null);
        setSessionToken(null);
        setAuthReady(true);
        return;
      }

      // Google-authenticated user (Admin Console)
      setLoadingProfile(true);
      try {
        const userRef = doc(db, 'users', user.uid);
        const snap = await getDoc(userRef);

        if (snap.exists()) {
          const loaded = snap.data() as UserProfile;
          setProfile(loaded);

          if (loaded.role === 'admin') {
            const clsSnap = await getDocs(collection(db, 'classes'));
            if (clsSnap.empty) {
              await seedDefaultClasses(user.uid);
            }
          }
        } else if (
          user.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase() &&
          user.emailVerified
        ) {
          const adminProfile: UserProfile = {
            uid: user.uid,
            email: user.email,
            displayName: user.displayName || 'Portal Administrator',
            role: 'admin',
            classId: '',
            identifier: 'ADM-001',
          };
          await setDoc(userRef, {
            ...adminProfile,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          const clsSnap = await getDocs(collection(db, 'classes'));
          if (clsSnap.empty) {
            await seedDefaultClasses(user.uid);
          }
          setProfile(adminProfile);
        } else {
          setProfile(null);
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `users/${user.uid}`);
      } finally {
        setLoadingProfile(false);
        setAuthReady(true);
      }
    });

    return () => unsubAuth();
  }, []);

  // Subscribe to active classes for LoginPortal class dropdown and all dashboards
  useEffect(() => {
    const classesQuery = query(collection(db, 'classes'), where('isActive', '==', true));
    const unsub = onSnapshot(
      classesQuery,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as AcademicClass);
        list.sort((a, b) => a.code.localeCompare(b.code));
        setAvailableClasses(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'classes')
    );
    return () => unsub();
  }, []);

  // Listen to live profile updates for active user (Google Admin or Name-Only Session)
  useEffect(() => {
    const activeUid = firebaseUser?.uid || profile?.uid;
    if (!authReady || !activeUid) return;
    const unsub = onSnapshot(
      doc(db, 'users', activeUid),
      (snap) => {
        if (snap.exists()) {
          setProfile(snap.data() as UserProfile);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `users/${activeUid}`)
    );
    return () => unsub();
  }, [authReady, firebaseUser?.uid, profile?.uid]);

  const handleGoogleSignIn = async (targetRole: UserRole) => {
    setSelectedPortal(targetRole);
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
      setAdminWorkspaceMode('admin');
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Google Sign-In was cancelled or failed.'
      );
    } finally {
      setSigningIn(false);
    }
  };

  const handleNameLoginSuccess = useCallback(
    (loggedInProfile: UserProfile, issuedToken: string | null) => {
      if (loggedInProfile.role === 'student' || loggedInProfile.role === 'teacher') {
        writeStoredNameSession({
          uid: loggedInProfile.uid,
          displayName: loggedInProfile.displayName,
          role: loggedInProfile.role,
          classId: loggedInProfile.classId || '',
        });
      }
      setSessionToken(issuedToken);
      setProfile(loggedInProfile);
      setAdminWorkspaceMode(loggedInProfile.role);
    },
    []
  );

  const handleSignOut = async () => {
    writeStoredNameSession(null);
    setSessionToken(null);
    setProfile(null);
    setAdminWorkspaceMode('admin');
    if (auth.currentUser) {
      await signOut(auth);
    }
  };

  const getApiToken = useCallback(async (): Promise<string | null> => {
    if (auth.currentUser) {
      return await auth.currentUser.getIdToken();
    }
    if (sessionToken) {
      return sessionToken;
    }
    if (profile && (profile.role === 'teacher' || profile.role === 'student')) {
      const refreshed = await fetchNameSessionToken({
        uid: profile.uid,
        displayName: profile.displayName,
        role: profile.role,
      });
      if (refreshed) {
        setSessionToken(refreshed);
      }
      return refreshed;
    }
    return null;
  }, [sessionToken, profile]);

  if (!authReady || loadingProfile) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <p className="font-display text-lg font-bold text-slate-900">Meridian CBT</p>
          <p className="text-sm text-slate-500">Connecting to examination portal...</p>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <LoginPortal
        firebaseUser={firebaseUser}
        availableClasses={availableClasses}
        selectedPortal={selectedPortal}
        onSelectPortal={setSelectedPortal}
        onGoogleSignIn={handleGoogleSignIn}
        onSignOut={handleSignOut}
        onProfileCreated={handleNameLoginSuccess}
        authError={authError}
        signingIn={signingIn}
      />
    );
  }

  if (profile.role === 'admin') {
    if (adminWorkspaceMode === 'teacher') {
      return (
        <TeacherDashboard
          profile={profile}
          availableClasses={availableClasses}
          getApiToken={getApiToken}
          onSignOut={handleSignOut}
          onSwitchToAdmin={() => setAdminWorkspaceMode('admin')}
        />
      );
    }
    if (adminWorkspaceMode === 'student') {
      return (
        <StudentDashboard
          profile={{ ...profile, classId: profile.classId || 'SS2' }}
          onSignOut={handleSignOut}
          onSwitchToAdmin={() => setAdminWorkspaceMode('admin')}
        />
      );
    }
    return (
      <AdminDashboard
        profile={profile}
        availableClasses={availableClasses}
        onSignOut={handleSignOut}
        onSwitchWorkspace={(mode) => setAdminWorkspaceMode(mode)}
      />
    );
  }

  if (profile.role === 'teacher') {
    return (
      <TeacherDashboard
        profile={profile}
        availableClasses={availableClasses}
        getApiToken={getApiToken}
        onSignOut={handleSignOut}
      />
    );
  }

  return <StudentDashboard profile={profile} onSignOut={handleSignOut} />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}
