import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import mammoth from 'mammoth';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveListenPort(): number {
  const portFlagIndex = process.argv.indexOf('--port');
  if (portFlagIndex !== -1 && process.argv[portFlagIndex + 1]) {
    const cliPort = Number(process.argv[portFlagIndex + 1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  const envPort = Number(process.env.PORT);
  if (Number.isFinite(envPort) && envPort > 0) return envPort;
  return 3000;
}

const PORT = resolveListenPort();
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
const NAME_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ADMIN_DATA_DIR = path.resolve(__dirname, '.data');
const ADMIN_CREDENTIAL_FILE = path.join(ADMIN_DATA_DIR, 'admin-account.json');
const ADMIN_LOGIN_WINDOW_MS = 5 * 60 * 1000;
const ADMIN_LOGIN_MAX_ATTEMPTS = 12;
const adminLoginAttempts = new Map<string, { count: number; resetAt: number }>();

function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s. Please try again.`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function generateContentWithRetry(
  ai: GoogleGenAI,
  params: Parameters<GoogleGenAI['models']['generateContent']>[0],
  timeoutMs = 110_000,
  label = 'AI processing'
) {
  const maxAttempts = 2;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withTimeout(ai.models.generateContent(params), timeoutMs, label);
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      const isRetryable =
        attempt < maxAttempts &&
        (msg.includes('429') ||
          msg.includes('503') ||
          msg.includes('unavailable') ||
          msg.includes('resource_exhausted') ||
          msg.includes('fetch') ||
          msg.includes('network') ||
          msg.includes('econnreset'));
      if (!isRetryable) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 1200 * attempt));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`${label} failed.`);
}

const DOCX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function normalizeUploadMimeType(rawMime: string, fileName: string): string {
  const mime = rawMime.trim().toLowerCase().split(';')[0];
  const ext = fileName.trim().toLowerCase();
  if (mime === 'image/jpg') return 'image/jpeg';
  if (mime === 'application/x-pdf') return 'application/pdf';
  if (mime && mime !== 'application/octet-stream') return mime;
  if (ext.endsWith('.pdf')) return 'application/pdf';
  if (ext.endsWith('.png')) return 'image/png';
  if (ext.endsWith('.jpg') || ext.endsWith('.jpeg')) return 'image/jpeg';
  if (ext.endsWith('.webp')) return 'image/webp';
  if (ext.endsWith('.heic')) return 'image/heic';
  if (ext.endsWith('.heif')) return 'image/heif';
  if (ext.endsWith('.docx')) return DOCX_MIME_TYPE;
  return mime;
}

async function extractDocxText(fileBase64: string): Promise<string> {
  const buffer = Buffer.from(fileBase64, 'base64');
  if (buffer.length === 0) {
    throw new Error('Uploaded Word document is empty.');
  }
  const result = await mammoth.extractRawText({ buffer });
  return (result.value || '').trim();
}

function parseGeminiJson<T>(rawText: string | undefined, label: string): T {
  let cleaned = (rawText ?? '').trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }
  if (!cleaned) {
    throw new Error(`${label} returned an empty response. Please try a clearer image, PDF, or text sheet.`);
  }
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const firstBracket = cleaned.indexOf('[');
    const startIdx =
      firstBrace >= 0 && firstBracket >= 0
        ? Math.min(firstBrace, firstBracket)
        : Math.max(firstBrace, firstBracket);
    if (startIdx >= 0) {
      const endChar = cleaned[startIdx] === '[' ? ']' : '}';
      const endIdx = cleaned.lastIndexOf(endChar);
      if (endIdx > startIdx) {
        try {
          return JSON.parse(cleaned.slice(startIdx, endIdx + 1)) as T;
        } catch {
          // Fall through
        }
      }
    }
    throw new Error(`${label} returned malformed output. Please try uploading again.`);
  }
}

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
  questionType: 'obj' | 'fill_in_gap' | 'written';
  prompt: string;
  options: string[];
  correctIndex: number;
  acceptedAnswers: string[];
  markingScheme: string;
  explanation: string;
}

function splitCsvRow(line: string): string[] {
  const cols: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cols.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cols.push(current.trim());
  return cols;
}

function ensureMinPromptLength(prompt: string): string {
  const clean = prompt.trim();
  if (clean.length >= 3) return clean.slice(0, 2000);
  if (clean.length === 0) return '';
  return `Question: ${clean}`.slice(0, 2000);
}

function tryStructuredParse(
  rawText: string,
  fileName?: string,
  questionMode: 'mixed' | 'obj' | 'fill_in_gap' | 'written' = 'mixed'
): ParsedQuestion[] | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. JSON array format
  if (trimmed.startsWith('[') || fileName?.toLowerCase().endsWith('.json')) {
    try {
      const parsed = JSON.parse(trimmed) as Array<Record<string, unknown>>;
      if (Array.isArray(parsed) && parsed.length > 0) {
        const mapped = parsed
          .map((item): ParsedQuestion | null => {
            const prompt = ensureMinPromptLength(String(item.prompt ?? item.question ?? ''));
            if (!prompt) return null;

            const explicitType = String(item.questionType ?? item.type ?? '').toLowerCase();
            const markingScheme = String(item.markingScheme ?? item.rubric ?? '').trim().slice(0, 2000);
            const rawOpts = Array.isArray(item.options)
              ? item.options.map((o) => String(o).trim()).filter(Boolean)
              : [
                  String(item.optionA ?? item.a ?? item.A ?? '').trim(),
                  String(item.optionB ?? item.b ?? item.B ?? '').trim(),
                  String(item.optionC ?? item.c ?? item.C ?? '').trim(),
                  String(item.optionD ?? item.d ?? item.D ?? '').trim(),
                ].filter(Boolean);

            const isWritten =
              explicitType === 'written' ||
              explicitType === 'essay' ||
              explicitType === 'theory' ||
              explicitType === 'short_answer';

            if (isWritten) {
              const rawAccepted = Array.isArray(item.acceptedAnswers)
                ? item.acceptedAnswers.map((a) => String(a).trim()).filter(Boolean)
                : String(item.answer ?? item.keywords ?? '')
                    .split(',')
                    .map((a) => a.trim())
                    .filter(Boolean);
              return {
                questionType: 'written',
                prompt,
                options: [],
                correctIndex: -1,
                acceptedAnswers: rawAccepted.slice(0, 10),
                markingScheme: markingScheme || rawAccepted.join('; '),
                explanation: String(item.explanation ?? '').trim().slice(0, 1000),
              };
            }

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
                markingScheme,
                explanation: String(item.explanation ?? '').trim().slice(0, 1000),
              };
            }

            if (rawOpts.length < 4) return null;
            let correctIndex = 0;
            if (typeof item.correctIndex === 'number' && item.correctIndex >= 0 && item.correctIndex <= 3) {
              correctIndex = Math.round(item.correctIndex);
            } else {
              const ans = String(item.answer ?? item.correct ?? 'A').trim().toUpperCase();
              const letterIdx = ['A', 'B', 'C', 'D'].indexOf(ans.charAt(0));
              correctIndex = letterIdx >= 0 ? letterIdx : 0;
            }
            return {
              questionType: 'obj',
              prompt,
              options: [
                rawOpts[0].slice(0, 500),
                rawOpts[1].slice(0, 500),
                rawOpts[2].slice(0, 500),
                rawOpts[3].slice(0, 500),
              ],
              correctIndex,
              acceptedAnswers: [],
              markingScheme,
              explanation: String(item.explanation ?? '').trim().slice(0, 1000),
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
      const cols = splitCsvRow(lines[i]);
      if (i === 0 && cols[0].toLowerCase().includes('question')) continue;
      if (cols.length >= 6 && cols[0]) {
        const prompt = ensureMinPromptLength(cols[0]);
        if (!prompt) continue;
        const hasAllOpts = cols[1] && cols[2] && cols[3] && cols[4];
        if (!hasAllOpts && cols[5]) {
          const accepted = cols[5].split('|').map((s) => s.trim()).filter(Boolean).slice(0, 10);
          if (accepted.length === 0) continue;
          results.push({
            questionType: 'fill_in_gap',
            prompt,
            options: [],
            correctIndex: -1,
            acceptedAnswers: accepted,
            markingScheme: (cols[7] ?? '').slice(0, 2000),
            explanation: (cols[6] ?? '').slice(0, 1000),
          });
        } else if (hasAllOpts) {
          const ans = cols[5].toUpperCase();
          const idx = ['A', 'B', 'C', 'D'].indexOf(ans.charAt(0));
          const numIdx = Number.isInteger(Number(ans)) ? Number(ans) : -1;
          const correctIndex = idx >= 0 ? idx : numIdx >= 0 && numIdx <= 3 ? numIdx : 0;
          results.push({
            questionType: 'obj',
            prompt,
            options: [
              cols[1].slice(0, 500),
              cols[2].slice(0, 500),
              cols[3].slice(0, 500),
              cols[4].slice(0, 500),
            ],
            correctIndex,
            acceptedAnswers: [],
            markingScheme: (cols[7] ?? '').slice(0, 2000),
            explanation: (cols[6] ?? '').slice(0, 1000),
          });
        }
      }
    }
    if (results.length > 0) return results;
  }

  // 3. Rigid numbered Q&A plain-text blocks (only when starting directly with Question 1 and no passage header)
  if (/^\s*(?:Q(?:uestion)?\s*)?1[.)]\s+/i.test(trimmed)) {
    const blocks = trimmed
      .split(/\n(?=\s*(?:Q(?:uestion)?\s*)?\d{1,3}[.)]\s+)/i)
      .map((b) => b.trim())
      .filter(Boolean);

    if (blocks.length >= 1) {
      const parsedBlocks: ParsedQuestion[] = [];
      let allClean = true;

      for (const block of blocks) {
        const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (lines.length < 2) {
          allClean = false;
          break;
        }
        const firstLine = lines[0].replace(/^(?:Q(?:uestion)?\s*)?\d{1,3}[.)]\s+/i, '').trim();
        const opts: Record<string, string> = {};
        let answerLine = '';
        let markingLine = '';
        let explanationLine = '';
        const extraPromptLines: string[] = [];

        for (let i = 1; i < lines.length; i++) {
          const line = lines[i];
          const optMatch = line.match(/^\(?([A-D])\)?[.)]\s+(.+)$/i);
          if (optMatch) {
            opts[optMatch[1].toUpperCase()] = optMatch[2].trim();
            continue;
          }
          const ansMatch = line.match(/^(?:Answer|Ans|Correct(?:\s+Answer)?)\s*:\s*(.+)$/i);
          if (ansMatch) {
            answerLine = ansMatch[1].trim();
            continue;
          }
          const schemeMatch = line.match(/^(?:Marking\s*Scheme|Rubric)\s*:\s*(.+)$/i);
          if (schemeMatch) {
            markingLine = schemeMatch[1].trim();
            continue;
          }
          const expMatch = line.match(/^Explanation\s*:\s*(.+)$/i);
          if (expMatch) {
            explanationLine = expMatch[1].trim();
            continue;
          }
          if (Object.keys(opts).length === 0 && !answerLine && !markingLine) {
            extraPromptLines.push(line);
          } else {
            allClean = false;
            break;
          }
        }

        if (!allClean) break;
        const fullPrompt = ensureMinPromptLength([firstLine, ...extraPromptLines].join(' ').trim());
        if (!fullPrompt) {
          allClean = false;
          break;
        }

        if (opts.A && opts.B && opts.C && opts.D && answerLine) {
          const letter = answerLine.trim().toUpperCase().charAt(0);
          const idx = ['A', 'B', 'C', 'D'].indexOf(letter);
          if (idx < 0) {
            allClean = false;
            break;
          }
          parsedBlocks.push({
            questionType: 'obj',
            prompt: fullPrompt,
            options: [
              opts.A.slice(0, 500),
              opts.B.slice(0, 500),
              opts.C.slice(0, 500),
              opts.D.slice(0, 500),
            ],
            correctIndex: idx,
            acceptedAnswers: [],
            markingScheme: markingLine.slice(0, 2000),
            explanation: explanationLine.slice(0, 1000),
          });
        } else if (
          Object.keys(opts).length === 0 &&
          markingLine &&
          /^written\s+response\s*:/i.test(fullPrompt)
        ) {
          const cleanWrittenPrompt = ensureMinPromptLength(
            fullPrompt.replace(/^written\s+response\s*:\s*/i, '')
          );
          if (!cleanWrittenPrompt) {
            allClean = false;
            break;
          }
          parsedBlocks.push({
            questionType: 'written',
            prompt: cleanWrittenPrompt,
            options: [],
            correctIndex: -1,
            acceptedAnswers: [],
            markingScheme: markingLine.slice(0, 2000),
            explanation: explanationLine.slice(0, 1000),
          });
        } else if (
          Object.keys(opts).length === 0 &&
          answerLine &&
          (/^fill\s+in\s+the\s+gap\s*:/i.test(fullPrompt) || /_{3,}/.test(fullPrompt))
        ) {
          const cleanGapPrompt = ensureMinPromptLength(
            fullPrompt.replace(/^fill\s+in\s+the\s+gap\s*:\s*/i, '')
          );
          const accepted = answerLine
            .split(',')
            .map((a) => a.trim().slice(0, 300))
            .filter(Boolean)
            .slice(0, 10);
          if (!cleanGapPrompt || accepted.length === 0) {
            allClean = false;
            break;
          }
          parsedBlocks.push({
            questionType: 'fill_in_gap',
            prompt: cleanGapPrompt,
            options: [],
            correctIndex: -1,
            acceptedAnswers: accepted,
            markingScheme: markingLine.slice(0, 2000),
            explanation: explanationLine.slice(0, 1000),
          });
        } else {
          allClean = false;
          break;
        }
      }

      if (
        allClean &&
        parsedBlocks.length === blocks.length &&
        (questionMode === 'mixed' || parsedBlocks.every((q) => q.questionType === questionMode))
      ) {
        return parsedBlocks;
      }
    }
  }

  return null;
}

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/heic',
  'image/heif',
  DOCX_MIME_TYPE,
]);

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.use('/api', (req, res, next) => {
    res.setTimeout(240_000);
    req.setTimeout(240_000);
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.post('/api/auth/name-session', (req, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      uid?: unknown;
      displayName?: unknown;
      role?: unknown;
    };
    const rawUid = typeof body.uid === 'string' ? body.uid.trim() : '';
    const rawDisplayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    const rawRole = typeof body.role === 'string' ? body.role.trim().toLowerCase() : '';
    const role: 'student' | 'teacher' | null =
      rawRole === 'student' || rawRole === 'teacher' ? rawRole : null;

    const displayName = rawDisplayName.slice(0, 100);
    if (!displayName || !role) {
      res.status(400).json({ error: 'Valid name and role (student or teacher) are required.' });
      return;
    }

    const cleanedUid = rawUid
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 120);
    const uid =
      cleanedUid.length >= 3
        ? cleanedUid
        : `${role === 'teacher' ? 'tch' : 'stu'}_${
            displayName
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '_')
              .replace(/^_+|_+$/g, '') || 'user'
          }`.slice(0, 120);

    const token = issueNameSessionToken({ uid, displayName, role });
    res.json({ token, uid, displayName, role });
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

    let text = typeof body.text === 'string' ? body.text : '';
    let fileBase64 = typeof body.fileBase64 === 'string' ? body.fileBase64 : '';
    const rawMimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
    const fileName = typeof body.fileName === 'string' ? body.fileName : '';
    let mimeType = normalizeUploadMimeType(rawMimeType, fileName);
    const subject = typeof body.subject === 'string' ? body.subject : 'General';
    const classId = typeof body.classId === 'string' ? body.classId : '';
    const questionMode =
      body.questionMode === 'obj' ||
      body.questionMode === 'fill_in_gap' ||
      body.questionMode === 'written'
        ? body.questionMode
        : 'mixed';

    if (!text.trim() && !fileBase64) {
      res.status(400).json({ error: 'Please paste question text or upload a valid question file or photo.' });
      return;
    }

    if (fileBase64 && !ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({ error: 'Unsupported file type. Upload a PDF, DOCX, TXT, CSV, JSON, PNG, JPEG, WebP, or HEIC image.' });
      return;
    }

    // Extract text from Word .docx files on the server
    if (fileBase64 && mimeType === DOCX_MIME_TYPE) {
      try {
        const docxText = await extractDocxText(fileBase64);
        if (!docxText) {
          res.status(422).json({ error: 'No readable text was found inside that Word (.docx) document. If it contains scanned images, save it as a PDF or upload screenshots.' });
          return;
        }
        text = [docxText, text.trim()].filter(Boolean).join('\n\n');
        fileBase64 = '';
        mimeType = 'text/plain';
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Could not read Word (.docx) document.';
        res.status(422).json({ error: `Word document extraction failed: ${message}` });
        return;
      }
    }

    // Check deterministic structured parser for explicit JSON, CSV, or cleanly numbered Q&A text
    if (text.trim() && !fileBase64) {
      const structured = tryStructuredParse(text, fileName, questionMode);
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
        error: 'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets, or upload a structured CSV/JSON/numbered TXT file.',
      });
      return;
    }

    try {
      const ai = createGeminiClient(apiKey);

      const isImageInput = mimeType.startsWith('image/');

      const modeInstruction =
        questionMode === 'fill_in_gap'
          ? 'Convert ALL questions into Fill-in-the-Gap format (questionType: "fill_in_gap"). Set options to [] and correctIndex to -1, provide 1-4 concise acceptedAnswers, and provide a short markingScheme note if helpful.'
          : questionMode === 'obj'
          ? 'Convert ALL questions into 4-option Objective format (questionType: "obj") with 4 options and correctIndex (0-3), acceptedAnswers: [], and markingScheme: "".'
          : questionMode === 'written'
          ? 'Convert ALL questions into Written / Free-Response format (questionType: "written") with options: [], correctIndex: -1, acceptedAnswers: [] (or 1-4 core keywords), and a detailed markingScheme listing the key points and acceptable concepts required for grading.'
          : 'Auto-detect each question format accurately: (1) if a question has A/B/C/D options, output questionType: "obj" with 4 options, correctIndex (0-3), acceptedAnswers: [], markingScheme: ""; (2) if a question is a blank-completion / single-word or short phrase gap question (e.g. contains ____), output questionType: "fill_in_gap" with options: [], correctIndex: -1, acceptedAnswers (1-4 valid short answers), and markingScheme: ""; (3) if a question asks students to explain, describe, discuss, state reasons, compare, solve step-by-step, or write a sentence/paragraph response, output questionType: "written" with options: [], correctIndex: -1, acceptedAnswers: [1-3 key concepts], and a clear markingScheme describing the scoring criteria and expected key points.';

      const pictureGuidance = isImageInput
        ? ' This input is a PICTURE/PHOTO/SCAN (which may show a printed worksheet, textbook page, whiteboard, or handwritten questions). Carefully transcribe all text, mathematical notation, chemical formulas, and tables accurately. If a question refers to a diagram, graph, or figure in the image, include a clear concise description of the visual details inside the question prompt so students can answer it cleanly in the CBT.'
        : '';

      const systemInstruction =
        'You are an academic exam parser. Extract any shared comprehension or reading passage AND every question from the provided teacher document or picture into clean structured CBT JSON supporting Objective (obj), Fill-in-the-Gap (fill_in_gap), and Written Free-Response (written) formats.' +
        pictureGuidance +
        ' If the source includes a reading passage, comprehension text, story, or poem before or alongside the questions, copy its complete verbatim readable text (preserving paragraph breaks) into comprehensionPassage and a short heading into passageTitle; otherwise set both to "". ' +
        modeInstruction +
        ' Each question item MUST include: questionType ("obj", "fill_in_gap", or "written"), prompt (clean question text without leading numbers like "1."), options (4 choice strings for "obj", or [] otherwise), ' +
        'correctIndex (0-3 for "obj", or -1 otherwise), acceptedAnswers (1-4 short answers for "fill_in_gap", optional keywords for "written", or [] for "obj"), markingScheme (clear rubric/scoring key points especially for "written" questions, or "" if none), and explanation (1 concise sentence). ' +
        'Do not invent unrelated questions; faithfully extract all questions present in the input.';

      const userPrompt = `Subject: ${subject}${classId ? ` | Class: ${classId}` : ''} | Requested Mode: ${questionMode}\n${
        isImageInput
          ? 'Analyze this uploaded picture/photo and convert every visible question (plus any reading passage or marking scheme) into structured CBT questions.'
          : 'Extract any comprehension passage and convert the uploaded exam material into structured CBT questions.'
      }`;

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

      const response = await generateContentWithRetry(
        ai,
        {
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
                      description: 'One of "obj", "fill_in_gap", or "written".',
                    },
                    prompt: {
                      type: Type.STRING,
                      description: 'Clean question text without leading question numbers.',
                    },
                    options: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description: '4 answer choices for "obj", or empty array [] for "fill_in_gap" and "written".',
                    },
                    correctIndex: {
                      type: Type.INTEGER,
                      description: '0-based index (0-3) for "obj", or -1 for "fill_in_gap" and "written".',
                    },
                    acceptedAnswers: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description: 'Accepted short answers for "fill_in_gap", optional key terms for "written", or [] for "obj".',
                    },
                    markingScheme: {
                      type: Type.STRING,
                      description: 'Key marking points and acceptable equivalence criteria for "written" or "fill_in_gap" grading.',
                    },
                    explanation: {
                      type: Type.STRING,
                      description: 'Brief explanation for why the answer is correct.',
                    },
                  },
                  required: ['questionType', 'prompt', 'options', 'correctIndex', 'acceptedAnswers', 'markingScheme', 'explanation'],
                },
              },
            },
            required: ['passageTitle', 'comprehensionPassage', 'questions'],
          },
        },
      },
      120_000,
      'Question extraction'
      );

      type RawExtractedQuestion = {
        questionType?: string;
        prompt?: string;
        options?: string[];
        correctIndex?: number;
        acceptedAnswers?: string[];
        markingScheme?: string;
        explanation?: string;
      };
      const parsedObj = parseGeminiJson<
        | {
            passageTitle?: string;
            comprehensionPassage?: string;
            questions?: RawExtractedQuestion[];
          }
        | RawExtractedQuestion[]
      >(response.text, 'Question extraction');

      const rawQuestions = Array.isArray(parsedObj) ? parsedObj : parsedObj.questions || [];
      const passageTitle = Array.isArray(parsedObj)
        ? ''
        : String(parsedObj.passageTitle ?? '').trim().slice(0, 160);
      const comprehensionPassage = Array.isArray(parsedObj)
        ? ''
        : String(parsedObj.comprehensionPassage ?? '').trim().slice(0, 30000);

      const sanitized: ParsedQuestion[] = (Array.isArray(rawQuestions) ? rawQuestions : [])
        .map((q): ParsedQuestion | null => {
          const prompt = ensureMinPromptLength(String(q.prompt ?? ''));
          if (!prompt) return null;

          const opts = Array.isArray(q.options)
            ? q.options.map((o) => String(o).trim()).filter(Boolean)
            : [];
          const accepted = Array.isArray(q.acceptedAnswers)
            ? q.acceptedAnswers.map((a) => String(a).trim()).filter(Boolean)
            : [];
          const markingScheme = String(q.markingScheme ?? '').trim().slice(0, 2000);

          const wantsWritten =
            questionMode === 'written' ||
            (questionMode === 'mixed' && q.questionType === 'written');

          if (wantsWritten) {
            return {
              questionType: 'written',
              prompt,
              options: [],
              correctIndex: -1,
              acceptedAnswers: accepted.slice(0, 10).map((a) => a.slice(0, 300)),
              markingScheme:
                markingScheme ||
                (accepted.length > 0
                  ? `Key expected points: ${accepted.join(', ')}`
                  : String(q.explanation ?? '').trim().slice(0, 1000)) ||
                'Award marks for accurate conceptual explanation and supporting details.',
              explanation: String(q.explanation ?? '').trim().slice(0, 1000),
            };
          }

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
              prompt,
              options: [],
              correctIndex: -1,
              acceptedAnswers: fallbackAns.slice(0, 10).map((a) => a.slice(0, 300)),
              markingScheme,
              explanation: String(q.explanation ?? '').trim().slice(0, 1000),
            };
          }

          if (opts.length < 2) return null;
          while (opts.length < 4) {
            opts.push(`Option ${['A', 'B', 'C', 'D'][opts.length]}`);
          }
          const idx =
            typeof q.correctIndex === 'number' &&
            Number.isFinite(q.correctIndex) &&
            q.correctIndex >= 0 &&
            q.correctIndex <= 3
              ? Math.round(q.correctIndex)
              : 0;
          return {
            questionType: 'obj',
            prompt,
            options: [
              opts[0].slice(0, 500),
              opts[1].slice(0, 500),
              opts[2].slice(0, 500),
              opts[3].slice(0, 500),
            ],
            correctIndex: idx,
            acceptedAnswers: [],
            markingScheme,
            explanation: String(q.explanation ?? '').trim().slice(0, 1000),
          };
        })
        .filter((q): q is ParsedQuestion => q !== null)
        .slice(0, 200);

      if (sanitized.length === 0) {
        res.status(422).json({ error: 'No valid questions could be extracted from that image or document.' });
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
      fileName?: unknown;
      subject?: unknown;
    };

    const text = typeof body.text === 'string' ? body.text.trim() : '';
    const fileBase64 = typeof body.fileBase64 === 'string' ? body.fileBase64 : '';
    const rawMimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
    const fileName = typeof body.fileName === 'string' ? body.fileName : '';
    const mimeType = normalizeUploadMimeType(rawMimeType, fileName);
    const subject = typeof body.subject === 'string' ? body.subject.trim() : 'English Language';

    if (!text && !fileBase64) {
      res.status(400).json({ error: 'Provide passage text or upload a passage file (PDF, DOCX, image, TXT, or MD).' });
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
      res.status(400).json({ error: 'Unsupported passage file type. Upload a PDF, DOCX, PNG, JPEG, WebP, TXT, or MD file.' });
      return;
    }

    if (mimeType === DOCX_MIME_TYPE) {
      try {
        const docxText = await extractDocxText(fileBase64);
        if (!docxText) {
          res.status(422).json({ error: 'No readable passage text was found in that Word (.docx) document.' });
          return;
        }
        res.json({
          passageTitle: '',
          comprehensionPassage: docxText.slice(0, 30000),
          method: 'docx',
        });
        return;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Word document extraction failed';
        res.status(422).json({ error: `Passage extraction failed: ${message}` });
        return;
      }
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server to read PDF/image passages. Paste the passage text or upload a TXT/MD/DOCX file instead.',
      });
      return;
    }

    try {
      const ai = createGeminiClient(apiKey);

      const response = await generateContentWithRetry(
        ai,
        {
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
      },
      110_000,
      'Passage extraction'
      );

      const parsed = parseGeminiJson<{
        passageTitle?: string;
        comprehensionPassage?: string;
      }>(response.text, 'Passage extraction');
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
      maxMarks?: unknown;
      items?: unknown;
    };

    const subject = typeof body.subject === 'string' ? body.subject.trim() : 'General';
    const classId = typeof body.classId === 'string' ? body.classId.trim() : '';
    const studentName = typeof body.studentName === 'string' ? body.studentName.trim() : caller.displayName;
    const comprehensionPassage =
      typeof body.comprehensionPassage === 'string' ? body.comprehensionPassage.trim().slice(0, 20000) : '';
    const allowAiSemantic = body.allowAiSemantic !== false;
    const maxMarks = Math.max(10, Math.min(100, Number(body.maxMarks) || 70));

    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'No exam questions provided for auto-grading.' });
      return;
    }

    interface AutoGradeInputItem {
      index: number;
      questionType: 'obj' | 'fill_in_gap' | 'written';
      prompt: string;
      options: string[];
      correctIndex: number;
      acceptedAnswers: string[];
      markingScheme: string;
      studentAnswer: string;
    }

    const normalizedItems: AutoGradeInputItem[] = rawItems.slice(0, 200).map((raw, idx) => {
      const rec = raw as Record<string, unknown>;
      const qType: 'obj' | 'fill_in_gap' | 'written' =
        rec.questionType === 'written'
          ? 'written'
          : rec.questionType === 'fill_in_gap'
            ? 'fill_in_gap'
            : 'obj';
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
        markingScheme: String(rec.markingScheme ?? '').slice(0, 2000),
        studentAnswer: String(rec.studentAnswer ?? '').slice(0, 2500),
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
      questionType: 'fill_in_gap' | 'written';
      prompt: string;
      markingScheme: string;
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
      } else if (item.questionType === 'written') {
        const typedNorm = normalizeGapAnswerServer(item.studentAnswer);
        if (!typedNorm) {
          gradedMap.set(item.index, {
            index: item.index,
            verdict: 'incorrect',
            points: 0,
            feedback: 'No written response submitted.',
          });
        } else {
          aiQueue.push({
            index: item.index,
            questionType: 'written',
            prompt: item.prompt,
            markingScheme: item.markingScheme,
            expectedAnswers: item.acceptedAnswers.join(' / '),
            studentAnswer: item.studentAnswer.trim(),
          });
          gradedMap.set(item.index, {
            index: item.index,
            verdict: 'partial',
            points: 0,
            feedback: 'Pending teacher or AI marking-scheme review.',
          });
        }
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
              questionType: 'fill_in_gap',
              prompt: item.prompt,
              markingScheme: item.markingScheme,
              expectedAnswers: item.acceptedAnswers.join(' / '),
              studentAnswer: item.studentAnswer.trim(),
            });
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

    const quantizeCorrelationPoints = (raw: number, verdict?: string, sincerity?: string): number => {
      if (sincerity === 'insincere') return 0;
      if (sincerity === 'sincere' && (verdict === 'correct' || raw >= 0.75)) return 1;
      if (raw >= 0.85) return 1;
      if (raw >= 0.625) return 0.75;
      if (raw >= 0.375) return 0.5;
      if (raw >= 0.15) return 0.25;
      return 0;
    };

    const apiKey = process.env.GEMINI_API_KEY;
    if (allowAiSemantic && aiQueue.length > 0 && apiKey) {
      try {
        const ai = createGeminiClient(apiKey);

        const passageBlock = comprehensionPassage
          ? `COMPREHENSION PASSAGE:\n${comprehensionPassage}\n\n`
          : '';

        const response = await generateContentWithRetry(
          ai,
          {
            model: 'gemini-4-hydrogen',
            contents: {
            parts: [
              {
                text:
                  `Subject: ${subject}${classId ? ` | Class: ${classId}` : ''} | Student: ${studentName}\n` +
                  `${passageBlock}` +
                  `Evaluate each student response below by first sensing SINCERITY and measuring whether it meaningfully relates to or answers the question asked (also referencing markingScheme, expectedAnswers, and passage if provided).\n\n` +
                  `SINCERITY & RELEVANCE GRADING POLICY (CRITICAL):\n` +
                  `1. SENSE SINCERITY: Check whether the student made a genuine, honest, good-faith attempt to respond (sincere) versus writing gibberish ("asdf"), spam, "idk", blank filler, or merely copy-pasting the question prompt back (insincere).\n` +
                  `2. MARK SINCERE & RELEVANT ANSWERS CORRECT: Whenever the student response is sincere AND meaningfully relates to or answers the question asked—irrespective of exact textbook phrasing, informal or everyday wording, different valid angle/example, or minor spelling/grammar mistakes—mark the student CORRECT (verdict: "correct", points: 1, sincerity: "sincere").\n` +
                  `3. PARTIAL CREDIT: Award 0.75 or 0.5 ("partial") only when sincere effort is present but the answer is incomplete or only tangentially touches the question without actually answering it.\n` +
                  `4. INCORRECT (0): Award 0.0 ("incorrect") ONLY when the response is insincere (gibberish, spam, question-copying, "idk"), completely off-topic/unrelated to the question asked, or directly contradicts the core truth of the question.\n` +
                  `5. Explain briefly in feedback how the student's response showed sincerity and related to/answered the question.\n\n` +
                  `ITEMS TO AUTO-GRADE:\n${JSON.stringify(aiQueue, null, 2)}`,
              },
            ],
          },
          config: {
            systemInstruction:
              'You are a perceptive, encouraging academic examiner who senses student sincerity and topical relevance. Mark a student CORRECT (1.0, "correct") irrespective of phrasing as long as their response is sincere and meaningfully relates to or answers the question asked. Only withhold full credit for insincere/gibberish/copied-question entries or genuinely unrelated answers. Return valid JSON matching the schema.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                overallFeedback: {
                  type: Type.STRING,
                  description: 'Concise 1-2 sentence encouraging summary noting student effort, sincerity, and understanding.',
                },
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      index: { type: Type.INTEGER },
                      sincerity: {
                        type: Type.STRING,
                        description: 'One of "sincere", "partial_effort", or "insincere".',
                      },
                      verdict: {
                        type: Type.STRING,
                        description: 'One of "correct", "partial", or "incorrect".',
                      },
                      points: {
                        type: Type.NUMBER,
                        description: 'Score: 1 (if sincere and relates to or answers the question), 0.75, 0.5, 0.25, or 0.',
                      },
                      feedback: {
                        type: Type.STRING,
                        description: 'Brief justification noting sincerity and relevance/answer correlation.',
                      },
                    },
                    required: ['index', 'sincerity', 'verdict', 'points', 'feedback'],
                  },
                },
              },
              required: ['overallFeedback', 'items'],
            },
          },
        },
        75_000,
        'CBT auto-grading'
        );

        const parsed = JSON.parse((response.text ?? '{}').trim()) as {
          overallFeedback?: string;
          items?: Array<{
            index?: number;
            sincerity?: string;
            verdict?: string;
            points?: number;
            feedback?: string;
          }>;
        };

        if (Array.isArray(parsed.items)) {
          for (const aiItem of parsed.items) {
            if (typeof aiItem.index !== 'number' || !gradedMap.has(aiItem.index)) continue;
            const rawPts = typeof aiItem.points === 'number' ? aiItem.points : 0;
            const points = quantizeCorrelationPoints(
              rawPts,
              typeof aiItem.verdict === 'string' ? aiItem.verdict.toLowerCase() : undefined,
              typeof aiItem.sincerity === 'string' ? aiItem.sincerity.toLowerCase() : undefined
            );
            const verdict: 'correct' | 'partial' | 'incorrect' =
              points === 1 ? 'correct' : points > 0 ? 'partial' : 'incorrect';
            gradedMap.set(aiItem.index, {
              index: aiItem.index,
              verdict,
              points,
              feedback: String(aiItem.feedback ?? 'Evaluated for sincerity and topical relevance.').trim().slice(0, 280),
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
      Math.round(orderedItems.reduce((sum, item) => sum + item.points, 0) * 100) / 100;
    const totalQuestions = normalizedItems.length;
    const examScore = Math.round(((totalPoints / Math.max(1, totalQuestions)) * maxMarks) * 10) / 10;

    res.json({
      correctCount: Math.round(totalPoints * 10) / 10,
      totalQuestions,
      examScore,
      maxMarks,
      gradedByAi,
      overallFeedback:
        overallFeedback ||
        (gradedByAi
          ? 'Responses were evaluated for sincerity and relevance to the questions asked.'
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
      maxMarks?: unknown;
      cbtItems?: unknown;
    };

    const mode = body.mode === 'cbt_review' ? 'cbt_review' : 'test_script';
    const subject = typeof body.subject === 'string' ? body.subject.trim() : 'General';
    const classId = typeof body.classId === 'string' ? body.classId.trim() : '';
    const studentName = typeof body.studentName === 'string' ? body.studentName.trim() : 'Student';
    const assessmentMaxMarks = Math.max(10, Math.min(100, Number(body.maxMarks) || 70));

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets to enable AI grading.',
      });
      return;
    }

    const ai = createGeminiClient(apiKey);

    if (mode === 'cbt_review') {
      const rawItems = Array.isArray(body.cbtItems) ? body.cbtItems : [];
      if (rawItems.length === 0) {
        res.status(400).json({ error: 'No CBT questions/answers provided for AI grading.' });
        return;
      }

      const itemsPayload = rawItems.slice(0, 100).map((it, i) => {
        const rec = it as Record<string, unknown>;
        const qType: 'obj' | 'fill_in_gap' | 'written' =
          rec.questionType === 'written'
            ? 'written'
            : rec.questionType === 'fill_in_gap'
              ? 'fill_in_gap'
              : 'obj';
        return {
          index: typeof rec.index === 'number' ? rec.index : i + 1,
          questionType: qType,
          prompt: String(rec.prompt ?? '').slice(0, 1000),
          correctAnswer: String(rec.correctAnswer ?? '').slice(0, 600),
          markingScheme: String(rec.markingScheme ?? '').slice(0, 1500),
          studentAnswer: String(rec.studentAnswer ?? '').slice(0, 2500),
        };
      });

      const quantizePoints = (raw: number, verdict?: string, sincerity?: string): number => {
        if (sincerity === 'insincere') return 0;
        if (sincerity === 'sincere' && (verdict === 'correct' || raw >= 0.75)) return 1;
        if (raw >= 0.85) return 1;
        if (raw >= 0.625) return 0.75;
        if (raw >= 0.375) return 0.5;
        if (raw >= 0.15) return 0.25;
        return 0;
      };

      try {
        const response = await generateContentWithRetry(
          ai,
          {
            model: 'gemini-4-hydrogen',
            contents: {
            parts: [
              {
                text:
                  `Subject: ${subject} | Class: ${classId} | Student: ${studentName}\n` +
                  `Evaluate each submitted CBT/assessment answer below by sensing SINCERITY and whether the response relates to or answers the question asked (alongside markingScheme and answer key when present).\n` +
                  `For Objective (obj) items: exact choice match determines 1 or 0.\n` +
                  `For Fill-in-the-Gap (fill_in_gap) and Written (written) items, apply SINCERITY & RELEVANCE GRADING:\n` +
                  `- Sense Sincerity: distinguish genuine, honest student attempts (sincere) from blank answers, gibberish ("asdf"), "idk", spam, or echoing the question prompt back (insincere).\n` +
                  `- Mark Sincere & Relevant Responses CORRECT (1.0, "correct"): irrespective of wording, format, informal language, alternative reasoning, or minor spelling slips, mark the student correct as long as their response is sincere AND relates to or answers the question asked.\n` +
                  `- Reserve partial credit (0.75 / 0.5 / 0.25) only for sincere responses that barely touch the topic without answering it, and 0 ONLY for blank/insincere/completely unrelated or contradictory entries.\n` +
                  `- Explain briefly in item feedback how sincerity and topical relevance were evaluated.\n\n` +
                  `SUBMISSION ITEMS:\n${JSON.stringify(itemsPayload, null, 2)}`,
              },
            ],
          },
          config: {
            systemInstruction:
              'You are a perceptive academic examiner who senses student sincerity and topical relevance. Mark a student CORRECT (1.0, "correct") irrespective of phrasing whenever their response is sincere and meaningfully relates to or answers the question asked. Return structured JSON matching the schema strictly.',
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
                      sincerity: {
                        type: Type.STRING,
                        description: 'One of: "sincere", "partial_effort", or "insincere".',
                      },
                      verdict: {
                        type: Type.STRING,
                        description: 'One of: "correct", "partial", or "incorrect".',
                      },
                      points: {
                        type: Type.NUMBER,
                        description: 'Score: 1 (sincere and relates to/answers the question), 0.75, 0.5, 0.25, or 0.',
                      },
                      feedback: {
                        type: Type.STRING,
                        description: 'Specific justification citing sincerity and question relevance.',
                      },
                    },
                    required: ['index', 'sincerity', 'verdict', 'points', 'feedback'],
                  },
                },
              },
              required: ['overallFeedback', 'summaryRemark', 'items'],
            },
          },
        },
        110_000,
        'AI CBT review grading'
        );

        const parsed = JSON.parse((response.text ?? '{}').trim()) as {
          overallFeedback?: string;
          summaryRemark?: string;
          items?: Array<{
            index?: number;
            sincerity?: string;
            verdict?: string;
            points?: number;
            feedback?: string;
          }>;
        };

        const gradedItems = itemsPayload.map((orig) => {
          const match = (parsed.items || []).find((x) => x.index === orig.index);
          const rawPts = typeof match?.points === 'number' ? match.points : 0;
          const points = quantizePoints(
            rawPts,
            typeof match?.verdict === 'string' ? match.verdict.toLowerCase() : undefined,
            typeof match?.sincerity === 'string' ? match.sincerity.toLowerCase() : undefined
          );
          const verdict: 'correct' | 'partial' | 'incorrect' =
            points === 1 ? 'correct' : points > 0 ? 'partial' : 'incorrect';
          return {
            index: orig.index,
            verdict,
            points,
            feedback: String(match?.feedback ?? 'Evaluated for sincerity and topical relevance.').trim().slice(0, 300),
          };
        });

        const totalPoints = gradedItems.reduce((sum, item) => sum + item.points, 0);
        const totalQuestions = gradedItems.length;
        const recommendedScoreOutOf70 =
          Math.round(((totalPoints / Math.max(1, totalQuestions)) * assessmentMaxMarks) * 10) / 10;

        res.json({
          mode: 'cbt_review',
          recommendedCorrectCount: Math.round(totalPoints * 10) / 10,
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

      const response = await generateContentWithRetry(
        ai,
        {
          model: 'gemini-4-hydrogen',
          contents: { parts },
          config: {
          systemInstruction:
            `You are a perceptive school teacher grading a student's Continuous Assessment test worth ${rawMaxMarks} raw marks (which scales to the 30% Test component). ` +
            'Sense student sincerity first: reward genuine, honest responses that meaningfully relate to or answer each question asked with full marks irrespective of exact textbook wording or minor spelling slips. Reserve zero marks only for blank, insincere/gibberish, or completely off-topic answers. Ensure the sum of marksAwarded equals rawScore and never exceeds maxMarks, and provide encouraging, clear feedback.',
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
      },
      110_000,
      'AI test script grading'
      );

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

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (req.path.startsWith('/api/')) {
        const status =
          typeof err === 'object' &&
          err !== null &&
          'status' in err &&
          typeof (err as { status?: unknown }).status === 'number'
            ? (err as { status: number }).status
            : 500;
        const message =
          status === 413
            ? 'Uploaded file payload is too large (max 25 MB). Please compress or resize the image/PDF and try again.'
            : err instanceof Error
              ? err.message
              : 'Unexpected server error.';
        res.status(status).json({ error: message });
        return;
      }
      next(err);
    }
  );

  if (isProduction) {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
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

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Meridian CBT server running on http://0.0.0.0:${PORT}`);
  });
  httpServer.requestTimeout = 240_000;
  httpServer.headersTimeout = 65_000;
  httpServer.keepAliveTimeout = 60_000;
}

startServer();
