import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

interface FirebaseConfig {
  apiKey?: string;
}

function loadFirebaseApiKey(): string {
  try {
    const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, 'utf-8');
      const parsed = JSON.parse(raw) as FirebaseConfig;
      return parsed.apiKey ?? '';
    }
  } catch (err) {
    console.error('Failed to load firebase-applet-config.json:', err);
  }
  return '';
}

const FIREBASE_WEB_API_KEY = loadFirebaseApiKey();
void FIREBASE_WEB_API_KEY;
const NAME_SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const NAME_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const ADMIN_DATA_DIR = path.resolve(__dirname, '.data');
const ADMIN_CREDENTIAL_FILE = path.join(ADMIN_DATA_DIR, 'admin-account.json');
const ADMIN_LOGIN_WINDOW_MS = 5 * 60 * 1000;
const ADMIN_LOGIN_MAX_ATTEMPTS = 12;
const adminLoginAttempts = new Map<string, { count: number; resetAt: number }>();

interface NameSessionPayload {
  uid: string;
  displayName: string;
  role: 'student' | 'teacher';
  exp: number;
}

interface AdminSessionPayload {
  uid: string;
  username: string;
  displayName: string;
  role: 'admin';
  exp: number;
}

interface StoredAdminCredential {
  uid: string;
  username: string;
  displayName: string;
  salt: string;
  passwordHash: string;
  createdAt: string;
  updatedAt: string;
}

function getEnvAdminOverride(): { username: string; password: string } | null {
  const username = (process.env.ADMIN_USERNAME || '').trim();
  const password = process.env.ADMIN_PASSWORD || '';
  if (username.length >= 3 && password.length >= 1) {
    return { username: username.toLowerCase(), password };
  }
  return null;
}

function readStoredAdminCredential(): StoredAdminCredential | null {
  try {
    if (!fs.existsSync(ADMIN_CREDENTIAL_FILE)) return null;
    const raw = fs.readFileSync(ADMIN_CREDENTIAL_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StoredAdminCredential>;
    if (
      typeof parsed.uid === 'string' &&
      typeof parsed.username === 'string' &&
      typeof parsed.displayName === 'string' &&
      typeof parsed.salt === 'string' &&
      typeof parsed.passwordHash === 'string'
    ) {
      return parsed as StoredAdminCredential;
    }
  } catch (err) {
    console.error('Failed to read admin credential file:', err);
  }
  return null;
}

function writeStoredAdminCredential(record: StoredAdminCredential): void {
  if (!fs.existsSync(ADMIN_DATA_DIR)) {
    fs.mkdirSync(ADMIN_DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(ADMIN_CREDENTIAL_FILE, JSON.stringify(record, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  });
}

function hashPasswordScrypt(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPasswordScrypt(password: string, salt: string, expectedHashHex: string): boolean {
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function issueNameSessionToken(payload: Omit<NameSessionPayload, 'exp'>): string {
  const fullPayload: NameSessionPayload = {
    ...payload,
    exp: Date.now() + NAME_SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', NAME_SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `ns1.${encoded}.${sig}`;
}

function verifyNameSessionToken(token: string): NameSessionPayload | null {
  if (!token.startsWith('ns1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const encoded = parts[1];
  const sig = parts[2];
  if (!encoded || !sig) return null;

  try {
    const expectedSig = crypto
      .createHmac('sha256', NAME_SESSION_SECRET)
      .update(encoded)
      .digest('base64url');
    const actualBuf = Buffer.from(sig, 'utf-8');
    const expectedBuf = Buffer.from(expectedSig, 'utf-8');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return null;
    }

    const decoded = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf-8')
    ) as Partial<NameSessionPayload>;
    if (
      typeof decoded.uid !== 'string' ||
      !/^[a-zA-Z0-9_-]{3,128}$/.test(decoded.uid) ||
      typeof decoded.displayName !== 'string' ||
      decoded.displayName.length < 1 ||
      (decoded.role !== 'student' && decoded.role !== 'teacher') ||
      typeof decoded.exp !== 'number' ||
      decoded.exp < Date.now()
    ) {
      return null;
    }

    return {
      uid: decoded.uid,
      displayName: decoded.displayName,
      role: decoded.role,
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

function issueAdminSessionToken(payload: Omit<AdminSessionPayload, 'exp' | 'role'>): string {
  const fullPayload: AdminSessionPayload = {
    ...payload,
    role: 'admin',
    exp: Date.now() + NAME_SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', NAME_SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `adm1.${encoded}.${sig}`;
}

function verifyAdminSessionToken(token: string): AdminSessionPayload | null {
  if (!token.startsWith('adm1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const encoded = parts[1];
  const sig = parts[2];
  if (!encoded || !sig) return null;

  try {
    const expectedSig = crypto
      .createHmac('sha256', NAME_SESSION_SECRET)
      .update(encoded)
      .digest('base64url');
    const actualBuf = Buffer.from(sig, 'utf-8');
    const expectedBuf = Buffer.from(expectedSig, 'utf-8');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return null;
    }

    const decoded = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf-8')
    ) as Partial<AdminSessionPayload>;
    if (
      typeof decoded.uid !== 'string' ||
      !/^[a-zA-Z0-9_-]{3,128}$/.test(decoded.uid) ||
      typeof decoded.username !== 'string' ||
      decoded.username.length < 3 ||
      typeof decoded.displayName !== 'string' ||
      decoded.displayName.length < 1 ||
      decoded.role !== 'admin' ||
      typeof decoded.exp !== 'number' ||
      decoded.exp < Date.now()
    ) {
      return null;
    }

    return {
      uid: decoded.uid,
      username: decoded.username,
      displayName: decoded.displayName,
      role: 'admin',
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

async function verifyTeacherOrAdminCaller(
  authHeader: string | undefined
): Promise<{ uid: string; role: 'teacher' | 'admin' } | null> {
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return null;

  const adminSession = verifyAdminSessionToken(token);
  if (adminSession) {
    return { uid: adminSession.uid, role: 'admin' };
  }

  const nameSession = verifyNameSessionToken(token);
  if (nameSession) {
    if (nameSession.role !== 'teacher') return null;
    return { uid: nameSession.uid, role: 'teacher' };
  }

  return null;
}

async function verifyAnySessionCaller(
  authHeader: string | undefined
): Promise<{ uid: string; role: 'student' | 'teacher' | 'admin'; displayName: string } | null> {
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return null;

  const adminSession = verifyAdminSessionToken(token);
  if (adminSession) {
    return { uid: adminSession.uid, role: 'admin', displayName: adminSession.displayName };
  }

  const nameSession = verifyNameSessionToken(token);
  if (nameSession) {
    return { uid: nameSession.uid, role: nameSession.role, displayName: nameSession.displayName };
  }

  return null;
}

function normalizeGapAnswerServer(val: string): string {
  return val
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[.,;:!?"']+|[.,;:!?"']+$/g, '');
}

interface ParsedQuestion {
  questionType: 'obj' | 'fill_in_gap';
  prompt: string;
  options: string[];
  correctIndex: number;
  acceptedAnswers: string[];
  explanation: string;
}

function tryStructuredParse(rawText: string, fileName?: string): ParsedQuestion[] | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. JSON array format
  if (trimmed.startsWith('[') || fileName?.toLowerCase().endsWith('.json')) {
    try {
      const parsed = JSON.parse(trimmed) as Array<Record<string, unknown>>;
      if (Array.isArray(parsed) && parsed.length > 0) {
        const mapped = parsed
          .map((item): ParsedQuestion | null => {
            const prompt = String(item.prompt ?? item.question ?? '').trim();
            if (!prompt) return null;

            const explicitType = String(item.questionType ?? item.type ?? '').toLowerCase();
            const rawOpts = Array.isArray(item.options)
              ? item.options.map((o) => String(o).trim()).filter(Boolean)
              : [
                  String(item.optionA ?? item.a ?? item.A ?? '').trim(),
                  String(item.optionB ?? item.b ?? item.B ?? '').trim(),
                  String(item.optionC ?? item.c ?? item.C ?? '').trim(),
                  String(item.optionD ?? item.d ?? item.D ?? '').trim(),
                ].filter(Boolean);

            const isGap =
              explicitType === 'fill_in_gap' ||
              explicitType === 'gap' ||
              explicitType === 'fill' ||
              rawOpts.length === 0;

            if (isGap) {
              const rawAccepted = Array.isArray(item.acceptedAnswers)
                ? item.acceptedAnswers.map((a) => String(a).trim()).filter(Boolean)
                : String(item.answer ?? item.correct ?? '')
                    .split(',')
                    .map((a) => a.trim())
                    .filter(Boolean);
              if (rawAccepted.length === 0) return null;
              return {
                questionType: 'fill_in_gap',
                prompt,
                options: [],
                correctIndex: -1,
                acceptedAnswers: rawAccepted.slice(0, 10),
                explanation: String(item.explanation ?? '').trim(),
              };
            }

            if (rawOpts.length < 4) return null;
            let correctIndex = 0;
            if (typeof item.correctIndex === 'number' && item.correctIndex >= 0 && item.correctIndex <= 3) {
              correctIndex = item.correctIndex;
            } else {
              const ans = String(item.answer ?? item.correct ?? 'A').trim().toUpperCase();
              const letterIdx = ['A', 'B', 'C', 'D'].indexOf(ans.charAt(0));
              correctIndex = letterIdx >= 0 ? letterIdx : 0;
            }
            return {
              questionType: 'obj',
              prompt,
              options: [rawOpts[0], rawOpts[1], rawOpts[2], rawOpts[3]],
              correctIndex,
              acceptedAnswers: [],
              explanation: String(item.explanation ?? '').trim(),
            };
          })
          .filter((q): q is ParsedQuestion => q !== null);
        if (mapped.length > 0) return mapped;
      }
    } catch {
      // Fall through
    }
  }

  // 2. CSV format:
  // Supports OBJ (question,A,B,C,D,answer[,explanation]) or Fill-in-the-gap (question,,,,,answer[,explanation])
  if (fileName?.toLowerCase().endsWith('.csv')) {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const results: ParsedQuestion[] = [];
    for (let i = 0; i < lines.length; i++) {
      const cols = lines[i].split(',').map((c) => c.replace(/^"|"$/g, '').trim());
      if (i === 0 && cols[0].toLowerCase().includes('question')) continue;
      if (cols.length >= 6 && cols[0]) {
        const hasAllOpts = cols[1] && cols[2] && cols[3] && cols[4];
        if (!hasAllOpts && cols[5]) {
          results.push({
            questionType: 'fill_in_gap',
            prompt: cols[0],
            options: [],
            correctIndex: -1,
            acceptedAnswers: cols[5].split('|').map((s) => s.trim()).filter(Boolean).slice(0, 10),
            explanation: cols[6] ?? '',
          });
        } else if (hasAllOpts) {
          const ans = cols[5].toUpperCase();
          const idx = ['A', 'B', 'C', 'D'].indexOf(ans.charAt(0));
          const numIdx = Number.isInteger(Number(ans)) ? Number(ans) : -1;
          const correctIndex = idx >= 0 ? idx : numIdx >= 0 && numIdx <= 3 ? numIdx : 0;
          results.push({
            questionType: 'obj',
            prompt: cols[0],
            options: [cols[1], cols[2], cols[3], cols[4]],
            correctIndex,
            acceptedAnswers: [],
            explanation: cols[6] ?? '',
          });
        }
      }
    }
    if (results.length > 0) return results;
  }

  return null;
}

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '12mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.post('/api/auth/name-session', (req, res) => {
    const body = req.body as {
      uid?: unknown;
      displayName?: unknown;
      role?: unknown;
    };
    const uid = typeof body.uid === 'string' ? body.uid.trim() : '';
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    const role = body.role;

    if (
      !/^[a-zA-Z0-9_-]{3,128}$/.test(uid) ||
      displayName.length < 1 ||
      displayName.length > 100 ||
      (role !== 'student' && role !== 'teacher')
    ) {
      res.status(400).json({ error: 'Valid name and role (student or teacher) are required.' });
      return;
    }

    const token = issueNameSessionToken({ uid, displayName, role });
    res.json({ token });
  });

  app.get('/api/admin/auth/status', (_req, res) => {
    const envOverride = getEnvAdminOverride();
    const stored = readStoredAdminCredential();
    res.json({
      configured: Boolean(envOverride || stored),
      envManaged: Boolean(envOverride),
    });
  });

  app.post('/api/admin/auth/register', (req, res) => {
    const envOverride = getEnvAdminOverride();
    const existing = readStoredAdminCredential();
    if (envOverride || existing) {
      res.status(409).json({
        error: 'An administrator account already exists. Please sign in with your username and password.',
      });
      return;
    }

    const body = req.body as {
      username?: unknown;
      password?: unknown;
      displayName?: unknown;
    };
    const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const rawDisplayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';

    if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(rawUsername)) {
      res.status(400).json({
        error: 'Username must be 3–40 characters using letters, numbers, underscores, dots, or hyphens.',
      });
      return;
    }
    if (password.length < 6 || password.length > 128) {
      res.status(400).json({
        error: 'Password must be between 6 and 128 characters.',
      });
      return;
    }

    const normalizedUsername = rawUsername.toLowerCase();
    const displayName = (rawDisplayName || rawUsername).slice(0, 100);
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = hashPasswordScrypt(password, salt);
    const nowIso = new Date().toISOString();

    const record: StoredAdminCredential = {
      uid: 'adm_primary',
      username: normalizedUsername,
      displayName,
      salt,
      passwordHash,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    writeStoredAdminCredential(record);

    const token = issueAdminSessionToken({
      uid: record.uid,
      username: record.username,
      displayName: record.displayName,
    });
    res.json({
      token,
      admin: {
        uid: record.uid,
        username: record.username,
        displayName: record.displayName,
        role: 'admin',
      },
    });
  });

  app.post('/api/admin/auth/login', (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const attempt = adminLoginAttempts.get(clientIp);
    if (attempt && attempt.resetAt > now && attempt.count >= ADMIN_LOGIN_MAX_ATTEMPTS) {
      res.status(429).json({
        error: 'Too many failed administrator login attempts. Please wait a few minutes and try again.',
      });
      return;
    }

    const body = req.body as {
      username?: unknown;
      password?: unknown;
    };
    const rawUsername = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!rawUsername || !password) {
      res.status(400).json({ error: 'Enter both your administrator username and password.' });
      return;
    }

    const envOverride = getEnvAdminOverride();
    const stored = readStoredAdminCredential();

    if (!envOverride && !stored) {
      res.status(404).json({
        error: 'No administrator account has been created yet. Create your username and password first.',
      });
      return;
    }

    let valid = false;
    let uid = 'adm_primary';
    let username = rawUsername;
    let displayName = 'Portal Administrator';

    if (envOverride) {
      valid =
        timingSafeEqualStrings(rawUsername, envOverride.username) &&
        timingSafeEqualStrings(password, envOverride.password);
      username = envOverride.username;
      displayName = stored?.displayName || 'Portal Administrator';
    } else if (stored) {
      valid =
        timingSafeEqualStrings(rawUsername, stored.username) &&
        verifyPasswordScrypt(password, stored.salt, stored.passwordHash);
      uid = stored.uid;
      username = stored.username;
      displayName = stored.displayName;
    }

    if (!valid) {
      const nextCount = attempt && attempt.resetAt > now ? attempt.count + 1 : 1;
      adminLoginAttempts.set(clientIp, {
        count: nextCount,
        resetAt: attempt && attempt.resetAt > now ? attempt.resetAt : now + ADMIN_LOGIN_WINDOW_MS,
      });
      res.status(401).json({ error: 'Invalid administrator username or password.' });
      return;
    }

    adminLoginAttempts.delete(clientIp);
    const token = issueAdminSessionToken({ uid, username, displayName });
    res.json({
      token,
      admin: {
        uid,
        username,
        displayName,
        role: 'admin',
      },
    });
  });

  app.get('/api/admin/auth/me', (req, res) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const session = token ? verifyAdminSessionToken(token) : null;
    if (!session) {
      res.status(401).json({ error: 'Administrator session expired or invalid.' });
      return;
    }
    res.json({
      admin: {
        uid: session.uid,
        username: session.username,
        displayName: session.displayName,
        role: 'admin',
      },
    });
  });

  app.post('/api/admin/auth/change-credentials', (req, res) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const session = token ? verifyAdminSessionToken(token) : null;
    if (!session) {
      res.status(401).json({ error: 'Administrator authentication required.' });
      return;
    }

    if (getEnvAdminOverride()) {
      res.status(400).json({
        error: 'Administrator credentials are currently managed via server environment variables.',
      });
      return;
    }

    const stored = readStoredAdminCredential();
    if (!stored) {
      res.status(404).json({ error: 'Administrator account record not found.' });
      return;
    }

    const body = req.body as {
      currentPassword?: unknown;
      newUsername?: unknown;
      newDisplayName?: unknown;
      newPassword?: unknown;
    };

    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    if (!currentPassword || !verifyPasswordScrypt(currentPassword, stored.salt, stored.passwordHash)) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }

    const nextUsernameRaw =
      typeof body.newUsername === 'string' && body.newUsername.trim()
        ? body.newUsername.trim()
        : stored.username;
    if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(nextUsernameRaw)) {
      res.status(400).json({
        error: 'Username must be 3–40 characters using letters, numbers, underscores, dots, or hyphens.',
      });
      return;
    }

    const nextDisplayName =
      typeof body.newDisplayName === 'string' && body.newDisplayName.trim()
        ? body.newDisplayName.trim().slice(0, 100)
        : stored.displayName;

    let nextSalt = stored.salt;
    let nextHash = stored.passwordHash;
    if (typeof body.newPassword === 'string' && body.newPassword.length > 0) {
      if (body.newPassword.length < 6 || body.newPassword.length > 128) {
        res.status(400).json({ error: 'New password must be between 6 and 128 characters.' });
        return;
      }
      nextSalt = crypto.randomBytes(16).toString('hex');
      nextHash = hashPasswordScrypt(body.newPassword, nextSalt);
    }

    const updated: StoredAdminCredential = {
      ...stored,
      username: nextUsernameRaw.toLowerCase(),
      displayName: nextDisplayName,
      salt: nextSalt,
      passwordHash: nextHash,
      updatedAt: new Date().toISOString(),
    };
    writeStoredAdminCredential(updated);

    const nextToken = issueAdminSessionToken({
      uid: updated.uid,
      username: updated.username,
      displayName: updated.displayName,
    });
    res.json({
      token: nextToken,
      admin: {
        uid: updated.uid,
        username: updated.username,
        displayName: updated.displayName,
        role: 'admin',
      },
    });
  });

  app.post('/api/convert-questions', async (req, res) => {
    const caller = await verifyTeacherOrAdminCaller(req.headers.authorization);
    if (!caller) {
      res.status(401).json({ error: 'Teacher or Administrator session required. Please sign in with your name or admin account.' });
      return;
    }

    const body = req.body as {
      text?: unknown;
      fileBase64?: unknown;
      mimeType?: unknown;
      fileName?: unknown;
      subject?: unknown;
      classId?: unknown;
      questionMode?: unknown;
    };

    const text = typeof body.text === 'string' ? body.text : '';
    const fileBase64 = typeof body.fileBase64 === 'string' ? body.fileBase64 : '';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
    const fileName = typeof body.fileName === 'string' ? body.fileName : '';
    const subject = typeof body.subject === 'string' ? body.subject : 'General';
    const classId = typeof body.classId === 'string' ? body.classId : '';
    const questionMode =
      body.questionMode === 'obj' || body.questionMode === 'fill_in_gap'
        ? body.questionMode
        : 'mixed';

    if (!text.trim() && !fileBase64) {
      res.status(400).json({ error: 'Please paste question text or upload a valid question file.' });
      return;
    }

    if (fileBase64 && !ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({ error: 'Unsupported binary file type. Upload a PDF, PNG, JPEG, or WebP document.' });
      return;
    }

    // Check deterministic structured parser for explicit JSON or CSV files
    if (text.trim() && !fileBase64) {
      const structured = tryStructuredParse(text, fileName);
      if (structured && structured.length > 0) {
        res.json({
          questions: structured.slice(0, 200),
          passageTitle: '',
          comprehensionPassage: '',
          method: 'structured',
        });
        return;
      }
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets, or upload a structured CSV/JSON file.',
      });
      return;
    }

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const modeInstruction =
        questionMode === 'fill_in_gap'
          ? 'Convert ALL questions into Fill-in-the-Gap format (questionType: "fill_in_gap"). Do NOT create A/B/C/D options; set options to [] and correctIndex to -1, and provide acceptedAnswers.'
          : questionMode === 'obj'
          ? 'Convert ALL questions into 4-option Objective format (questionType: "obj") with 4 options and correctIndex (0-3).'
          : 'Auto-detect each question format accurately: if a question has A/B/C/D options, output questionType: "obj" with 4 options, correctIndex (0-3), and acceptedAnswers: []. If a question is a fill-in-the-gap, short-answer, or blank-completion question without options (or marked with blanks like ____), output questionType: "fill_in_gap" with options: [], correctIndex: -1, and acceptedAnswers (list of 1-4 concise acceptable answers).';

      const systemInstruction =
        'You are an academic exam parser. Extract any shared comprehension or reading passage AND every question from the provided teacher document into clean structured CBT JSON supporting Objective (OBJ) and Fill-in-the-Gap formats. ' +
        'If the source includes a reading passage, comprehension text, story, or poem before or alongside the questions, copy its complete, verbatim readable text (preserving paragraph breaks) into comprehensionPassage and a short heading into passageTitle; otherwise set both to "". ' +
        modeInstruction +
        ' Each question item MUST include: questionType ("obj" or "fill_in_gap"), prompt (clean question text without leading numbers like "1."), options (4 clean choice strings for "obj", or [] for "fill_in_gap"), ' +
        'correctIndex (0-3 for "obj", or -1 for "fill_in_gap"), acceptedAnswers (1-4 valid answer strings for "fill_in_gap", or [] for "obj"), and explanation (1 concise sentence). ' +
        'Do not invent unrelated questions; faithfully extract all questions present in the input.';

      const userPrompt = `Subject: ${subject}${classId ? ` | Class: ${classId}` : ''} | Requested Mode: ${questionMode}\nExtract any comprehension passage and convert the uploaded exam material into structured CBT questions.`;

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (fileBase64) {
        parts.push({
          inlineData: {
            mimeType,
            data: fileBase64,
          },
        });
      }
      if (text.trim()) {
        parts.push({
          text: `${userPrompt}\n\nSOURCE CONTENT:\n${text.slice(0, 60000)}`,
        });
      } else {
        parts.push({ text: userPrompt });
      }

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              passageTitle: {
                type: Type.STRING,
                description: 'Title or heading of the comprehension passage if present, otherwise empty string.',
              },
              comprehensionPassage: {
                type: Type.STRING,
                description: 'Complete verbatim reading/comprehension passage text with paragraph breaks preserved, or empty string if none.',
              },
              questions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    questionType: {
                      type: Type.STRING,
                      description: 'Either "obj" for multiple-choice or "fill_in_gap" for fill-in-the-gap.',
                    },
                    prompt: {
                      type: Type.STRING,
                      description: 'Clean question text without leading question numbers.',
                    },
                    options: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description: '4 answer choices for "obj", or empty array [] for "fill_in_gap".',
                    },
                    correctIndex: {
                      type: Type.INTEGER,
                      description: '0-based index (0-3) for "obj", or -1 for "fill_in_gap".',
                    },
                    acceptedAnswers: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description: 'Accepted short-text answers for "fill_in_gap", or [] for "obj".',
                    },
                    explanation: {
                      type: Type.STRING,
                      description: 'Brief explanation for why the answer is correct.',
                    },
                  },
                  required: ['questionType', 'prompt', 'options', 'correctIndex', 'acceptedAnswers', 'explanation'],
                },
              },
            },
            required: ['passageTitle', 'comprehensionPassage', 'questions'],
          },
        },
      });

      const jsonText = (response.text ?? '{}').trim();
      const parsedObj = JSON.parse(jsonText) as
        | {
            passageTitle?: string;
            comprehensionPassage?: string;
            questions?: Array<{
              questionType?: string;
              prompt?: string;
              options?: string[];
              correctIndex?: number;
              acceptedAnswers?: string[];
              explanation?: string;
            }>;
          }
        | Array<{
            questionType?: string;
            prompt?: string;
            options?: string[];
            correctIndex?: number;
            acceptedAnswers?: string[];
            explanation?: string;
          }>;

      const rawQuestions = Array.isArray(parsedObj) ? parsedObj : parsedObj.questions || [];
      const passageTitle = Array.isArray(parsedObj)
        ? ''
        : String(parsedObj.passageTitle ?? '').trim().slice(0, 160);
      const comprehensionPassage = Array.isArray(parsedObj)
        ? ''
        : String(parsedObj.comprehensionPassage ?? '').trim().slice(0, 30000);

      const sanitized: ParsedQuestion[] = (Array.isArray(rawQuestions) ? rawQuestions : [])
        .map((q): ParsedQuestion | null => {
          const prompt = String(q.prompt ?? '').trim();
          if (!prompt) return null;

          const opts = Array.isArray(q.options)
            ? q.options.map((o) => String(o).trim()).filter(Boolean)
            : [];
          const accepted = Array.isArray(q.acceptedAnswers)
            ? q.acceptedAnswers.map((a) => String(a).trim()).filter(Boolean)
            : [];

          const wantsGap =
            questionMode === 'fill_in_gap' ||
            (questionMode !== 'obj' && (q.questionType === 'fill_in_gap' || opts.length < 2));

          if (wantsGap) {
            const fallbackAns =
              accepted.length > 0
                ? accepted
                : opts.length > 0 && typeof q.correctIndex === 'number' && opts[q.correctIndex]
                ? [opts[q.correctIndex]]
                : ['Answer'];
            return {
              questionType: 'fill_in_gap',
              prompt: prompt.slice(0, 2000),
              options: [],
              correctIndex: -1,
              acceptedAnswers: fallbackAns.slice(0, 10).map((a) => a.slice(0, 300)),
              explanation: String(q.explanation ?? '').trim().slice(0, 1000),
            };
          }

          if (opts.length < 2) return null;
          while (opts.length < 4) {
            opts.push(`Option ${['A', 'B', 'C', 'D'][opts.length]}`);
          }
          const idx =
            typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex <= 3
              ? Math.round(q.correctIndex)
              : 0;
          return {
            questionType: 'obj',
            prompt: prompt.slice(0, 2000),
            options: [
              opts[0].slice(0, 500),
              opts[1].slice(0, 500),
              opts[2].slice(0, 500),
              opts[3].slice(0, 500),
            ],
            correctIndex: idx,
            acceptedAnswers: [],
            explanation: String(q.explanation ?? '').trim().slice(0, 1000),
          };
        })
        .filter((q): q is ParsedQuestion => q !== null)
        .slice(0, 200);

      if (sanitized.length === 0) {
        res.status(422).json({ error: 'No valid questions could be extracted from that document.' });
        return;
      }

      res.json({
        questions: sanitized,
        passageTitle,
        comprehensionPassage,
        method: 'ai',
      });
    } catch (err) {
      console.error('Gemini conversion error:', err);
      const message = err instanceof Error ? err.message : 'Question conversion failed';
      res.status(502).json({ error: `Question extraction failed: ${message}` });
    }
  });

  app.post('/api/extract-passage', async (req, res) => {
    const caller = await verifyTeacherOrAdminCaller(req.headers.authorization);
    if (!caller) {
      res.status(401).json({ error: 'Teacher or Administrator session required.' });
      return;
    }

    const body = req.body as {
      text?: unknown;
      fileBase64?: unknown;
      mimeType?: unknown;
      subject?: unknown;
    };

    const text = typeof body.text === 'string' ? body.text.trim() : '';
    const fileBase64 = typeof body.fileBase64 === 'string' ? body.fileBase64 : '';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
    const subject = typeof body.subject === 'string' ? body.subject.trim() : 'English Language';

    if (!text && !fileBase64) {
      res.status(400).json({ error: 'Provide passage text or upload a passage file (PDF, image, TXT, or MD).' });
      return;
    }

    if (text && !fileBase64) {
      res.json({
        passageTitle: '',
        comprehensionPassage: text.slice(0, 30000),
        method: 'direct',
      });
      return;
    }

    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({ error: 'Unsupported passage file type. Upload a PDF, PNG, JPEG, WebP, TXT, or MD file.' });
      return;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server to read PDF/image passages. Paste the passage text or upload a TXT/MD file instead.',
      });
      return;
    }

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: fileBase64,
              },
            },
            {
              text: `Subject: ${subject}\nTranscribe the full reading/comprehension passage from this uploaded document verbatim so students can read it clearly during their CBT exam. Preserve all paragraphs cleanly and extract a short passage title if present. Omit exam question lists if any appear below the passage.`,
            },
          ],
        },
        config: {
          systemInstruction:
            'You are an accurate academic transcription assistant. Extract the complete reading comprehension passage verbatim with clean paragraph spacing. Do not summarize or alter wording.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              passageTitle: {
                type: Type.STRING,
                description: 'Title or heading of the passage, or empty string if none.',
              },
              comprehensionPassage: {
                type: Type.STRING,
                description: 'Complete verbatim text of the comprehension passage with paragraph breaks.',
              },
            },
            required: ['passageTitle', 'comprehensionPassage'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        passageTitle?: string;
        comprehensionPassage?: string;
      };
      const extractedText = String(parsed.comprehensionPassage ?? '').trim().slice(0, 30000);
      if (!extractedText) {
        res.status(422).json({ error: 'No readable comprehension passage text was found in that file.' });
        return;
      }

      res.json({
        passageTitle: String(parsed.passageTitle ?? '').trim().slice(0, 160),
        comprehensionPassage: extractedText,
        method: 'ai',
      });
    } catch (err) {
      console.error('Gemini passage extraction error:', err);
      const message = err instanceof Error ? err.message : 'Passage extraction failed';
      res.status(502).json({ error: `Passage extraction failed: ${message}` });
    }
  });

  app.post('/api/auto-grade-cbt', async (req, res) => {
    const caller = await verifyAnySessionCaller(req.headers.authorization);
    if (!caller) {
      res.status(401).json({ error: 'Valid portal session required for auto-grading.' });
      return;
    }

    const body = req.body as {
      subject?: unknown;
      classId?: unknown;
      studentName?: unknown;
      comprehensionPassage?: unknown;
      allowAiSemantic?: unknown;
      items?: unknown;
    };

    const subject = typeof body.subject === 'string' ? body.subject.trim() : 'General';
    const classId = typeof body.classId === 'string' ? body.classId.trim() : '';
    const studentName = typeof body.studentName === 'string' ? body.studentName.trim() : caller.displayName;
    const comprehensionPassage =
      typeof body.comprehensionPassage === 'string' ? body.comprehensionPassage.trim().slice(0, 20000) : '';
    const allowAiSemantic = body.allowAiSemantic !== false;

    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'No exam questions provided for auto-grading.' });
      return;
    }

    interface AutoGradeInputItem {
      index: number;
      questionType: 'obj' | 'fill_in_gap';
      prompt: string;
      options: string[];
      correctIndex: number;
      acceptedAnswers: string[];
      studentAnswer: string;
    }

    const normalizedItems: AutoGradeInputItem[] = rawItems.slice(0, 200).map((raw, idx) => {
      const rec = raw as Record<string, unknown>;
      const qType = rec.questionType === 'fill_in_gap' ? 'fill_in_gap' : 'obj';
      const opts = Array.isArray(rec.options) ? rec.options.map((o) => String(o ?? '')) : [];
      const acc = Array.isArray(rec.acceptedAnswers)
        ? rec.acceptedAnswers.map((a) => String(a ?? '')).filter(Boolean)
        : [];
      return {
        index: typeof rec.index === 'number' ? rec.index : idx,
        questionType: qType,
        prompt: String(rec.prompt ?? '').slice(0, 1500),
        options: opts.slice(0, 4),
        correctIndex: typeof rec.correctIndex === 'number' ? rec.correctIndex : -1,
        acceptedAnswers: acc.slice(0, 10),
        studentAnswer: String(rec.studentAnswer ?? '').slice(0, 500),
      };
    });

    interface GradedResultItem {
      index: number;
      verdict: 'correct' | 'partial' | 'incorrect';
      points: number;
      feedback: string;
    }

    const gradedMap = new Map<number, GradedResultItem>();
    const aiQueue: Array<{
      index: number;
      prompt: string;
      expectedAnswers: string;
      studentAnswer: string;
    }> = [];

    for (const item of normalizedItems) {
      if (item.questionType === 'obj') {
        const chosen = item.studentAnswer.trim() === '' ? -1 : Number(item.studentAnswer);
        const isCorrect = !Number.isNaN(chosen) && chosen >= 0 && chosen === item.correctIndex;
        gradedMap.set(item.index, {
          index: item.index,
          verdict: isCorrect ? 'correct' : 'incorrect',
          points: isCorrect ? 1 : 0,
          feedback: isCorrect
            ? 'Exact objective choice matched.'
            : item.studentAnswer.trim() === ''
            ? 'No option selected.'
            : 'Selected option did not match the answer key.',
        });
      } else {
        const typedNorm = normalizeGapAnswerServer(item.studentAnswer);
        if (!typedNorm) {
          gradedMap.set(item.index, {
            index: item.index,
            verdict: 'incorrect',
            points: 0,
            feedback: 'No answer entered.',
          });
        } else {
          const exactMatch = item.acceptedAnswers.some(
            (acc) => normalizeGapAnswerServer(acc) === typedNorm
          );
          if (exactMatch) {
            gradedMap.set(item.index, {
              index: item.index,
              verdict: 'correct',
              points: 1,
              feedback: 'Exact answer key matched.',
            });
          } else {
            aiQueue.push({
              index: item.index,
              prompt: item.prompt,
              expectedAnswers: item.acceptedAnswers.join(' / '),
              studentAnswer: item.studentAnswer.trim(),
            });
            // Default deterministic fallback in case AI is unavailable
            gradedMap.set(item.index, {
              index: item.index,
              verdict: 'incorrect',
              points: 0,
              feedback: 'Did not match expected answer key.',
            });
          }
        }
      }
    }

    let gradedByAi = false;
    let overallFeedback = '';

    const apiKey = process.env.GEMINI_API_KEY;
    if (allowAiSemantic && aiQueue.length > 0 && apiKey) {
      try {
        const ai = new GoogleGenAI({
          apiKey,
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build',
            },
          },
        });

        const passageBlock = comprehensionPassage
          ? `COMPREHENSION PASSAGE:\n${comprehensionPassage}\n\n`
          : '';

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              {
                text:
                  `Subject: ${subject}${classId ? ` | Class: ${classId}` : ''} | Student: ${studentName}\n` +
                  `${passageBlock}` +
                  `Evaluate these student fill-in-the-gap / comprehension answers semantically against the prompt, passage (if provided), and expected answer key.\n` +
                  `Award 1 ("correct") if the student's response conveys the same correct meaning, minor spelling slip, plural/singular form, or valid equivalent phrase; ` +
                  `0.5 ("partial") if partially accurate or incomplete; 0 ("incorrect") if factually wrong or off-topic.\n\n` +
                  `ITEMS TO AUTO-GRADE:\n${JSON.stringify(aiQueue, null, 2)}`,
              },
            ],
          },
          config: {
            systemInstruction:
              'You are a fair academic auto-grader evaluating student fill-in-the-gap and reading comprehension responses. Return valid JSON matching the schema.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                overallFeedback: {
                  type: Type.STRING,
                  description: 'Concise 1-2 sentence summary of the student comprehension/gap answers.',
                },
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      index: { type: Type.INTEGER },
                      verdict: {
                        type: Type.STRING,
                        description: 'One of "correct", "partial", or "incorrect".',
                      },
                      points: {
                        type: Type.NUMBER,
                        description: '1 for correct, 0.5 for partial, 0 for incorrect.',
                      },
                      feedback: {
                        type: Type.STRING,
                        description: 'Brief 1-sentence feedback for the student.',
                      },
                    },
                    required: ['index', 'verdict', 'points', 'feedback'],
                  },
                },
              },
              required: ['overallFeedback', 'items'],
            },
          },
        });

        const parsed = JSON.parse((response.text ?? '{}').trim()) as {
          overallFeedback?: string;
          items?: Array<{
            index?: number;
            verdict?: string;
            points?: number;
            feedback?: string;
          }>;
        };

        if (Array.isArray(parsed.items)) {
          for (const aiItem of parsed.items) {
            if (typeof aiItem.index !== 'number' || !gradedMap.has(aiItem.index)) continue;
            const rawPts = typeof aiItem.points === 'number' ? aiItem.points : 0;
            const points = rawPts >= 0.75 ? 1 : rawPts >= 0.25 ? 0.5 : 0;
            const verdict: 'correct' | 'partial' | 'incorrect' =
              points === 1 ? 'correct' : points === 0.5 ? 'partial' : 'incorrect';
            gradedMap.set(aiItem.index, {
              index: aiItem.index,
              verdict,
              points,
              feedback: String(aiItem.feedback ?? 'Auto-graded by AI examiner.').trim().slice(0, 260),
            });
          }
          gradedByAi = true;
          overallFeedback = String(parsed.overallFeedback ?? '').trim().slice(0, 800);
        }
      } catch (err) {
        console.error('AI semantic CBT auto-grade fallback to deterministic:', err);
      }
    }

    const orderedItems = normalizedItems.map(
      (item) =>
        gradedMap.get(item.index) || {
          index: item.index,
          verdict: 'incorrect' as const,
          points: 0,
          feedback: '',
        }
    );
    const totalPoints =
      Math.round(orderedItems.reduce((sum, item) => sum + item.points, 0) * 10) / 10;
    const totalQuestions = normalizedItems.length;
    const examScore = Math.round(((totalPoints / Math.max(1, totalQuestions)) * 70) * 10) / 10;

    res.json({
      correctCount: totalPoints,
      totalQuestions,
      examScore,
      gradedByAi,
      overallFeedback:
        overallFeedback ||
        (gradedByAi
          ? 'Objective and comprehension/fill-in-the-gap answers were automatically graded.'
          : 'Automatically graded against the CBT answer key.'),
      itemPoints: orderedItems.map((i) => i.points),
      itemFeedbacks: orderedItems.map((i) => i.feedback),
      items: orderedItems,
    });
  });

  app.post('/api/ai-grade', async (req, res) => {
    const caller = await verifyTeacherOrAdminCaller(req.headers.authorization);
    if (!caller) {
      res.status(401).json({ error: 'Teacher or Administrator session required. Please sign in with your name or admin account.' });
      return;
    }

    const body = req.body as {
      mode?: unknown;
      subject?: unknown;
      classId?: unknown;
      studentName?: unknown;
      rubricOrQuestions?: unknown;
      studentResponseText?: unknown;
      fileBase64?: unknown;
      mimeType?: unknown;
      rawMaxMarks?: unknown;
      cbtItems?: unknown;
    };

    const mode = body.mode === 'cbt_review' ? 'cbt_review' : 'test_script';
    const subject = typeof body.subject === 'string' ? body.subject.trim() : 'General';
    const classId = typeof body.classId === 'string' ? body.classId.trim() : '';
    const studentName = typeof body.studentName === 'string' ? body.studentName.trim() : 'Student';

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets to enable AI grading.',
      });
      return;
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    if (mode === 'cbt_review') {
      const rawItems = Array.isArray(body.cbtItems) ? body.cbtItems : [];
      if (rawItems.length === 0) {
        res.status(400).json({ error: 'No CBT questions/answers provided for AI grading.' });
        return;
      }

      const itemsPayload = rawItems.slice(0, 100).map((it, i) => {
        const rec = it as Record<string, unknown>;
        return {
          index: typeof rec.index === 'number' ? rec.index : i + 1,
          questionType: rec.questionType === 'fill_in_gap' ? 'fill_in_gap' : 'obj',
          prompt: String(rec.prompt ?? '').slice(0, 1000),
          correctAnswer: String(rec.correctAnswer ?? '').slice(0, 500),
          studentAnswer: String(rec.studentAnswer ?? '').slice(0, 500),
        };
      });

      try {
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              {
                text:
                  `Subject: ${subject} | Class: ${classId} | Student: ${studentName}\n` +
                  `Evaluate each submitted CBT answer below against the question prompt and expected answer key.\n` +
                  `For Objective (obj) items, exact option matching determines full credit (1) or zero (0).\n` +
                  `For Fill-in-the-Gap (fill_in_gap) items, grant full credit (1) for semantically equivalent answers (e.g., unit suffixes, minor harmless spelling slips, plural/singular equivalents), partial credit (0.5) if partially right, or 0 if wrong or blank.\n\n` +
                  `SUBMISSION ITEMS:\n${JSON.stringify(itemsPayload, null, 2)}`,
              },
            ],
          },
          config: {
            systemInstruction:
              'You are a fair, rigorous academic examiner performing AI-assisted grading of student CBT responses. Return structured JSON matching the schema strictly.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                overallFeedback: {
                  type: Type.STRING,
                  description: 'Constructive 2-3 sentence assessment of the student submission.',
                },
                summaryRemark: {
                  type: Type.STRING,
                  description: 'Concise 1-sentence remark (under 200 characters) for academic records.',
                },
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      index: { type: Type.INTEGER },
                      verdict: {
                        type: Type.STRING,
                        description: 'One of: "correct", "partial", or "incorrect".',
                      },
                      points: {
                        type: Type.NUMBER,
                        description: 'Points awarded for this item: 1 for correct, 0.5 for partial, 0 for incorrect.',
                      },
                      feedback: {
                        type: Type.STRING,
                        description: 'Brief justification for the grade on this item.',
                      },
                    },
                    required: ['index', 'verdict', 'points', 'feedback'],
                  },
                },
              },
              required: ['overallFeedback', 'summaryRemark', 'items'],
            },
          },
        });

        const parsed = JSON.parse((response.text ?? '{}').trim()) as {
          overallFeedback?: string;
          summaryRemark?: string;
          items?: Array<{
            index?: number;
            verdict?: string;
            points?: number;
            feedback?: string;
          }>;
        };

        const gradedItems = itemsPayload.map((orig) => {
          const match = (parsed.items || []).find((x) => x.index === orig.index);
          const rawPts = typeof match?.points === 'number' ? match.points : 0;
          const points = rawPts >= 0.75 ? 1 : rawPts >= 0.25 ? 0.5 : 0;
          const verdict: 'correct' | 'partial' | 'incorrect' =
            points === 1 ? 'correct' : points === 0.5 ? 'partial' : 'incorrect';
          return {
            index: orig.index,
            verdict,
            points,
            feedback: String(match?.feedback ?? 'Evaluated by AI examiner.').trim().slice(0, 300),
          };
        });

        const totalPoints = gradedItems.reduce((sum, item) => sum + item.points, 0);
        const totalQuestions = gradedItems.length;
        const recommendedScoreOutOf70 =
          Math.round(((totalPoints / Math.max(1, totalQuestions)) * 70) * 10) / 10;

        res.json({
          mode: 'cbt_review',
          recommendedCorrectCount: totalPoints,
          totalQuestions,
          recommendedScoreOutOf70,
          overallFeedback: String(parsed.overallFeedback ?? '').trim().slice(0, 800),
          summaryRemark: String(parsed.summaryRemark ?? '').trim().slice(0, 300),
          items: gradedItems,
        });
        return;
      } catch (err) {
        console.error('Gemini CBT grading error:', err);
        const message = err instanceof Error ? err.message : 'AI CBT grading failed';
        res.status(502).json({ error: `AI grading failed: ${message}` });
        return;
      }
    }

    // Mode: 'test_script' — 30% Continuous Assessment Test grading
    const rubricOrQuestions = typeof body.rubricOrQuestions === 'string' ? body.rubricOrQuestions.trim() : '';
    const studentResponseText = typeof body.studentResponseText === 'string' ? body.studentResponseText.trim() : '';
    const fileBase64 = typeof body.fileBase64 === 'string' ? body.fileBase64 : '';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
    const rawMaxMarks = Math.max(
      5,
      Math.min(100, Number(body.rawMaxMarks) || 30)
    );

    if (!studentResponseText && !fileBase64) {
      res.status(400).json({
        error: 'Provide the student test answers (text or uploaded PDF/photo script) to grade.',
      });
      return;
    }

    if (fileBase64 && !ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({
        error: 'Unsupported script file type. Upload a PDF, PNG, JPEG, or WebP document.',
      });
      return;
    }

    try {
      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (fileBase64) {
        parts.push({
          inlineData: {
            mimeType,
            data: fileBase64,
          },
        });
      }

      const promptText =
        `Subject: ${subject}${classId ? ` | Class: ${classId}` : ''} | Student: ${studentName}\n` +
        `Maximum Raw Marks for this Test: ${rawMaxMarks}\n\n` +
        (rubricOrQuestions
          ? `QUESTIONS / MARKING RUBRIC:\n${rubricOrQuestions.slice(0, 20000)}\n\n`
          : 'No separate rubric provided; grade accurately for subject correctness, clarity, and completeness.\n\n') +
        (studentResponseText
          ? `STUDENT WRITTEN TEST ANSWERS:\n${studentResponseText.slice(0, 30000)}`
          : 'Grade the student answers shown in the attached test script document.');

      parts.push({ text: promptText });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          systemInstruction:
            `You are an experienced school teacher grading a student's Continuous Assessment test worth ${rawMaxMarks} raw marks (which scales to the 30% Test component). ` +
            'Grade every question or rubric criterion fairly, award partial credit where appropriate, ensure the sum of marksAwarded equals rawScore and never exceeds maxMarks, and provide clear, constructive feedback.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              rawScore: {
                type: Type.NUMBER,
                description: `Total marks awarded out of ${rawMaxMarks}.`,
              },
              overallFeedback: {
                type: Type.STRING,
                description: 'Constructive 2-3 sentence summary of strengths and gaps.',
              },
              summaryRemark: {
                type: Type.STRING,
                description: 'Short 1-sentence remark (under 200 chars) suitable for the academic broadsheet.',
              },
              breakdown: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    criterion: {
                      type: Type.STRING,
                      description: 'Question number or rubric criterion graded.',
                    },
                    marksAwarded: {
                      type: Type.NUMBER,
                    },
                    maxMarks: {
                      type: Type.NUMBER,
                    },
                    feedback: {
                      type: Type.STRING,
                      description: 'Specific explanation for marks awarded.',
                    },
                  },
                  required: ['criterion', 'marksAwarded', 'maxMarks', 'feedback'],
                },
              },
            },
            required: ['rawScore', 'overallFeedback', 'summaryRemark', 'breakdown'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        rawScore?: number;
        overallFeedback?: string;
        summaryRemark?: string;
        breakdown?: Array<{
          criterion?: string;
          marksAwarded?: number;
          maxMarks?: number;
          feedback?: string;
        }>;
      };

      const sanitizedBreakdown = (Array.isArray(parsed.breakdown) ? parsed.breakdown : [])
        .slice(0, 50)
        .map((b, idx) => {
          const itemMax = Math.max(1, Number(b.maxMarks) || 5);
          const itemAwarded = Math.max(0, Math.min(itemMax, Number(b.marksAwarded) || 0));
          return {
            criterion: String(b.criterion ?? `Item ${idx + 1}`).trim().slice(0, 140),
            marksAwarded: Math.round(itemAwarded * 10) / 10,
            maxMarks: Math.round(itemMax * 10) / 10,
            feedback: String(b.feedback ?? '').trim().slice(0, 300),
          };
        });

      const rawScoreNum =
        typeof parsed.rawScore === 'number' && !Number.isNaN(parsed.rawScore)
          ? Math.max(0, Math.min(rawMaxMarks, parsed.rawScore))
          : sanitizedBreakdown.reduce((acc, b) => acc + b.marksAwarded, 0);
      const boundedRawScore = Math.round(Math.max(0, Math.min(rawMaxMarks, rawScoreNum)) * 10) / 10;
      const scaledScoreOutOf30 =
        Math.round(Math.max(0, Math.min(30, (boundedRawScore / rawMaxMarks) * 30)) * 10) / 10;

      res.json({
        mode: 'test_script',
        rawScore: boundedRawScore,
        rawMaxMarks,
        scaledScoreOutOf30,
        overallFeedback: String(parsed.overallFeedback ?? '').trim().slice(0, 800),
        summaryRemark: String(parsed.summaryRemark ?? '').trim().slice(0, 300),
        breakdown: sanitizedBreakdown,
      });
    } catch (err) {
      console.error('Gemini test grading error:', err);
      const message = err instanceof Error ? err.message : 'AI test grading failed';
      res.status(502).json({ error: `AI grading failed: ${message}` });
    }
  });

  if (isProduction) {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Meridian CBT server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
