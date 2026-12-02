/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { signOut } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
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
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { AcademicClass, UserProfile, UserRole } from './types';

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
  const [authReady, setAuthReady] = useState(false);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [availableClasses, setAvailableClasses] = useState<AcademicClass[]>([]);
  const [selectedPortal, setSelectedPortal] = useState<UserRole>('student');
  const [adminWorkspaceMode, setAdminWorkspaceMode] = useState<UserRole>('admin');
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    const initSession = async () => {
      if (auth.currentUser) {
        try {
          await signOut(auth);
        } catch {
          // Ignore legacy auth cleanup errors
        }
      }

      const saved = readStoredNameSession();
      if (!saved) {
        if (active) setAuthReady(true);
        return;
      }

      if (active) setLoadingProfile(true);
      try {
        const userRef = doc(db, 'users', saved.uid);
        const snap = await getDoc(userRef);
        if (!active) return;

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
          if (active) setProfile(restored);
        }
        const freshToken = await fetchNameSessionToken(saved);
        if (active) setSessionToken(freshToken);
      } catch (err) {
        writeStoredNameSession(null);
        if (active) {
          setProfile(null);
          setSessionToken(null);
          setAuthError(
            err instanceof Error
              ? `Could not restore your session: ${err.message}`
              : 'Could not restore your session. Please sign in again.'
          );
        }
      } finally {
        if (active) {
          setLoadingProfile(false);
          setAuthReady(true);
        }
      }
    };

    void initSession();
    return () => {
      active = false;
    };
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

  // Listen to live profile updates for the active portal user
  useEffect(() => {
    const activeUid = profile?.uid;
    if (!authReady || !activeUid) return;
    const unsub = onSnapshot(
      doc(db, 'users', activeUid),
      (snap) => {
        if (snap.exists()) {
          setProfile(snap.data() as UserProfile);
        }
      },
      () => {
        // Ignore transient listener errors during sign-out transitions
      }
    );
    return () => unsub();
  }, [authReady, profile?.uid]);

  const handlePortalLoginSuccess = useCallback(
    (loggedInProfile: UserProfile, issuedToken: string | null) => {
      setAuthError(null);
      if (loggedInProfile.role === 'student' || loggedInProfile.role === 'teacher') {
        writeStoredNameSession({
          uid: loggedInProfile.uid,
          displayName: loggedInProfile.displayName,
          role: loggedInProfile.role,
          classId: loggedInProfile.classId || '',
        });
      } else {
        writeStoredNameSession(null);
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

  const handleAdminCredentialsUpdated = useCallback(
    (updatedProfile: UserProfile, nextToken: string) => {
      setSessionToken(nextToken);
      setProfile(updatedProfile);
    },
    []
  );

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
        availableClasses={availableClasses}
        selectedPortal={selectedPortal}
        onSelectPortal={setSelectedPortal}
        onProfileCreated={handlePortalLoginSuccess}
        authError={authError}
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
          getApiToken={getApiToken}
          onSignOut={handleSignOut}
          onSwitchToAdmin={() => setAdminWorkspaceMode('admin')}
        />
      );
    }
    return (
      <AdminDashboard
        profile={profile}
        availableClasses={availableClasses}
        getApiToken={getApiToken}
        onCredentialsUpdated={handleAdminCredentialsUpdated}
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

  return <StudentDashboard profile={profile} getApiToken={getApiToken} onSignOut={handleSignOut} />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}
