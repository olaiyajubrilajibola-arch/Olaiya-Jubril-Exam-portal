/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import { Eye, EyeOff, Lock } from 'lucide-react';
import { AdminDashboard } from './components/AdminDashboard';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginPortal } from './components/LoginPortal';
import { StudentDashboard } from './components/StudentDashboard';
import { TeacherDashboard } from './components/TeacherDashboard';
import { auth, db } from './firebase';
import { AcademicClass, sanitizeId, UserProfile, UserRole } from './types';
import {
  fetchNameSessionToken,
  fetchNameSessionTokenResult,
  fetchWithTimeout,
  isSessionTokenExpiringSoon,
  readApiJson,
} from './utils/apiClient';

export { fetchNameSessionToken };

function normalizeUserProfile(
  raw: Partial<UserProfile> | undefined,
  fallback: { uid: string; displayName?: string; role?: UserRole; classId?: string }
): UserProfile {
  const role: UserRole =
    raw?.role === 'admin' || raw?.role === 'teacher' || raw?.role === 'student'
      ? raw.role
      : fallback.role || 'student';
  const uid =
    typeof raw?.uid === 'string' && raw.uid.trim().length >= 3
      ? raw.uid.trim()
      : fallback.uid;
  const displayName = (
    (typeof raw?.displayName === 'string' ? raw.displayName : '') ||
    fallback.displayName ||
    'Portal User'
  )
    .trim()
    .slice(0, 100);
  return {
    uid,
    email: typeof raw?.email === 'string' ? raw.email : '',
    displayName: displayName || 'Portal User',
    role,
    classId: typeof raw?.classId === 'string' ? raw.classId : fallback.classId || '',
    identifier: typeof raw?.identifier === 'string' ? raw.identifier : '',
    ...(typeof raw?.inviteCode === 'string' ? { inviteCode: raw.inviteCode } : {}),
  };
}

const NAME_SESSION_STORAGE_KEY = 'meridian_name_session_v1';

interface StoredNameIdentity {
  uid: string;
  displayName: string;
  role: 'student' | 'teacher';
  classId: string;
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
  const sessionTokenRef = useRef<string | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [availableClasses, setAvailableClasses] = useState<AcademicClass[]>([]);
  const [selectedPortal, setSelectedPortal] = useState<UserRole>('student');
  const [adminWorkspaceMode, setAdminWorkspaceMode] = useState<UserRole>('admin');
  const [authError, setAuthError] = useState<string | null>(null);

  // Non-destructive inline Admin re-auth prompt if an Admin's server session restarts/expires
  const [showAdminReauthModal, setShowAdminReauthModal] = useState(false);
  const [reauthUsername, setReauthUsername] = useState('');
  const [reauthPassword, setReauthPassword] = useState('');
  const [showReauthPassword, setShowReauthPassword] = useState(false);
  const [reauthError, setReauthError] = useState<string | null>(null);
  const [reauthSubmitting, setReauthSubmitting] = useState(false);
  const adminReauthResolverRef = useRef<((token: string | null) => void) | null>(null);
  const nameSessionInFlightRef = useRef<Promise<{ token: string | null; error?: string }> | null>(
    null
  );

  const updateSessionToken = useCallback((nextToken: string | null) => {
    sessionTokenRef.current = nextToken;
    setSessionToken(nextToken);
  }, []);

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
          setProfile(
            normalizeUserProfile(snap.data() as Partial<UserProfile>, {
              uid: saved.uid,
              displayName: saved.displayName,
              role: saved.role,
              classId: saved.classId,
            })
          );
        } else {
          const restored: UserProfile = normalizeUserProfile(undefined, {
            uid: saved.uid,
            displayName: saved.displayName,
            role: saved.role,
            classId: saved.classId,
          });
          await setDoc(userRef, {
            ...restored,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          if (active) setProfile(restored);
        }
        const tokenRes = await fetchNameSessionTokenResult(saved);
        if (active && tokenRes.token) updateSessionToken(tokenRes.token);
      } catch (err) {
        writeStoredNameSession(null);
        if (active) {
          setProfile(null);
          updateSessionToken(null);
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
  }, [updateSessionToken]);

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
      (err) => {
        console.error('Failed to sync classes catalog:', err);
      }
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
          setProfile((prev) =>
            normalizeUserProfile(snap.data() as Partial<UserProfile>, {
              uid: snap.id,
              displayName: prev?.displayName,
              role: prev?.role,
              classId: prev?.classId,
            })
          );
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
      updateSessionToken(issuedToken);
      setProfile(loggedInProfile);
      setAdminWorkspaceMode(loggedInProfile.role);
    },
    [updateSessionToken]
  );

  const handleSignOut = async () => {
    writeStoredNameSession(null);
    updateSessionToken(null);
    setProfile(null);
    setAdminWorkspaceMode('admin');
    if (adminReauthResolverRef.current) {
      adminReauthResolverRef.current(null);
      adminReauthResolverRef.current = null;
    }
    setShowAdminReauthModal(false);
    if (auth.currentUser) {
      await signOut(auth);
    }
  };

  const promptAdminReauth = useCallback((): Promise<string | null> => {
    if (adminReauthResolverRef.current) {
      return new Promise((resolve) => {
        const prev = adminReauthResolverRef.current;
        adminReauthResolverRef.current = (token) => {
          prev?.(token);
          resolve(token);
        };
      });
    }
    setReauthUsername(profile?.identifier || '');
    setReauthPassword('');
    setReauthError(null);
    setShowAdminReauthModal(true);
    return new Promise((resolve) => {
      adminReauthResolverRef.current = resolve;
    });
  }, [profile?.identifier]);

  const getApiToken = useCallback(
    async (forceRefresh = false): Promise<string | null> => {
      const current = sessionTokenRef.current ?? sessionToken;
      if (!forceRefresh && current && !isSessionTokenExpiringSoon(current)) {
        return current;
      }
      if (profile && (profile.role === 'teacher' || profile.role === 'student')) {
        const safeUid = sanitizeId(profile.uid || `${profile.role === 'teacher' ? 'tch' : 'stu'}_${profile.displayName}`);
        const safeName = (profile.displayName || 'Portal User').trim().slice(0, 100) || 'Portal User';
        if (!nameSessionInFlightRef.current) {
          nameSessionInFlightRef.current = fetchNameSessionTokenResult({
            uid: safeUid,
            displayName: safeName,
            role: profile.role,
          }).finally(() => {
            nameSessionInFlightRef.current = null;
          });
        }
        const result = await nameSessionInFlightRef.current;
        if (result.token) {
          updateSessionToken(result.token);
          return result.token;
        }
        throw new Error(
          result.error || 'Unable to verify your portal session. Please check your connection and try again.'
        );
      }
      if (profile && profile.role === 'admin') {
        if (!forceRefresh && current) {
          try {
            const res = await fetchWithTimeout(
              '/api/admin/auth/me',
              { headers: { Authorization: `Bearer ${current}` } },
              10_000
            );
            if (res.ok) return current;
          } catch {
            // Fall through to inline re-auth prompt
          }
        }
        const token = await promptAdminReauth();
        if (!token) {
          throw new Error(
            'Administrator session verification was canceled. Try again and confirm your administrator password to continue.'
          );
        }
        return token;
      }
      return null;
    },
    [sessionToken, profile, updateSessionToken, promptAdminReauth]
  );

  const handleAdminCredentialsUpdated = useCallback(
    (updatedProfile: UserProfile, nextToken: string) => {
      updateSessionToken(nextToken);
      setProfile(updatedProfile);
    },
    [updateSessionToken]
  );

  const handleSubmitAdminReauth = async (e: React.FormEvent) => {
    e.preventDefault();
    setReauthError(null);
    if (!reauthUsername.trim() || !reauthPassword) {
      setReauthError('Enter your administrator username and password.');
      return;
    }

    setReauthSubmitting(true);
    try {
      const res = await fetchWithTimeout(
        '/api/admin/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: reauthUsername.trim(),
            password: reauthPassword,
          }),
        },
        15_000
      );
      const data = await readApiJson<{
        token?: string;
        admin?: { username?: string; displayName?: string };
      }>(res);
      if (!res.ok || !data.token) {
        setReauthError(data.error || 'Invalid administrator username or password.');
        setReauthSubmitting(false);
        return;
      }

      updateSessionToken(data.token);
      if (data.admin?.username || data.admin?.displayName) {
        setProfile((prev) =>
          prev
            ? {
                ...prev,
                identifier: data.admin?.username || prev.identifier,
                displayName: data.admin?.displayName || prev.displayName,
              }
            : prev
        );
      }
      setShowAdminReauthModal(false);
      setReauthPassword('');
      const resolver = adminReauthResolverRef.current;
      adminReauthResolverRef.current = null;
      resolver?.(data.token);
    } catch (err) {
      setReauthError(
        err instanceof Error ? err.message : 'Unable to verify administrator credentials.'
      );
    } finally {
      setReauthSubmitting(false);
    }
  };

  const handleCancelAdminReauth = () => {
    setShowAdminReauthModal(false);
    setReauthPassword('');
    const resolver = adminReauthResolverRef.current;
    adminReauthResolverRef.current = null;
    resolver?.(null);
  };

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

  const renderDashboard = () => {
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
  };

  return (
    <>
      {renderDashboard()}

      {showAdminReauthModal && (
        <div className="fixed inset-0 bg-slate-950/50 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitAdminReauth}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4 shadow-lg"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-700 flex items-center justify-center shrink-0">
                <Lock className="w-4 h-4" />
              </div>
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  Confirm Administrator Session
                </h3>
                <p className="text-xs text-slate-500">
                  Re-enter your password to refresh your session without losing your work.
                </p>
              </div>
            </div>

            {reauthError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
                {reauthError}
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Administrator Username
                </label>
                <input
                  type="text"
                  required
                  value={reauthUsername}
                  onChange={(e) => setReauthUsername(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Password
                </label>
                <div className="relative">
                  <input
                    type={showReauthPassword ? 'text' : 'password'}
                    required
                    value={reauthPassword}
                    onChange={(e) => setReauthPassword(e.target.value)}
                    className="w-full pl-3 pr-10 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowReauthPassword((prev) => !prev)}
                    aria-label={showReauthPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showReauthPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={reauthSubmitting}
                onClick={handleCancelAdminReauth}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={reauthSubmitting}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0"
              >
                {reauthSubmitting ? 'Verifying...' : 'Resume Session'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}
