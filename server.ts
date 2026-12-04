import http from 'http';
import express, { type Request, type Response, type NextFunction } from 'express';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { createRemoteJWKSet, SignJWT, jwtVerify, type JWTPayload } from 'jose';
import {
  hashPassword,
  verifyPassword,
  PasswordValidationError,
  MIN_TEACHER_PASSWORD_LENGTH,
} from './lib/password.ts';

import {
  initializeStartupSecrets,
  getTrustProxyConfig,
  isAllowedCrossOriginRequest,
  isCsrfSafeMutationRequest,
  InsecureCookieTransportError,
  JWT_ISSUER,
  JWT_AUDIENCE,
  STUDENT_SESSION_ISSUER,
  STUDENT_SESSION_AUDIENCE,
  getTeacherJwtSecret,
  getTeacherJwtVerificationSecrets,
  getStudentSessionSecret,
  getStudentSessionVerificationSecrets,
  getTeacherCookieOptions,
  getTeacherClearCookieOptions,
  getStudentCookieOptions,
  getStudentClearCookieOptions,
  TEACHER_SESSION_COOKIE_NAME,
  STUDENT_SESSION_COOKIE_NAME,
} from './lib/auth-config.ts';

dotenv.config();
const startupSecretStatus = initializeStartupSecrets();

const app = express();
app.set('trust proxy', getTrustProxyConfig());
const rawEnvPort = process.env.PORT ? parseInt(process.env.PORT, 10) : NaN;
const defaultAppPort = process.env.DEFAULT_APP_PORT ? parseInt(process.env.DEFAULT_APP_PORT, 10) : 3000;
const nginxEnvPort = process.env.NGINX_PORT ? parseInt(process.env.NGINX_PORT, 10) : NaN;
const PORT =
  Number.isFinite(rawEnvPort) && rawEnvPort !== nginxEnvPort
    ? rawEnvPort
    : Number.isFinite(defaultAppPort)
      ? defaultAppPort
      : 3000;

app.use(express.json({ limit: '10mb' }));

// Validasi Origin lintas-domain secara eksplisit terhadap ALLOWED_ORIGINS (Set.has) + CSRF guard
app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  const { allowed, corsOrigin } = isAllowedCrossOriginRequest(req);

  if (corsOrigin) {
    res.setHeader('Access-Control-Allow-Origin', corsOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type,Authorization,X-Requested-With,X-Student-Session'
    );
  }

  if (req.method === 'OPTIONS') {
    if (!allowed) {
      return res.status(403).json({ success: false, message: 'Origin tidak diizinkan.' });
    }
    return res.sendStatus(204);
  }

  const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase());
  if (isMutating && (!allowed || !isCsrfSafeMutationRequest(req))) {
    return res.status(403).json({
      success: false,
      message:
        'Permintaan mutasi ditolak oleh kebijakan keamanan Origin / anti-CSRF.',
    });
  }

  return next();
});

export type TeacherRole = 'Guru Mapel' | 'Admin Sekolah' | 'Pengawas';
export type CanonicalRole = 'Primary Admin' | TeacherRole;

export interface TeacherJwtPayload extends JWTPayload {
  sub: string;
  email: string;
  name?: string;
  role: TeacherRole;
  tokenVersion?: number;
  jti?: string;
}

export interface UnifiedAuthContext {
  subjectId: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  authMethod: 'firebase_bearer' | 'teacher_session';
  canonicalRole: CanonicalRole;
  isPrimaryAdmin: boolean;
  isAllowlisted: boolean;
  isActive: boolean;
  tokenVersion: number;
  jti?: string;
}

export interface AuthenticatedRequest extends Request {
  teacherUser?: TeacherJwtPayload;
  authContext?: UnifiedAuthContext;
}

const BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL = 'feri.yana111783@gmail.com';
const FIREBASE_CONFIG = (() => {
  try {
    const raw = fs.readFileSync(
      path.resolve(process.cwd(), 'firebase-applet-config.json'),
      'utf-8'
    );
    const parsed = JSON.parse(raw);
    return {
      projectId: String(parsed?.projectId || '').trim(),
      databaseId: String(parsed?.firestoreDatabaseId || '(default)').trim() || '(default)',
    };
  } catch {
    return { projectId: '', databaseId: '(default)' };
  }
})();
const FIREBASE_PROJECT_ID = FIREBASE_CONFIG.projectId;
const FIREBASE_DATABASE_ID = FIREBASE_CONFIG.databaseId;

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL(
    'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
  )
);

function parseFirestoreFieldValue(field: any): unknown {
  if (!field || typeof field !== 'object') return undefined;
  if ('stringValue' in field) return String(field.stringValue);
  if ('booleanValue' in field) return Boolean(field.booleanValue);
  if ('integerValue' in field) return Number(field.integerValue);
  if ('doubleValue' in field) return Number(field.doubleValue);
  if ('timestampValue' in field) return String(field.timestampValue);
  if ('nullValue' in field) return null;
  return undefined;
}

async function fetchFirestoreDocWithBearer(
  docPath: string,
  idToken: string
): Promise<Record<string, unknown> | null> {
  if (!FIREBASE_PROJECT_ID || !idToken) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);
  try {
    const cleanPath = docPath.replace(/^\/+/, '');
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_PROJECT_ID
    )}/databases/${encodeURIComponent(FIREBASE_DATABASE_ID)}/documents/${cleanPath}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json: any = await res.json();
    const fields = json?.fields;
    if (!fields || typeof fields !== 'object') return null;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      const parsedVal = parseFirestoreFieldValue(v);
      if (parsedVal !== undefined) out[k] = parsedVal;
    }
    return out;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export interface ServerAllowlistAccountEntry {
  id: string;
  email: string;
  displayName: string;
  role: TeacherRole;
  isActive: boolean;
  tokenVersion: number;
  updatedAt: string;
}

interface PersistedAllowlistState {
  primaryAdminEmail: string;
  allowlistEnabled: boolean;
  accounts: ServerAllowlistAccountEntry[];
  updatedAt: string | null;
}

const ALLOWLIST_STATE_FILE = path.resolve(process.cwd(), '.soalpintar-allowlist.json');

let persistedAllowlistState: PersistedAllowlistState = {
  primaryAdminEmail:
    String(process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase() ||
    BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL,
  allowlistEnabled: false,
  accounts: [],
  updatedAt: null,
};

function getEffectivePrimaryAdminEmail(): string {
  return (
    String(persistedAllowlistState?.primaryAdminEmail || '').trim().toLowerCase() ||
    String(process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase() ||
    BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL
  );
}

function isPrimaryAdminEmail(email: string | undefined, overridePrimaryEmail?: string): boolean {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return false;
  const effectivePrimary =
    String(overridePrimaryEmail || '').trim().toLowerCase() || getEffectivePrimaryAdminEmail();
  return clean === effectivePrimary || clean === BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL;
}

function hasExplicitValidRole(rawRole: unknown): boolean {
  const roleStr = typeof rawRole === 'string' ? rawRole.trim() : '';
  const roleLower = roleStr.toLowerCase();
  return (
    roleLower === 'admin' ||
    roleLower === 'admin sekolah' ||
    roleLower === 'admin utama' ||
    roleLower === 'teacher' ||
    roleLower === 'guru' ||
    roleLower === 'guru mapel' ||
    roleLower === 'pengawas'
  );
}

function normalizeLegacyOrValidRole(
  rawRole: unknown,
  email?: string,
  overridePrimaryEmail?: string
): TeacherRole {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (isPrimaryAdminEmail(cleanEmail, overridePrimaryEmail)) {
    return 'Admin Sekolah';
  }
  const roleStr = typeof rawRole === 'string' ? rawRole.trim() : '';
  const roleLower = roleStr.toLowerCase();
  if (roleLower === 'admin' || roleLower === 'admin sekolah' || roleLower === 'admin utama') {
    return 'Admin Sekolah';
  }
  if (roleLower === 'teacher' || roleLower === 'guru' || roleLower === 'guru mapel') {
    return 'Guru Mapel';
  }
  if (roleLower === 'pengawas') {
    return 'Pengawas';
  }
  return 'Guru Mapel';
}

function loadPersistedAllowlistState(): PersistedAllowlistState {
  const defaultPrimary =
    String(process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase() ||
    BOOTSTRAPPED_PRIMARY_ADMIN_EMAIL;
  try {
    if (fs.existsSync(ALLOWLIST_STATE_FILE)) {
      const raw = fs.readFileSync(ALLOWLIST_STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const cleanPrimary = String(parsed.primaryAdminEmail || '')
          .trim()
          .toLowerCase();
        const resolvedPrimary = cleanPrimary || defaultPrimary;
        const accounts = Array.isArray(parsed.accounts)
          ? parsed.accounts
              .filter((a: any) => a && typeof a === 'object' && a.email)
              .map((a: any) => ({
                id: String(a.id || String(a.email).toLowerCase().replace(/[^a-z0-9_-]/g, '_')),
                email: String(a.email).trim().toLowerCase(),
                displayName: String(a.displayName || a.email).trim(),
                role: normalizeLegacyOrValidRole(a.role, String(a.email), resolvedPrimary),
                isActive: a.isActive !== false,
                tokenVersion:
                  typeof a.tokenVersion === 'number' && a.tokenVersion >= 1
                    ? Math.floor(a.tokenVersion)
                    : 1,
                updatedAt: String(a.updatedAt || new Date().toISOString()),
              }))
          : [];
        return {
          primaryAdminEmail: resolvedPrimary,
          allowlistEnabled: Boolean(parsed.allowlistEnabled),
          accounts,
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
        };
      }
    }
  } catch (err) {
    console.warn('Could not read persisted allowlist state:', err);
  }
  return {
    primaryAdminEmail: defaultPrimary,
    allowlistEnabled: false,
    accounts: [],
    updatedAt: null,
  };
}

persistedAllowlistState = loadPersistedAllowlistState();

function persistAllowlistNow(): void {
  try {
    writeFileAtomically(
      ALLOWLIST_STATE_FILE,
      JSON.stringify(persistedAllowlistState, null, 2)
    );
  } catch (err) {
    console.warn('Could not write persisted allowlist state:', err);
  }
}

export { getEffectivePrimaryAdminEmail };

function findAllowlistEntryByEmail(email: string): ServerAllowlistAccountEntry | undefined {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return undefined;
  return persistedAllowlistState.accounts.find((a) => a.email.toLowerCase() === clean);
}

function mapToCanonicalRole(rawRole: unknown, email?: string): CanonicalRole {
  if (isPrimaryAdminEmail(email)) {
    return 'Primary Admin';
  }
  return normalizeLegacyOrValidRole(rawRole, email);
}

const revokedTokenIds = new Map<string, number>();

function revokeTokenId(jti: string | undefined, expSeconds?: number): void {
  if (!jti) return;
  const expiresAtMs =
    typeof expSeconds === 'number' && Number.isFinite(expSeconds)
      ? expSeconds * 1000
      : Date.now() + 8 * 3600 * 1000;
  revokedTokenIds.set(jti, expiresAtMs);
  if (revokedTokenIds.size > 5000) {
    const now = Date.now();
    for (const [k, expMs] of revokedTokenIds.entries()) {
      if (expMs <= now) revokedTokenIds.delete(k);
    }
  }
}

// Simple sliding-window rate limiter for auth / access-code endpoints
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

function checkAndConsumeRateLimit(
  bucketKey: string,
  maxAttempts: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const existing = rateLimitBuckets.get(bucketKey);
  if (!existing || existing.resetAt <= now) {
    rateLimitBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    if (rateLimitBuckets.size > 5000) {
      for (const [k, v] of rateLimitBuckets.entries()) {
        if (v.resetAt <= now) rateLimitBuckets.delete(k);
      }
    }
    return { allowed: true, retryAfterSec: 0 };
  }
  if (existing.count >= maxAttempts) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }
  existing.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

function clearRateLimit(bucketKey: string): void {
  rateLimitBuckets.delete(bucketKey);
}

function getCookieValue(req: Request, cookieName: string): string {
  const rawCookie = req.headers.cookie;
  if (!rawCookie || typeof rawCookie !== 'string') return '';
  const pairs = rawCookie.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const key = pair.slice(0, eqIdx).trim();
    if (key === cookieName) {
      const rawVal = pair.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return '';
}

async function resolveFirebaseBearerContext(
  idToken: string
): Promise<{ ok: true; context: UnifiedAuthContext } | { ok: false; status: number; message: string }> {
  if (!FIREBASE_PROJECT_ID) {
    return { ok: false, status: 401, message: 'Firebase project belum terkonfigurasi.' };
  }

  let payload: JWTPayload;
  try {
    const verified = await jwtVerify(idToken, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      audience: FIREBASE_PROJECT_ID,
    });
    payload = verified.payload;
  } catch {
    return { ok: false, status: 401, message: 'Token Firebase tidak valid atau kedaluwarsa.' };
  }

  const uid =
    typeof payload.user_id === 'string'
      ? payload.user_id.trim()
      : typeof payload.sub === 'string'
        ? payload.sub.trim()
        : '';
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const emailVerified = payload.email_verified === true;

  if (!uid || !email || !emailVerified) {
    return {
      ok: false,
      status: 403,
      message: 'Akun Google harus memiliki email terverifikasi (email_verified).',
    };
  }

  const primaryAdmin = isPrimaryAdminEmail(email);
  let allowEntry = findAllowlistEntryByEmail(email);
  let teacherEntry = registeredTeachers.find((t) => t.email.toLowerCase() === email);

  // Read-through Firestore fallback when local allowlist/teachers store has not synced yet (e.g. fresh Shared App container)
  if (!primaryAdmin && (!allowEntry || !teacherEntry)) {
    const allowId = email.replace(/[^a-z0-9_-]/g, '_');
    const [cloudAllowDoc, cloudUserDoc, cloudSettingsDoc] = await Promise.all([
      fetchFirestoreDocWithBearer(`allowedAccounts/${allowId}`, idToken),
      fetchFirestoreDocWithBearer(`users/${uid}`, idToken),
      persistedAllowlistState.updatedAt === null
        ? fetchFirestoreDocWithBearer('systemSettings/primary', idToken)
        : Promise.resolve(null),
    ]);

    if (cloudSettingsDoc && typeof cloudSettingsDoc.primaryAdminEmail === 'string') {
      const cloudPrimary = cloudSettingsDoc.primaryAdminEmail.trim().toLowerCase();
      if (cloudPrimary && cloudPrimary.includes('@')) {
        persistedAllowlistState.primaryAdminEmail = cloudPrimary;
      }
      if (typeof cloudSettingsDoc.allowlistEnabled === 'boolean') {
        persistedAllowlistState.allowlistEnabled = cloudSettingsDoc.allowlistEnabled;
      }
      persistAllowlistNow();
    }

    const cloudAllowActive =
      cloudAllowDoc !== null ? cloudAllowDoc.isActive === true : undefined;
    const cloudUserActive =
      cloudUserDoc !== null ? cloudUserDoc.isActive === true : undefined;

    if (cloudAllowActive === false || cloudUserActive === false) {
      if (allowEntry) {
        allowEntry.isActive = false;
        allowEntry.updatedAt = new Date().toISOString();
        persistAllowlistNow();
      }
      if (teacherEntry) {
        teacherEntry.isActive = false;
        teacherEntry.status = 'Nonaktif';
        persistTeachersNow();
      }
      return {
        ok: false,
        status: 403,
        message: 'Akun Google Anda saat ini dinonaktifkan oleh Administrator Utama.',
      };
    }

    const cloudAllowRole = cloudAllowDoc?.role;
    const cloudUserRole = cloudUserDoc?.role;
    const cloudCandidateRole = hasExplicitValidRole(cloudAllowRole)
      ? cloudAllowRole
      : hasExplicitValidRole(cloudUserRole)
        ? cloudUserRole
        : undefined;

    if (
      cloudCandidateRole &&
      (cloudAllowActive === true || (cloudAllowDoc === null && cloudUserActive === true))
    ) {
      const resolvedCloudRole = normalizeLegacyOrValidRole(cloudCandidateRole, email);
      const cloudName = String(
        cloudAllowDoc?.displayName ||
          cloudUserDoc?.displayName ||
          (typeof payload.name === 'string' ? payload.name.trim() : '') ||
          email.split('@')[0] ||
          'Guru'
      ).trim();

      if (!allowEntry) {
        allowEntry = {
          id: allowId,
          email,
          displayName: cloudName,
          role: resolvedCloudRole,
          isActive: true,
          tokenVersion: 1,
          updatedAt: new Date().toISOString(),
        };
        persistedAllowlistState.accounts.push(allowEntry);
        persistAllowlistNow();
      } else if (!allowEntry.isActive || allowEntry.role !== resolvedCloudRole) {
        allowEntry.isActive = true;
        allowEntry.role = resolvedCloudRole;
        allowEntry.displayName = cloudName || allowEntry.displayName;
        allowEntry.updatedAt = new Date().toISOString();
        persistAllowlistNow();
      }

      if (!teacherEntry) {
        teacherEntry = {
          id: 'teacher-' + allowId,
          name: cloudName,
          email,
          passwordHash: '',
          subject: '',
          school: '',
          role: resolvedCloudRole,
          status: 'Aktif',
          isActive: true,
          tokenVersion: allowEntry.tokenVersion ?? 1,
          createdAt: new Date().toISOString(),
          source: 'pengaturan',
        };
        registeredTeachers.push(teacherEntry);
        persistTeachersNow();
      }
    }
  }

  if (!primaryAdmin) {
    if (allowEntry && !allowEntry.isActive) {
      return { ok: false, status: 403, message: 'Akun dinonaktifkan pada allowlist.' };
    }
    if (teacherEntry && (teacherEntry.status === 'Nonaktif' || !teacherEntry.isActive)) {
      return { ok: false, status: 403, message: 'Akun guru dinonaktifkan.' };
    }
    if (persistedAllowlistState.allowlistEnabled && !allowEntry) {
      return {
        ok: false,
        status: 403,
        message: 'Email Anda belum terdaftar pada allowlist aktif sekolah.',
      };
    }
    if (!allowEntry && !teacherEntry) {
      return {
        ok: false,
        status: 403,
        message: 'Email Anda belum terdaftar pada allowlist maupun direktori guru.',
      };
    }
  }

  const rawEffectiveRole = allowEntry?.role ?? teacherEntry?.role;
  if (!primaryAdmin && !hasExplicitValidRole(rawEffectiveRole)) {
    return {
      ok: false,
      status: 403,
      message: 'Akun Anda belum memiliki peran (Admin, Pengawas, atau Guru) yang valid.',
    };
  }

  const resolvedRole: CanonicalRole = primaryAdmin
    ? 'Primary Admin'
    : mapToCanonicalRole(rawEffectiveRole, email);

  return {
    ok: true,
    context: {
      subjectId: uid,
      email,
      emailVerified: true,
      displayName:
        (typeof payload.name === 'string' && payload.name.trim()) ||
        allowEntry?.displayName ||
        teacherEntry?.name ||
        email,
      authMethod: 'firebase_bearer',
      canonicalRole: resolvedRole,
      isPrimaryAdmin: primaryAdmin,
      isAllowlisted: true,
      isActive: true,
      tokenVersion: teacherEntry?.tokenVersion ?? allowEntry?.tokenVersion ?? 1,
    },
  };
}

async function resolveTeacherCookieContext(
  token: string
): Promise<{ ok: true; context: UnifiedAuthContext } | { ok: false; status: number; message: string }> {
  let verifiedPayload: JWTPayload | null = null;
  for (const key of getTeacherJwtVerificationSecrets()) {
    try {
      const { payload } = await jwtVerify(token, key, {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
      verifiedPayload = payload;
      break;
    } catch {
      // Coba secret rotasi sebelumnya atau fallback legacy token tanpa iss/aud selama masa transisi
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ['HS256'],
        });
        if (!payload.iss && !payload.aud) {
          verifiedPayload = payload;
          break;
        }
      } catch {
        // lanjut ke key berikutnya
      }
    }
  }

  if (!verifiedPayload) {
    return { ok: false, status: 401, message: 'Unauthorized' };
  }

  const sub = typeof verifiedPayload.sub === 'string' ? verifiedPayload.sub.trim() : '';
  const email =
    typeof verifiedPayload.email === 'string' ? verifiedPayload.email.trim().toLowerCase() : '';
  const jti = typeof verifiedPayload.jti === 'string' ? verifiedPayload.jti : '';

  if (!sub || !email) {
    return { ok: false, status: 401, message: 'Unauthorized' };
  }

  if (jti) {
    const revokedExp = revokedTokenIds.get(jti);
    if (revokedExp && revokedExp > Date.now()) {
      return { ok: false, status: 401, message: 'Sesi telah dicabut. Silakan login ulang.' };
    }
  }

  // RE-VALIDASI WAJIB dari registry server & allowlist (bukan klaim statis JWT)
  seedTeachersFromAllowlist();
  let teacher = registeredTeachers.find(
    (t) => t.id === sub && t.email.toLowerCase() === email
  );
  if (!teacher) {
    teacher = registeredTeachers.find((t) => t.email.toLowerCase() === email);
  }
  const primaryAdmin = isPrimaryAdminEmail(email);
  const allowEntry = findAllowlistEntryByEmail(email);
  if (!teacher && (primaryAdmin || (allowEntry && allowEntry.isActive))) {
    const hydratedRole: TeacherRole = primaryAdmin
      ? 'Admin Sekolah'
      : normalizeLegacyOrValidRole(allowEntry?.role, email);
    teacher = {
      id: sub || 'teacher-' + email.replace(/[^a-z0-9_-]/g, '_'),
      name:
        allowEntry?.displayName ||
        (typeof verifiedPayload.name === 'string' && verifiedPayload.name.trim()) ||
        email.split('@')[0] ||
        'Guru',
      email,
      passwordHash: '',
      subject: '',
      school: '',
      role: hydratedRole,
      status: 'Aktif',
      isActive: true,
      tokenVersion: allowEntry?.tokenVersion ?? 1,
      createdAt: new Date().toISOString(),
      source: 'pengaturan',
    };
    registeredTeachers.push(teacher);
    persistTeachersNow();
  }
  if (!teacher) {
    return { ok: false, status: 401, message: 'Akun sesi tidak lagi terdaftar di server.' };
  }
  if (teacher.status === 'Nonaktif' || !teacher.isActive) {
    return { ok: false, status: 403, message: 'Akun dinonaktifkan oleh Administrator.' };
  }

  const expectedVersion = teacher.tokenVersion ?? 1;
  const claimVersion =
    typeof verifiedPayload.tokenVersion === 'number' ? verifiedPayload.tokenVersion : 1;
  if (claimVersion !== expectedVersion) {
    return {
      ok: false,
      status: 401,
      message: 'Sesi telah diperbarui atau dicabut. Silakan login kembali.',
    };
  }

  if (!primaryAdmin) {
    if (allowEntry && !allowEntry.isActive) {
      return { ok: false, status: 403, message: 'Akun dinonaktifkan pada allowlist.' };
    }
    if (persistedAllowlistState.allowlistEnabled && !allowEntry) {
      return {
        ok: false,
        status: 403,
        message: 'Email tidak lagi berada dalam allowlist aktif sekolah.',
      };
    }
  }

  const rawCookieRole = allowEntry?.role ?? teacher.role;
  if (!primaryAdmin && !hasExplicitValidRole(rawCookieRole)) {
    return {
      ok: false,
      status: 403,
      message: 'Akun Anda belum memiliki peran (Admin, Pengawas, atau Guru) yang valid.',
    };
  }

  const canonicalRole: CanonicalRole = primaryAdmin
    ? 'Primary Admin'
    : mapToCanonicalRole(rawCookieRole, email);

  return {
    ok: true,
    context: {
      subjectId: teacher.id,
      email,
      emailVerified: true,
      displayName: teacher.name,
      authMethod: 'teacher_session',
      canonicalRole,
      isPrimaryAdmin: primaryAdmin,
      isAllowlisted: true,
      isActive: true,
      tokenVersion: expectedVersion,
      jti: jti || undefined,
    },
  };
}

async function resolveOptionalTeacherOrFirebaseContext(
  req: Request
): Promise<UnifiedAuthContext | null> {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const res = await resolveFirebaseBearerContext(authHeader.slice(7).trim());
    if (res.ok) return res.context;
  }
  const cookieToken = getCookieValue(req, TEACHER_SESSION_COOKIE_NAME);
  if (cookieToken) {
    const res = await resolveTeacherCookieContext(cookieToken);
    if (res.ok) return res.context;
  }
  return null;
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const resolved = await resolveFirebaseBearerContext(authHeader.slice(7).trim());
    if (!resolved.ok) {
      // Jika Bearer gagal namun ada cookie teacher_session valid (misal kasus edge), jangan bypass penolakan 403 allowlist
      if (resolved.status === 403) {
        return res.status(403).json({ error: 'Forbidden', message: resolved.message });
      }
      const cookieToken = getCookieValue(req, TEACHER_SESSION_COOKIE_NAME);
      if (!cookieToken) {
        return res.status(resolved.status).json({ error: 'Unauthorized', message: resolved.message });
      }
    } else {
      const ctx = resolved.context;
      req.authContext = ctx;
      req.teacherUser = {
        sub: ctx.subjectId,
        email: ctx.email,
        name: ctx.displayName,
        role: ctx.canonicalRole === 'Primary Admin' ? 'Admin Sekolah' : ctx.canonicalRole,
        tokenVersion: ctx.tokenVersion,
      };
      return next();
    }
  }

  const token = getCookieValue(req, TEACHER_SESSION_COOKIE_NAME);
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const resolvedCookie = await resolveTeacherCookieContext(token);
  if (!resolvedCookie.ok) {
    return res
      .status(resolvedCookie.status)
      .json({
        error: resolvedCookie.status === 403 ? 'Forbidden' : 'Unauthorized',
        message: resolvedCookie.message,
      });
  }

  const ctx = resolvedCookie.context;
  req.authContext = ctx;
  req.teacherUser = {
    sub: ctx.subjectId,
    email: ctx.email,
    name: ctx.displayName,
    role: ctx.canonicalRole === 'Primary Admin' ? 'Admin Sekolah' : ctx.canonicalRole,
    tokenVersion: ctx.tokenVersion,
    jti: ctx.jti,
  };
  return next();
}

function requirePrimaryAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.authContext) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (!req.authContext.isPrimaryAdmin) {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Akses ditolak: tindakan ini hanya diizinkan untuk Administrator Utama (Primary Admin).',
    });
  }
  return next();
}

function requireCanonicalRole(...allowedRoles: CanonicalRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.authContext) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (
      req.authContext.isPrimaryAdmin ||
      allowedRoles.includes(req.authContext.canonicalRole)
    ) {
      return next();
    }
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Peran Anda tidak memiliki hak akses untuk tindakan ini.',
    });
  };
}

function requireRole(...allowedRoles: TeacherRole[]) {
  const expanded: CanonicalRole[] = ['Primary Admin', ...allowedRoles];
  return requireCanonicalRole(...expanded);
}

// Initialize Google GenAI on demand from server environment
function getGeminiClient(): GoogleGenAI | null {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  if (!key) return null;
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
      timeout: 50000,
    },
  });
}

// Real-time In-memory Store for CBT Live Sessions
export interface StudentParticipant {
  id: string;
  name: string;
  nisn: string;
  kelas: string;
  token: string;
  status: 'mengerjakan' | 'terputus' | 'diblokir' | 'selesai' | 'ruang_tunggu';
  startedAt: number;
  lastPing: number;
  violationsCount: number;
  violationsLog: Array<{
    id: string;
    timestamp: number;
    type: 'Pindah Tab' | 'Keluar Fullscreen' | 'Split Screen / Resize' | 'Aplikasi Mengambang' | 'Kombinasi Tombol Dilarang';
    penaltySeconds: number;
  }>;
  score?: number;
  totalScore?: number;
  warningMessage?: string | null;
  currentQuestionIndex?: number;
  deviceId?: string;
  deviceType?: string;
  deviceCode?: string;
  osName?: string;
  browserName?: string;
  screenResolution?: string;
  ipAddress?: string;
  roomNumber?: string;
  ruang?: string;
  sesi?: string;
}

let participantById = new Map<string, ExamParticipantItem>();
let participantByNisn = new Map<string, ExamParticipantItem>();
let participantByName = new Map<string, ExamParticipantItem>();

function rebuildParticipantsIndex(list: ExamParticipantItem[] = examParticipants): void {
  const byId = new Map<string, ExamParticipantItem>();
  const byNisn = new Map<string, ExamParticipantItem>();
  const byName = new Map<string, ExamParticipantItem>();
  for (const ep of list) {
    if (ep.id) byId.set(ep.id, ep);
    const nisnKey = String(ep.nisn || '').trim().toLowerCase();
    if (nisnKey && nisnKey !== '-' && !byNisn.has(nisnKey)) {
      byNisn.set(nisnKey, ep);
    }
    const nameKey = String(ep.name || '').trim().toLowerCase();
    if (nameKey && !byName.has(nameKey)) {
      byName.set(nameKey, ep);
    }
  }
  participantById = byId;
  participantByNisn = byNisn;
  participantByName = byName;
}

function findParticipantByIdentity(nisn?: string, name?: string): ExamParticipantItem | undefined {
  const cleanNisn = String(nisn || '').trim().toLowerCase();
  if (cleanNisn && cleanNisn !== '-') {
    const matchedByNisn = participantByNisn.get(cleanNisn);
    if (matchedByNisn) return matchedByNisn;
  }
  const cleanName = String(name || '').trim().toLowerCase();
  if (cleanName) {
    return participantByName.get(cleanName);
  }
  return undefined;
}

function enrichParticipantRoomInfo(p: StudentParticipant): StudentParticipant {
  if (!p) return p;
  const matched = findParticipantByIdentity(p.nisn, p.name);
  if (matched) {
    const resolvedRoomNumber = String(matched.roomNumber || matched.ruang || p.roomNumber || p.ruang || '').trim();
    const resolvedRuang = String(matched.ruang || matched.roomNumber || p.ruang || p.roomNumber || '').trim();
    const resolvedSesi = String(matched.sesi || p.sesi || '').trim();
    if (resolvedRoomNumber) p.roomNumber = resolvedRoomNumber;
    if (resolvedRuang) p.ruang = resolvedRuang;
    if (resolvedSesi) p.sesi = resolvedSesi;
  }
  return p;
}

function enrichRoomParticipants<T extends { participants?: Record<string, StudentParticipant> }>(roomObj: T): T {
  if (roomObj && roomObj.participants && typeof roomObj.participants === 'object') {
    for (const sid of Object.keys(roomObj.participants)) {
      enrichParticipantRoomInfo(roomObj.participants[sid]);
    }
  }
  return roomObj;
}

export interface ServerStudentDeviceLoginRecord {
  id: string;
  studentId?: string;
  studentName: string;
  nisn: string;
  kelas: string;
  ruang?: string;
  sesi?: string;
  token: string;
  roomTitle?: string;
  deviceId: string;
  deviceCode: string;
  deviceType: string;
  osName: string;
  browserName: string;
  screenResolution?: string;
  ipAddress?: string;
  userAgent?: string;
  status: 'login' | 'ruang_tunggu' | 'mengerjakan' | 'terputus' | 'diblokir' | 'selesai';
  loginAt: number;
  lastActivityAt: number;
  loginCount: number;
  violationsCount: number;
  isDeviceLocked: boolean;
  lockedAt?: number;
}

export interface ExamDeviceLockRecord {
  token: string;
  googleFormUrl?: string;
  deviceId: string;
  nisn: string;
  studentName: string;
  completedAt: number;
}

export interface LiveExamRoom {
  token: string;
  quizId: string;
  ownerId?: string;
  ownerEmail?: string;
  sharedEmails?: string[];
  status?: 'scheduled' | 'active' | 'finished';
  title: string;
  subject: string;
  grade: string;
  totalQuestions: number;
  durationMinutes: number;
  remainingSeconds: number;
  maxViolations: number;
  waitingRoomEnabled: boolean;
  isExamStarted: boolean;
  isActive?: boolean;
  expiryDateTime?: string;
  googleFormUrl: string;
  googleFormEditUrl?: string;
  driveFolderUrl?: string;
  createdAt: number;
  participants: Record<string, StudentParticipant>;
  completedLocks?: ExamDeviceLockRecord[];
  unlockedLocks?: Array<{ deviceId?: string; nisn?: string; unlockedAt: number }>;
  lastBroadcastAlert?: string | null;
}

function canAccessRoom(ctx: UnifiedAuthContext | undefined, room: LiveExamRoom | undefined): boolean {
  if (!ctx || !room) return false;
  if (ctx.isPrimaryAdmin || ctx.canonicalRole === 'Admin Sekolah') {
    return true;
  }
  const email = ctx.email.toLowerCase();
  if (room.ownerEmail && room.ownerEmail.toLowerCase() === email) return true;
  if (room.ownerId && room.ownerId === ctx.subjectId) return true;
  if (
    Array.isArray(room.sharedEmails) &&
    room.sharedEmails.some((e) => String(e || '').trim().toLowerCase() === email)
  ) {
    return true;
  }
  // Room legacy tanpa ownerEmail tetap dapat diakses Pengawas/Guru allowlisted sampai diklaim/disinkronkan
  if (!room.ownerEmail && !room.ownerId) {
    return true;
  }
  return false;
}

function canMutateRoom(ctx: UnifiedAuthContext | undefined, room: LiveExamRoom | undefined): boolean {
  if (!ctx || !room) return false;
  if (ctx.isPrimaryAdmin) return true;
  if (room.status === 'finished') return false;
  if (ctx.canonicalRole === 'Admin Sekolah') return true;
  if (ctx.canonicalRole === 'Pengawas') return false;
  return canAccessRoom(ctx, room);
}

function sanitizePublicRoomView(room: LiveExamRoom) {
  return {
    token: room.token,
    quizId: room.quizId,
    title: room.title,
    subject: room.subject,
    grade: room.grade,
    totalQuestions: room.totalQuestions,
    durationMinutes: room.durationMinutes,
    remainingSeconds: room.remainingSeconds,
    maxViolations: room.maxViolations,
    waitingRoomEnabled: room.waitingRoomEnabled,
    isExamStarted: room.isExamStarted,
    isActive: room.isActive !== false,
    status: room.status || 'active',
    expiryDateTime: room.expiryDateTime || '',
    googleFormUrl: room.googleFormUrl || '',
    driveFolderUrl: room.driveFolderUrl || '',
    createdAt: room.createdAt,
  };
}

interface StudentExamSessionPayload extends JWTPayload {
  purpose: 'student_exam_session';
  token: string;
  nisn: string;
  studentName: string;
  deviceId: string;
}

async function signStudentExamSessionToken(input: {
  token: string;
  nisn: string;
  studentName: string;
  deviceId: string;
}): Promise<string> {
  return new SignJWT({
    purpose: 'student_exam_session',
    token: String(input.token || '').trim().toUpperCase(),
    nisn: String(input.nisn || '-').trim().toLowerCase(),
    studentName: String(input.studentName || '').trim().slice(0, 120),
    deviceId: String(input.deviceId || '').trim().toLowerCase(),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(STUDENT_SESSION_ISSUER)
    .setAudience(STUDENT_SESSION_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('12h')
    .sign(getStudentSessionSecret());
}

async function verifyStudentExamSessionToken(
  rawToken: string
): Promise<StudentExamSessionPayload | null> {
  const clean = String(rawToken || '').trim();
  if (!clean) return null;
  for (const secretKey of getStudentSessionVerificationSecrets()) {
    try {
      const { payload } = await jwtVerify(clean, secretKey, {
        algorithms: ['HS256'],
        issuer: STUDENT_SESSION_ISSUER,
        audience: STUDENT_SESSION_AUDIENCE,
      });
      if (payload.purpose === 'student_exam_session') {
        return payload as StudentExamSessionPayload;
      }
    } catch {
      // Coba secret rotasi sebelumnya (JWT_SECRET_PREVIOUS)
    }
  }
  return null;
}

function extractStudentSessionToken(req: Request): string {
  const fromHeader = String(req.headers['x-student-session'] || '').trim();
  if (fromHeader) return fromHeader;
  return getCookieValue(req, STUDENT_SESSION_COOKIE_NAME);
}

const completedFormLocks: ExamDeviceLockRecord[] = [];

function normalizeFormLinkKey(rawUrl?: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const u = new URL(rawUrl.trim());
    return `${u.hostname}${u.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

function findMatchingDeviceLock(
  token: string,
  room: LiveExamRoom | undefined,
  deviceId?: string,
  nisn?: string,
  googleFormUrl?: string
): ExamDeviceLockRecord | null {
  const cleanDevice = String(deviceId || '').trim().toLowerCase();
  const cleanNisn = String(nisn || '').trim().toLowerCase();
  const cleanForm = normalizeFormLinkKey(googleFormUrl || room?.googleFormUrl);

  if (!cleanDevice && !cleanNisn) return null;

  // 1. Check room completedLocks
  if (room?.completedLocks) {
    for (const lock of room.completedLocks) {
      const sameDevice = Boolean(cleanDevice && lock.deviceId.toLowerCase() === cleanDevice);
      const sameNisn = Boolean(cleanNisn && cleanNisn !== '-' && lock.nisn.trim().toLowerCase() === cleanNisn);
      if (sameDevice || sameNisn) return lock;
    }
  }

  // 2. Check participants marked selesai in the room
  if (room?.participants) {
    for (const p of Object.values(room.participants)) {
      if (p.status !== 'selesai') continue;
      const sameDevice = Boolean(cleanDevice && p.deviceId && p.deviceId.toLowerCase() === cleanDevice);
      const sameNisn = Boolean(cleanNisn && cleanNisn !== '-' && p.nisn.trim().toLowerCase() === cleanNisn);
      if (sameDevice || sameNisn) {
        return {
          token,
          googleFormUrl: room.googleFormUrl,
          deviceId: p.deviceId || cleanDevice,
          nisn: p.nisn,
          studentName: p.name,
          completedAt: p.lastPing,
        };
      }
    }
  }

  // 3. Check global Google Form link locks (same link repeated even with another token)
  if (cleanForm) {
    for (const lock of completedFormLocks) {
      const lockForm = normalizeFormLinkKey(lock.googleFormUrl);
      if (!lockForm || lockForm !== cleanForm) continue;
      const sameDevice = Boolean(cleanDevice && lock.deviceId.toLowerCase() === cleanDevice);
      const sameNisn = Boolean(cleanNisn && cleanNisn !== '-' && lock.nisn.trim().toLowerCase() === cleanNisn);
      if (sameDevice || sameNisn) return lock;
    }
  }

  return null;
}

const ROOMS_STATE_FILE = path.resolve(process.cwd(), '.soalpintar-rooms.json');

function createInitialSeededRooms(): Record<string, LiveExamRoom> {
  return {};
}

function loadPersistedRoomsState(): {
  rooms: Record<string, LiveExamRoom>;
  completedFormLocks: ExamDeviceLockRecord[];
} {
  try {
    if (fs.existsSync(ROOMS_STATE_FILE)) {
      const raw = fs.readFileSync(ROOMS_STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const loadedRooms: Record<string, LiveExamRoom> = {};
        if (parsed.rooms && typeof parsed.rooms === 'object') {
          for (const [k, v] of Object.entries(parsed.rooms)) {
            if (!v || typeof v !== 'object') continue;
            const rec = v as any;
            const tok = String(rec.token || k || '').trim().toUpperCase();
            if (!tok) continue;
            loadedRooms[tok] = {
              ...rec,
              token: tok,
              participants: rec.participants && typeof rec.participants === 'object' ? rec.participants : {},
              completedLocks: Array.isArray(rec.completedLocks) ? rec.completedLocks : [],
              unlockedLocks: Array.isArray(rec.unlockedLocks) ? rec.unlockedLocks : [],
            };
          }
        }
        const loadedLocks = Array.isArray(parsed.completedFormLocks)
          ? parsed.completedFormLocks
          : [];
        return { rooms: loadedRooms, completedFormLocks: loadedLocks };
      }
    }
  } catch (err) {
    console.warn('Could not read persisted live rooms state:', err);
  }
  return { rooms: createInitialSeededRooms(), completedFormLocks: [] };
}

const persistedRoomsState = loadPersistedRoomsState();
const rooms: Record<string, LiveExamRoom> = persistedRoomsState.rooms;
completedFormLocks.push(...persistedRoomsState.completedFormLocks);

let persistRoomsTimer: ReturnType<typeof setTimeout> | null = null;

function persistRoomsNow() {
  if (persistRoomsTimer) {
    clearTimeout(persistRoomsTimer);
    persistRoomsTimer = null;
  }
  scheduleAsyncAtomicWrite(ROOMS_STATE_FILE, () =>
    JSON.stringify({ rooms, completedFormLocks, updatedAt: new Date().toISOString() })
  );
}

function schedulePersistRooms(delayMs = 1500) {
  if (persistRoomsTimer) return;
  persistRoomsTimer = setTimeout(() => {
    persistRoomsTimer = null;
    persistRoomsNow();
  }, delayMs);
}

// Background timer tick down
setInterval(() => {
  let changed = false;
  for (const token in rooms) {
    const room = rooms[token];
    if (room.isExamStarted && room.isActive !== false && room.remainingSeconds > 0) {
      room.remainingSeconds -= 1;
      changed = true;
    }
    // Check disconnects if lastPing > 35 seconds
    const now = Date.now();
    for (const sid in room.participants) {
      const p = room.participants[sid];
      if (p.status === 'mengerjakan' && now - p.lastPing > 35000) {
        p.status = 'terputus';
        changed = true;
      }
    }
  }
  if (changed) {
    schedulePersistRooms(5000);
  }
}, 1000);

// ==========================================================
// Student Login & Computer/Laptop Device ID Monitor Store
// ==========================================================
const DEVICE_LOGINS_FILE = path.resolve(process.cwd(), '.soalpintar-device-logins.json');

function loadPersistedDeviceLogins(): ServerStudentDeviceLoginRecord[] {
  try {
    if (fs.existsSync(DEVICE_LOGINS_FILE)) {
      const raw = fs.readFileSync(DEVICE_LOGINS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (item): item is ServerStudentDeviceLoginRecord =>
            Boolean(item && typeof item === 'object' && item.id && item.deviceId)
        );
      }
    }
  } catch (err) {
    console.warn('Could not read persisted device logins:', err);
  }
  return [];
}

let studentDeviceLogins: ServerStudentDeviceLoginRecord[] = loadPersistedDeviceLogins();
let persistDeviceLoginsTimer: ReturnType<typeof setTimeout> | null = null;

function makeDeviceLoginCompositeKey(
  deviceId: string,
  token: string,
  nisn: string,
  studentName: string
): string {
  const dev = String(deviceId || '').trim().toLowerCase();
  const tok = String(token || '-').trim().toUpperCase() || '-';
  const cleanNisn = String(nisn || '-').trim().toLowerCase();
  const cleanName = String(studentName || '').trim().toLowerCase();
  return `${dev}::${tok}::${cleanNisn && cleanNisn !== '-' ? cleanNisn : cleanName}`;
}

let deviceLoginByCompositeKey = new Map<string, ServerStudentDeviceLoginRecord>();

function rebuildDeviceLoginsIndex(): void {
  const next = new Map<string, ServerStudentDeviceLoginRecord>();
  for (const rec of studentDeviceLogins) {
    const key = makeDeviceLoginCompositeKey(rec.deviceId, rec.token, rec.nisn, rec.studentName);
    if (!next.has(key)) next.set(key, rec);
  }
  deviceLoginByCompositeKey = next;
}

rebuildDeviceLoginsIndex();

function persistDeviceLoginsNow() {
  if (persistDeviceLoginsTimer) {
    clearTimeout(persistDeviceLoginsTimer);
    persistDeviceLoginsTimer = null;
  }
  scheduleAsyncAtomicWrite(DEVICE_LOGINS_FILE, () => JSON.stringify(studentDeviceLogins));
}

function schedulePersistDeviceLogins(delayMs = 1000) {
  if (persistDeviceLoginsTimer) return;
  persistDeviceLoginsTimer = setTimeout(() => {
    persistDeviceLoginsTimer = null;
    persistDeviceLoginsNow();
  }, delayMs);
}

function extractClientIp(req: Request): string {
  const xff = req.headers['x-forwarded-for'];
  const raw =
    typeof xff === 'string' && xff.trim()
      ? xff.split(',')[0].trim()
      : Array.isArray(xff) && xff.length > 0
        ? String(xff[0]).split(',')[0].trim()
        : req.ip || req.socket?.remoteAddress || '';
  return raw.replace(/^::ffff:/i, '').trim() || '-';
}

function detectServerOsName(uaRaw: string): string {
  const ua = uaRaw.toLowerCase();
  if (!ua) return 'Tidak Diketahui';
  if (ua.includes('windows nt 10.0') || ua.includes('windows nt 11')) return 'Windows 10/11';
  if (ua.includes('windows')) return 'Windows';
  if (ua.includes('cros')) return 'ChromeOS';
  if (ua.includes('android')) return 'Android';
  if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ipod')) return 'iOS / iPadOS';
  if (ua.includes('mac os x') || ua.includes('macintosh')) return 'macOS';
  if (ua.includes('linux')) return 'Linux';
  return 'Lainnya';
}

function detectServerBrowserName(uaRaw: string): string {
  if (!uaRaw) return 'Browser';
  if (/Edg\//i.test(uaRaw)) return 'Microsoft Edge';
  if (/OPR\//i.test(uaRaw) || /Opera/i.test(uaRaw)) return 'Opera';
  if (/Firefox\//i.test(uaRaw)) return 'Mozilla Firefox';
  if (/Chrome\//i.test(uaRaw) && !/Chromium/i.test(uaRaw)) return 'Google Chrome';
  if (/Safari\//i.test(uaRaw) && !/Chrome/i.test(uaRaw)) return 'Safari';
  if (/Chromium/i.test(uaRaw)) return 'Chromium';
  return 'Browser';
}

function detectServerDeviceType(uaRaw: string, provided?: string): string {
  if (provided === 'Komputer / Laptop' || provided === 'HP / Tablet') return provided;
  const ua = uaRaw.toLowerCase();
  if (/android|iphone|ipad|ipod|mobile|tablet/.test(ua)) return 'HP / Tablet';
  return 'Komputer / Laptop';
}

function formatServerDeviceCode(deviceId: string, deviceType?: string): string {
  const clean = String(deviceId || '').trim().toUpperCase();
  if (!clean) return 'DEV-UNKNOWN';
  const prefix = String(deviceType || '').toLowerCase().includes('hp') ? 'HP' : 'PC';
  return `${prefix}-${clean.slice(0, 8)}`;
}

function upsertStudentDeviceLogin(input: {
  studentId?: string;
  studentName: string;
  nisn: string;
  kelas: string;
  token: string;
  deviceId: string;
  deviceType?: string;
  osName?: string;
  browserName?: string;
  screenResolution?: string;
  ipAddress?: string;
  userAgent?: string;
  status?: ServerStudentDeviceLoginRecord['status'];
  violationsCount?: number;
  isDeviceLocked?: boolean;
  lockedAt?: number;
  incrementLoginCount?: boolean;
}): ServerStudentDeviceLoginRecord | null {
  const cleanDeviceId = String(input.deviceId || '').trim().toLowerCase();
  const cleanToken = String(input.token || '').trim().toUpperCase();
  const cleanNisn = String(input.nisn || '-').trim() || '-';
  const cleanName = String(input.studentName || 'Siswa CBT').trim() || 'Siswa CBT';
  const cleanKelas = String(input.kelas || '-').trim() || '-';
  if (!cleanDeviceId) return null;

  const ua = String(input.userAgent || '').trim();
  const resolvedDeviceType = detectServerDeviceType(ua, input.deviceType);
  const resolvedDeviceCode = formatServerDeviceCode(cleanDeviceId, resolvedDeviceType);
  const resolvedOs =
    input.osName && input.osName.trim() ? input.osName.trim() : detectServerOsName(ua);
  const resolvedBrowser =
    input.browserName && input.browserName.trim()
      ? input.browserName.trim()
      : detectServerBrowserName(ua);

  const matchedParticipant = findParticipantByIdentity(cleanNisn, cleanName);

  const normalizedToken = cleanToken || '-';
  const room = cleanToken ? rooms[cleanToken] : undefined;
  const now = Date.now();

  const compositeKey = makeDeviceLoginCompositeKey(cleanDeviceId, normalizedToken, cleanNisn, cleanName);
  const existing = deviceLoginByCompositeKey.get(compositeKey);

  if (existing) {
    if (input.studentId) existing.studentId = input.studentId;
    existing.studentName = cleanName;
    if (cleanNisn !== '-') existing.nisn = cleanNisn;
    if (cleanKelas !== '-') existing.kelas = cleanKelas;
    if (matchedParticipant) {
      existing.ruang = matchedParticipant.roomNumber || matchedParticipant.ruang || existing.ruang;
      existing.sesi = matchedParticipant.sesi || existing.sesi;
    }
    if (room?.title) existing.roomTitle = room.title;
    existing.deviceType = resolvedDeviceType;
    existing.deviceCode = resolvedDeviceCode;
    if (resolvedOs && resolvedOs !== 'Tidak Diketahui') existing.osName = resolvedOs;
    if (resolvedBrowser && resolvedBrowser !== 'Browser') existing.browserName = resolvedBrowser;
    if (input.screenResolution) existing.screenResolution = input.screenResolution;
    if (input.ipAddress && input.ipAddress !== '-') existing.ipAddress = input.ipAddress;
    if (ua) existing.userAgent = ua;
    if (input.status) {
      // Never silently downgrade locked/blocked status on passive ping unless explicitly reset
      if (existing.status === 'diblokir' && input.status === 'login') {
        // keep diblokir until reset
      } else if (existing.status === 'selesai' && input.status !== 'selesai') {
        // keep selesai until explicitly unlocked by teacher/admin
      } else {
        existing.status = input.status;
      }
    }
    if (typeof input.violationsCount === 'number') {
      existing.violationsCount = Math.max(existing.violationsCount, input.violationsCount);
    }
    if (input.isDeviceLocked !== undefined) {
      existing.isDeviceLocked = input.isDeviceLocked;
      if (input.isDeviceLocked) {
        existing.lockedAt = input.lockedAt || existing.lockedAt || now;
      } else {
        existing.lockedAt = undefined;
      }
    }
    existing.lastActivityAt = now;
    if (input.incrementLoginCount) {
      existing.loginCount = (existing.loginCount || 1) + 1;
    }
    schedulePersistDeviceLogins(input.incrementLoginCount || input.status === 'selesai' ? 100 : 2000);
    return existing;
  }

  const created: ServerStudentDeviceLoginRecord = {
    id: `dl-${now}-${crypto.randomBytes(3).toString('hex')}`,
    studentId: input.studentId,
    studentName: cleanName,
    nisn: cleanNisn,
    kelas: cleanKelas,
    ruang: matchedParticipant?.roomNumber || matchedParticipant?.ruang || '',
    sesi: matchedParticipant?.sesi || '',
    token: normalizedToken,
    roomTitle: room?.title || '',
    deviceId: cleanDeviceId,
    deviceCode: resolvedDeviceCode,
    deviceType: resolvedDeviceType,
    osName: resolvedOs,
    browserName: resolvedBrowser,
    screenResolution: input.screenResolution || '',
    ipAddress: input.ipAddress || '-',
    userAgent: ua || '',
    status: input.status || 'login',
    loginAt: now,
    lastActivityAt: now,
    loginCount: 1,
    violationsCount: input.violationsCount ?? 0,
    isDeviceLocked: Boolean(input.isDeviceLocked),
    lockedAt: input.isDeviceLocked ? input.lockedAt || now : undefined,
  };
  studentDeviceLogins.unshift(created);
  deviceLoginByCompositeKey.set(compositeKey, created);
  // Keep up to 2000 latest login records cleanly
  if (studentDeviceLogins.length > 2000) {
    studentDeviceLogins = studentDeviceLogins.slice(0, 2000);
    rebuildDeviceLoginsIndex();
  }
  schedulePersistDeviceLogins(100);
  return created;
}

// Helper: Delay utility for retries
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Auth Context & Cloud Allowlist Synchronization API
app.get('/api/auth/session', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  return res.json({
    success: true,
    session: req.authContext,
    allowlist: {
      primaryAdminEmail: getEffectivePrimaryAdminEmail(),
      allowlistEnabled: persistedAllowlistState.allowlistEnabled,
      count: persistedAllowlistState.accounts.length,
      updatedAt: persistedAllowlistState.updatedAt,
    },
  });
});

app.post(
  '/api/auth/allowlist-sync',
  requireAuth,
  requirePrimaryAdmin,
  (req: AuthenticatedRequest, res: Response) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const incomingPrimary = String(body.primaryAdminEmail || '').trim().toLowerCase();
    const allowlistEnabled =
      typeof body.allowlistEnabled === 'boolean'
        ? body.allowlistEnabled
        : persistedAllowlistState.allowlistEnabled;
    const rawAccounts = Array.isArray(body.accounts) ? body.accounts : [];

    const normalizedAccounts: ServerAllowlistAccountEntry[] = [];
    const seenEmails = new Set<string>();
    const prevByEmail = new Map(
      persistedAllowlistState.accounts.map((a) => [a.email.toLowerCase(), a])
    );

    for (const raw of rawAccounts) {
      if (!raw || typeof raw !== 'object') continue;
      const email = String(raw.email || '').trim().toLowerCase();
      if (!email || !email.includes('@') || seenEmails.has(email)) continue;
      seenEmails.add(email);
      const prev = prevByEmail.get(email);
      const nextRole = normalizeLegacyOrValidRole(raw.role, email);
      const nextActive = raw.isActive !== false;
      const bumpedVersion =
        prev && (prev.isActive !== nextActive || prev.role !== nextRole)
          ? prev.tokenVersion + 1
          : prev?.tokenVersion ?? 1;

      normalizedAccounts.push({
        id: String(raw.id || prev?.id || email.replace(/[^a-z0-9_-]/g, '_')),
        email,
        displayName: String(raw.displayName || prev?.displayName || email.split('@')[0] || 'Guru').trim(),
        role: nextRole,
        isActive: nextActive,
        tokenVersion: bumpedVersion,
        updatedAt: new Date().toISOString(),
      });
    }

    // Pertahankan akun guru aktif yang baru dibuat oleh Admin Sekolah di server jika belum sempat masuk ke Firestore allowlist
    for (const teacher of registeredTeachers) {
      const lowerEmail = teacher.email.toLowerCase();
      if (isPrimaryAdminEmail(lowerEmail) || seenEmails.has(lowerEmail)) continue;
      const wasPreviouslyInAllowlist = prevByEmail.has(lowerEmail);
      if (!wasPreviouslyInAllowlist && teacher.isActive && teacher.status === 'Aktif') {
        seenEmails.add(lowerEmail);
        normalizedAccounts.push({
          id: lowerEmail.replace(/[^a-z0-9_-]/g, '_'),
          email: lowerEmail,
          displayName: teacher.name || lowerEmail.split('@')[0] || 'Guru',
          role: teacher.role,
          isActive: true,
          tokenVersion: teacher.tokenVersion ?? 1,
          updatedAt: new Date().toISOString(),
        });
      }
    }

    persistedAllowlistState = {
      primaryAdminEmail:
        incomingPrimary && incomingPrimary.includes('@')
          ? incomingPrimary
          : getEffectivePrimaryAdminEmail(),
      allowlistEnabled,
      accounts: normalizedAccounts,
      updatedAt: new Date().toISOString(),
    };
    persistAllowlistNow();

    // Sinkronkan status/peran & naikkan tokenVersion akun lokal yang dinonaktifkan atau berubah peran,
    // serta pastikan akun allowlist yang aktif ikut muncul di Daftar Pengguna Guru Terdaftar
    let teachersChanged = false;
    const allowByEmail = new Map(normalizedAccounts.map((a) => [a.email, a]));
    for (const teacher of registeredTeachers) {
      const lowerEmail = teacher.email.toLowerCase();
      if (isPrimaryAdminEmail(lowerEmail)) continue;
      const allowEntry = allowByEmail.get(lowerEmail);
      if (allowEntry) {
        if (!allowEntry.isActive && (teacher.isActive || teacher.status === 'Aktif')) {
          teacher.isActive = false;
          teacher.status = 'Nonaktif';
          teacher.disabledAt = new Date().toISOString();
          teacher.tokenVersion = (teacher.tokenVersion ?? 1) + 1;
          teachersChanged = true;
        } else if (allowEntry.isActive && (!teacher.isActive || teacher.status === 'Nonaktif') && !teacher.disabledAt) {
          teacher.isActive = true;
          teacher.status = 'Aktif';
          teachersChanged = true;
        }
        if (allowEntry.role !== teacher.role) {
          teacher.role = allowEntry.role;
          teacher.tokenVersion = (teacher.tokenVersion ?? 1) + 1;
          teachersChanged = true;
        }
        if (allowEntry.displayName && teacher.name !== allowEntry.displayName && !teacher.passwordHash) {
          teacher.name = allowEntry.displayName;
          teachersChanged = true;
        }
      }
    }
    if (seedTeachersFromAllowlist()) {
      teachersChanged = true;
    }
    if (teachersChanged) {
      persistTeachersNow();
    }

    return res.json({
      success: true,
      primaryAdminEmail: persistedAllowlistState.primaryAdminEmail,
      allowlistEnabled: persistedAllowlistState.allowlistEnabled,
      count: persistedAllowlistState.accounts.length,
    });
  }
);

// API 1: Generate Soal Cerdas via Gemini API with fast ThinkingConfig, Timeout & Model Failover
app.post(
  '/api/generate-questions',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  async (req: Request, res: Response) => {
  const ai = getGeminiClient();
  if (!ai) {
    return res.status(500).json({
      success: false,
      message:
        'Kunci Gemini API (GEMINI_API_KEY) belum dikonfigurasi pada server. Silakan periksa panel Settings > Secrets.',
    });
  }

  const {
    topic = 'Sistem Tata Surya & Gerak Bumi',
    subject = 'Ilmu Pengetahuan Alam (IPA)',
    grade = 'SMP Kelas 7',
    questionType = 'pilihan_ganda',
    totalQuestions = 5,
    difficulty = 'Sedang & HOTS (Analisis)',
    notes = 'Sesuai Capaian Pembelajaran Kurikulum Merdeka',
    referenceMaterial = '',
  } = req.body || {};

  const requestedCount = Math.min(Math.max(parseInt(String(totalQuestions || 5), 10) || 5, 1), 30);

  let formatInstruction = '';
  let formatLabel = String(questionType || 'pilihan_ganda');

  if (questionType === 'pgk_mcma') {
    formatLabel = 'PGK MCMA (Pilihan Ganda Kompleks - Banyak Jawaban Benar)';
    formatInstruction = `Setiap butir soal WAJIB bertipe "pgk_mcma" (Pilihan Ganda Kompleks / Multiple Choice Multiple Answers):
   - Sediakan 4 atau 5 opsi (A, B, C, D, atau E) dengan LEBIH DARI 1 jawaban yang benar (wajib minimal 2 hingga 3 jawaban benar).
   - Field "type" wajib bernilai "pgk_mcma".
   - Field "correctAnswer" wajib berisi huruf kunci jawaban benar dipisahkan koma dan spasi, contoh: "A, C" atau "A, C, D".`;
  } else if (questionType === 'pgk_kategori') {
    formatLabel = 'PGK Kategori (Pilihan Ganda Kompleks Kategori / Tabel Pernyataan)';
    formatInstruction = `Setiap butir soal WAJIB bertipe "pgk_kategori" (Pilihan Ganda Kompleks Kategori standar AKM):
   - Field "type" wajib bernilai "pgk_kategori".
   - Field "categoryLabels" wajib berisi tepat 2 label kolom kategori yang konsisten, misalnya ["Benar", "Salah"] atau ["Sesuai", "Tidak Sesuai"].
   - Field "statements" wajib berisi 3 sampai 4 pernyataan terstruktur [{ "text": "...", "correctCategory": "..." }], di mana nilai "correctCategory" HARUS persis sama dengan salah satu label di "categoryLabels" (dan kombinasinya bervariasi, jangan semuanya sama).
   - Field "options" boleh dikosongkan ([]).
   - Field "correctAnswer" wajib berisi ringkasan kunci, contoh: "1: Benar, 2: Salah, 3: Benar".`;
  } else if (questionType === 'pg_pgk_mcma_kategori') {
    const pgCount = requestedCount <= 2 ? 1 : Math.max(1, Math.round(requestedCount * 0.4));
    const mcmaCount = requestedCount <= 2 ? Math.max(0, requestedCount - pgCount) : Math.max(1, Math.round(requestedCount * 0.3));
    const katCount = Math.max(0, requestedCount - pgCount - mcmaCount);
    formatLabel = 'Campuran AKM: PG + PGK MCMA + PGK Kategori';
    formatInstruction = `Buatlah KOMBINASI PROPORSIONAL dari 3 bentuk soal asesmen standar AKM / Kurikulum Merdeka (total tepat ${requestedCount} soal):
   - Sekitar ${pgCount} soal bertipe "pilihan_ganda" (PG biasa: 4-5 opsi A-D/E dengan tepat 1 kunci jawaban benar, misal correctAnswer: "B").
   - Sekitar ${mcmaCount} soal bertipe "pgk_mcma" (PGK MCMA / Banyak Jawaban Benar: 4-5 opsi A-D/E dengan 2-3 jawaban benar; field correctAnswer dipisah koma misal "A, C, D").
   - Sekitar ${katCount} soal bertipe "pgk_kategori" (PGK Kategori: sediakan "categoryLabels" berisi tepat 2 label seperti ["Benar", "Salah"] atau ["Sesuai", "Tidak Sesuai"], serta "statements" berisi 3-4 objek { "text", "correctCategory" } yang sesuai label, dan "correctAnswer" ringkasan misal "1: Benar, 2: Salah, 3: Benar"; kosongkan "options": []).
   - Pastikan KETIGA tipe ("pilihan_ganda", "pgk_mcma", "pgk_kategori") hadir lengkap jika jumlah soal >= 3.`;
  } else if (questionType === 'campuran') {
    formatLabel = 'Campuran (PG + Isian + Uraian)';
    formatInstruction = `Buatlah kombinasi soal bertipe "pilihan_ganda", "isian", dan "uraian" secara berimbang.`;
  } else if (questionType === 'isian') {
    formatLabel = 'Isian Singkat';
    formatInstruction = `Setiap soal WAJIB bertipe "isian" dengan jawaban singkat yang pasti dan terukur (kosongkan "options": []).`;
  } else if (questionType === 'uraian') {
    formatLabel = 'Uraian / Essay';
    formatInstruction = `Setiap soal WAJIB bertipe "uraian" yang menuntut penalaran tertulis lengkap beserta pedoman kunci jawabannya (kosongkan "options": []).`;
  } else {
    formatLabel = 'Pilihan Ganda (PG)';
    formatInstruction = `Setiap soal WAJIB bertipe "pilihan_ganda" dengan 4 atau 5 opsi (A, B, C, D atau E) dan tepat 1 kunci jawaban benar (contoh: "A").`;
  }

  const prompt = `Anda adalah pakar penyusun soal evaluasi pendidikan Indonesia (asesmen kurikulum nasional / Kurikulum Merdeka & AKM).
Tugas Anda: Buatlah TEPAT ${requestedCount} butir soal dengan format ${formatLabel} untuk:
- Mata Pelajaran: ${subject}
- Tingkat / Kelas: ${grade}
- Topik / Materi: ${topic}
- Tingkat Kesulitan: ${difficulty}
- Catatan Tambahan: ${notes}
${referenceMaterial ? `- Materi Referensi Bahan Ajar Guru:\n"""\n${referenceMaterial}\n"""\n(WAJIB mengacu dan menyesuaikan soal dengan materi referensi bahan ajar di atas)` : ''}

Ketentuan Format Butir Soal:
${formatInstruction}

Ketentuan Umum:
1. Array "questions" WAJIB berisi tepat ${requestedCount} item soal lengkap (TIDAK BOLEH kosong).
2. Setiap butir soal WAJIB memiliki:
   - Stimulus bacaan/kasus yang jelas dan kontekstual (jika relevan)
   - Pertanyaan utama yang lugas dan bebas ambigu
   - Opsi jawaban (untuk pilihan_ganda / pgk_mcma) atau categoryLabels + statements (untuk pgk_kategori)
   - Kunci Jawaban yang akurat
   - Pembahasan mendalam (konseptual, sistematis, dan mudah dipahami siswa)
   - Indikator Kompetensi / Level Kognitif (misal: C2 Pemahaman, C3 Aplikasi, C4 Analisis / HOTS)
   - Bobot Poin nilai (misal: 10 atau 20)

Berikan format JSON terstruktur sesuai schema.`;

  const baseSchemaConfig = {
    systemInstruction:
      'Anda adalah asisten AI resmi Soalpintar.ai yang ahli dalam kurikulum pendidikan Indonesia dan asesmen AKM (PG, PGK MCMA, PGK Kategori, Isian, Uraian). Hasilkan output murni JSON tanpa markdown tambahan dan pastikan array questions selalu terisi lengkap sesuai jumlah dan bentuk soal yang diminta.',
    responseMimeType: 'application/json',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Judul Paket Soal Ujian' },
        subject: { type: Type.STRING },
        grade: { type: Type.STRING },
        topic: { type: Type.STRING },
        questions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              number: { type: Type.INTEGER },
              type: {
                type: Type.STRING,
                description: 'pilihan_ganda | pgk_mcma | pgk_kategori | isian | uraian',
              },
              stimulus: { type: Type.STRING, description: 'Teks stimulus, bacaan, atau pengantar soal' },
              question: { type: Type.STRING, description: 'Pertanyaan utama' },
              options: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    key: { type: Type.STRING, description: 'A, B, C, D, atau E' },
                    text: { type: Type.STRING },
                  },
                  required: ['key', 'text'],
                },
              },
              categoryLabels: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Khusus pgk_kategori: tepat 2 label kolom kategori, misal ["Benar", "Salah"] atau ["Sesuai", "Tidak Sesuai"]',
              },
              statements: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    text: { type: Type.STRING, description: 'Teks pernyataan yang dinilai' },
                    correctCategory: { type: Type.STRING, description: 'Harus persis salah satu dari categoryLabels' },
                  },
                  required: ['text', 'correctCategory'],
                },
                description: 'Khusus pgk_kategori: daftar 3-4 pernyataan beserta kategori benarnya',
              },
              correctAnswer: {
                type: Type.STRING,
                description: 'Kunci jawaban (PG: "B"; PGK MCMA: "A, C, D"; PGK Kategori: "1: Benar, 2: Salah, 3: Benar")',
              },
              explanation: { type: Type.STRING, description: 'Penjelasan dan pembahasan mendalam' },
              cognitiveLevel: { type: Type.STRING, description: 'C1/C2/C3/C4/C5/C6 atau HOTS' },
              points: { type: Type.INTEGER },
            },
            required: ['number', 'type', 'question', 'correctAnswer', 'explanation', 'cognitiveLevel', 'points'],
          },
        },
      },
      required: ['title', 'subject', 'grade', 'topic', 'questions'],
    },
  };

  const isLargeBatch = requestedCount > 6;
  const attemptsPlan = [
    { model: 'gemini-4-hydrogen', timeoutMs: isLargeBatch ? 22000 : 18000, thinkingLevel: ThinkingLevel.LOW },
    { model: 'gemini-3.1-flash-lite', timeoutMs: 36000, thinkingLevel: ThinkingLevel.MINIMAL },
  ];

  let lastError: any = null;
  let lastStatus = 503;
  let clientClosed = false;
  let activeController: AbortController | null = null;
  const attemptNotes: string[] = [];

  const onResClose = () => {
    if (!res.writableEnded) {
      clientClosed = true;
      activeController?.abort();
    }
  };
  res.on('close', onResClose);

  try {
    for (let i = 0; i < attemptsPlan.length; i++) {
      if (clientClosed) break;

      const plan = attemptsPlan[i];
      const controller = new AbortController();
      activeController = controller;
      let timedOut = false;
      const attemptStart = Date.now();
      let timer: ReturnType<typeof setTimeout> | undefined;

      try {
        console.log(`[Gemini API Request] Step ${i + 1}/${attemptsPlan.length} on model '${plan.model}'...`);
        const timeoutPromise = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
            reject(new Error(`Request ke ${plan.model} melebihi batas waktu ${plan.timeoutMs}ms`));
          }, plan.timeoutMs);
        });

        const genPromise = ai.models.generateContent({
          model: plan.model,
          contents: prompt,
          config: {
            ...baseSchemaConfig,
            abortSignal: controller.signal,
            thinkingConfig: { thinkingLevel: plan.thinkingLevel },
          },
        });
        genPromise.catch(() => {});

        const response = await Promise.race([genPromise, timeoutPromise]);

        const rawText = (response.text || '').trim();
        if (!rawText) {
          throw new Error('Respons Gemini API kosong.');
        }

        const parsed = JSON.parse(rawText);
        if (!parsed || !Array.isArray(parsed.questions) || parsed.questions.length === 0) {
          throw new Error('Model tidak menghasilkan daftar butir soal (questions kosong).');
        }

        // Normalize question shapes so pgk_mcma & pgk_kategori always have clean structured fields
        parsed.questions = parsed.questions.map((rawQ: any, idx: number) => {
          const rawType = String(rawQ?.type || '').trim().toLowerCase();
          let normType: string = 'pilihan_ganda';
          if (rawType.includes('mcma')) normType = 'pgk_mcma';
          else if (rawType.includes('kategori')) normType = 'pgk_kategori';
          else if (rawType === 'isian') normType = 'isian';
          else if (rawType === 'uraian') normType = 'uraian';
          else if (rawType === 'pilihan_ganda') normType = 'pilihan_ganda';
          else if (questionType === 'pgk_mcma' || questionType === 'pgk_kategori' || questionType === 'isian' || questionType === 'uraian') {
            normType = questionType;
          }

          const options = Array.isArray(rawQ?.options)
            ? rawQ.options.map((o: any, oIdx: number) => ({
                key: String(o?.key || String.fromCharCode(65 + oIdx)).trim().toUpperCase(),
                text: String(o?.text || '').trim(),
              }))
            : [];

          let categoryLabels = Array.isArray(rawQ?.categoryLabels)
            ? rawQ.categoryLabels.map((l: any) => String(l || '').trim()).filter(Boolean).slice(0, 2)
            : [];
          let statements = Array.isArray(rawQ?.statements)
            ? rawQ.statements
                .map((s: any) => ({
                  text: String(s?.text || '').trim(),
                  correctCategory: String(s?.correctCategory || '').trim(),
                }))
                .filter((s: any) => s.text)
            : [];

          let correctAnswer = String(rawQ?.correctAnswer || '').trim();

          if (normType === 'pgk_kategori') {
            if (categoryLabels.length < 2) {
              const inferred = Array.from(new Set(statements.map((s: any) => s.correctCategory).filter(Boolean)));
              categoryLabels = inferred.length >= 2 ? inferred.slice(0, 2) : ['Benar', 'Salah'];
            }
            statements = statements.map((s: any, sIdx: number) => {
              const matched = categoryLabels.find(
                (lbl: string) => lbl.toLowerCase() === s.correctCategory.toLowerCase()
              );
              return {
                text: s.text,
                correctCategory: matched || categoryLabels[sIdx % 2],
              };
            });
            if (!correctAnswer && statements.length > 0) {
              correctAnswer = statements
                .map((s: any, sIdx: number) => `${sIdx + 1}: ${s.correctCategory}`)
                .join(', ');
            }
          } else if (normType === 'pgk_mcma') {
            const keys = correctAnswer
              .split(/[,;/&\s]+/)
              .map((k: string) => k.trim().toUpperCase().replace(/[^A-E]/g, ''))
              .filter((k: string) => /^[A-E]$/.test(k));
            const uniqueKeys = Array.from(new Set(keys)).sort();
            if (uniqueKeys.length > 0) {
              correctAnswer = uniqueKeys.join(', ');
            }
          }

          return {
            number: idx + 1,
            type: normType,
            stimulus: String(rawQ?.stimulus || ''),
            question: String(rawQ?.question || ''),
            options: normType === 'pgk_kategori' || normType === 'isian' || normType === 'uraian' ? [] : options,
            ...(normType === 'pgk_kategori' ? { categoryLabels, statements } : {}),
            correctAnswer,
            explanation: String(rawQ?.explanation || ''),
            cognitiveLevel: String(rawQ?.cognitiveLevel || 'C3'),
            points: Number(rawQ?.points) > 0 ? Number(rawQ.points) : 10,
          };
        });

        const elapsedMs = Date.now() - attemptStart;
        console.log(`[Gemini API Success] Generated ${parsed.questions.length} questions via '${plan.model}' in ${elapsedMs}ms.`);
        return res.json({ success: true, data: parsed, usedModel: plan.model, elapsedMs });
      } catch (err: any) {
        if (clientClosed) break;
        lastError = err;
        const elapsedMs = Date.now() - attemptStart;
        const numericCode = Number(err?.status || err?.code);
        const errMsg = String(err?.message || err || '');

        if (numericCode === 400 || errMsg.includes('API_KEY_INVALID')) {
          lastStatus = 400;
        } else if (numericCode === 403 || errMsg.includes('PERMISSION_DENIED')) {
          lastStatus = 403;
        } else if (numericCode === 404 || errMsg.includes('NOT_FOUND')) {
          lastStatus = 404;
        } else if (numericCode === 429 || errMsg.includes('RESOURCE_EXHAUSTED')) {
          lastStatus = 429;
        } else if (timedOut) {
          lastStatus = 504;
        } else {
          lastStatus = 503;
        }

        attemptNotes.push(`${plan.model}:${lastStatus}(${elapsedMs}ms): ${errMsg.slice(0, 160)}`);
        console.log(
          `[Gemini API Fallback Info] Step ${i + 1} ('${plan.model}') ${
            timedOut ? `timeout ${plan.timeoutMs}ms` : `status ${lastStatus}: ${errMsg}`
          }`
        );

        // Immediate stop for invalid/unauthorized API key
        if (lastStatus === 403 || (lastStatus === 400 && errMsg.includes('API_KEY_INVALID'))) {
          break;
        }

        if (i < attemptsPlan.length - 1) {
          await sleep(300);
        }
      } finally {
        if (timer) clearTimeout(timer);
        if (activeController === controller) {
          activeController = null;
        }
      }
    }
  } finally {
    res.off('close', onResClose);
  }

  if (clientClosed || res.writableEnded) {
    return;
  }

  const rawMsg = String(lastError?.message || '');
  let friendlyMessage =
    'Layanan AI Gemini sedang sibuk atau mengalami gangguan sementara (503). Silakan klik "Generate Soal Cerdas Sekarang" kembali.';

  if (lastStatus === 403 || (lastStatus === 400 && rawMsg.includes('API_KEY_INVALID'))) {
    friendlyMessage =
      'API Key Gemini tidak valid atau ditolak (400/403). Silakan periksa API key pada panel Settings > Secrets.';
  } else if (lastStatus === 429) {
    friendlyMessage =
      'Batas kuota permintaan Gemini API sedang penuh (429). Silakan tunggu beberapa detik lalu coba kembali, atau periksa kuota di Settings > Secrets.';
  } else if (lastStatus === 404) {
    friendlyMessage = 'Model AI yang diminta tidak tersedia (404). Silakan muat ulang dan coba lagi.';
  } else if (lastStatus === 504) {
    friendlyMessage =
      'Proses pembuatan soal melebihi batas waktu server (504). Coba kurangi jumlah soal atau klik "Generate Soal Cerdas Sekarang" kembali.';
  }

  return res.status(lastStatus).json({
    success: false,
    message: friendlyMessage,
    code: lastStatus,
    attempts: attemptNotes,
  });
});

// API 2: Export Google Apps Script (GAS) Generator
app.post(
  '/api/generate-gas-script',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  (req: Request, res: Response) => {
  try {
    const { title, questions } = req.body;
    const formTitle = title || 'Kuis Soalpintar.ai';

    const gasCode = `/**
 * Google Apps Script - Otomatisasi Pembuatan Google Form Kuis
 * Dihasilkan oleh Soalpintar.ai (v2-soalpintar.ai)
 *
 * CARA MENGGUNAKAN:
 * 1. Buka script.google.com di browser Anda.
 * 2. Buat "Project Baru" (New Project).
 * 3. Hapus kode bawaan, lalu Tempel (Paste) seluruh kode di bawah ini.
 * 4. Klik tombol "Simpan" (Ctrl+S) lalu klik tombol "Jalankan" (Run).
 * 5. Berikan izin otorisasi Google Drive / Forms saat diminta pertama kali.
 * 6. Formulir kuis otomatis tersimpan di Google Drive Anda beserta kunci jawabannya!
 */

function buatKuisOtomatisSoalpintar() {
  // 1. Buat Google Form baru
  var form = FormApp.create(${JSON.stringify(formTitle + ' [Soalpintar.ai]')});
  form.setDescription("Asesmen ini disinkronkan dengan Portal Ujian Aman Anti-Curang Soalpintar.ai.\\nHarap kerjakan dengan teliti dan jujur.");
  form.setIsQuiz(true);
  form.setCollectEmail(true);
  form.setRequireLogin(false); // Bisa diubah true jika wajib akun belajar.id

  // 2. Tambahkan Data Identitas Siswa
  form.addTextItem().setTitle("Nama Lengkap Siswa").setRequired(true);
  form.addTextItem().setTitle("Nomor Induk Siswa / NISN").setRequired(true);
  form.addTextItem().setTitle("Kelas / Rombel").setRequired(true);
  form.addTextItem().setTitle("Token Akses Ujian (Misal: ZJT0P4M)").setRequired(true);

  // 3. Tambahkan Section Lembar Soal
  form.addPageBreakItem().setTitle("Lembar Pengerjaan Soal Asesmen");

  var qList = ${JSON.stringify(questions || [])};

  for (var i = 0; i < qList.length; i++) {
    var q = qList[i];
    var fullPrompt = "";
    if (q.stimulus && q.stimulus.trim() !== "") {
      fullPrompt += q.stimulus + "\\n\\n";
    }
    fullPrompt += q.question;

    if (q.type === 'pilihan_ganda' && q.options && q.options.length > 0) {
      var mcItem = form.addMultipleChoiceItem();
      mcItem.setTitle(fullPrompt).setPoints(q.points || 10).setRequired(true);

      var choices = [];
      var feedback = FormApp.createFeedback()
        .setText("Pembahasan: " + (q.explanation || "Kunci jawaban: " + q.correctAnswer))
        .build();

      var ansNorm = String(q.correctAnswer || "").trim().toUpperCase();
      for (var j = 0; j < q.options.length; j++) {
        var opt = q.options[j];
        var keyNorm = String(opt.key || "").trim().toUpperCase();
        var textNorm = String(opt.text || "").trim().toUpperCase();
        var isCorrect = (ansNorm !== "" && (keyNorm === ansNorm || textNorm === ansNorm || ansNorm.indexOf(keyNorm + ".") === 0));
        choices.push(mcItem.createChoice(opt.key + ". " + opt.text, isCorrect));
      }
      mcItem.setChoices(choices);
      mcItem.setFeedbackForCorrect(feedback);
      mcItem.setFeedbackForIncorrect(feedback);
    } else if (q.type === 'pgk_mcma' && q.options && q.options.length > 0) {
      var cbItem = form.addCheckboxItem();
      cbItem.setTitle("[PGK MCMA - Pilih lebih dari satu] " + fullPrompt).setPoints(q.points || 10).setRequired(true);

      var cbChoices = [];
      var cbFeedback = FormApp.createFeedback()
        .setText("Kunci Jawaban: " + q.correctAnswer + "\\nPembahasan: " + (q.explanation || "-"))
        .build();

      var rawKeys = String(q.correctAnswer || "").toUpperCase().split(/[^A-E]+/).filter(Boolean);
      for (var k = 0; k < q.options.length; k++) {
        var cOpt = q.options[k];
        var cKeyNorm = String(cOpt.key || "").trim().toUpperCase();
        var cIsCorrect = rawKeys.indexOf(cKeyNorm) !== -1;
        cbChoices.push(cbItem.createChoice(cOpt.key + ". " + cOpt.text, cIsCorrect));
      }
      cbItem.setChoices(cbChoices);
      cbItem.setFeedbackForCorrect(cbFeedback);
      cbItem.setFeedbackForIncorrect(cbFeedback);
    } else if (q.type === 'pgk_kategori' && q.statements && q.statements.length > 0) {
      var gridItem = form.addGridItem();
      gridItem.setTitle("[PGK Kategori] " + fullPrompt).setRequired(true);
      var rows = [];
      for (var r = 0; r < q.statements.length; r++) {
        rows.push((r + 1) + ". " + q.statements[r].text);
      }
      var cols = (q.categoryLabels && q.categoryLabels.length >= 2) ? q.categoryLabels.slice(0, 2) : ["Benar", "Salah"];
      gridItem.setRows(rows).setColumns(cols);
      gridItem.setHelpText("Kunci: " + (q.correctAnswer || "-") + " | Pembahasan: " + (q.explanation || "-"));
    } else {
      // Isian Singkat atau Uraian
      var textItem = form.addParagraphTextItem();
      textItem.setTitle(fullPrompt).setPoints(q.points || 20).setRequired(true);
      var textFeedback = FormApp.createFeedback()
        .setText("Pedoman Jawaban & Pembahasan: " + (q.explanation || q.correctAnswer))
        .build();
      textItem.setGeneralFeedback(textFeedback);
    }
  }

  Logger.log("✅ Berhasil membuat Google Form Kuis!");
  Logger.log("🔗 Tautan Pengerjaan Siswa: " + form.getPublishedUrl());
  Logger.log("✏️ Tautan Editor Guru: " + form.getEditUrl());
}
`;

    return res.json({ success: true, script: gasCode, formTitle });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

function parseGasJsonSafe(text: string): { ok: boolean; data: any; errorMessage?: string } {
  const trimmed = String(text || '').trim();
  if (!trimmed) {
    return {
      ok: false,
      data: null,
      errorMessage: 'Web App Google Apps Script mengembalikan respons kosong.',
    };
  }
  try {
    const parsed = JSON.parse(trimmed);
    return { ok: true, data: parsed };
  } catch {
    const looksLikeHtml = trimmed.startsWith('<') || /<html/i.test(trimmed);
    return {
      ok: false,
      data: { raw: trimmed.slice(0, 500) },
      errorMessage: looksLikeHtml
        ? 'Web App Google Apps Script mengembalikan halaman HTML/login, bukan JSON. Pastikan URL berakhir "/exec", deployment diatur "Execute as: Me" & "Who has access: Anyone", lalu Deploy > Manage deployments > New version.'
        : 'Respons dari Web App bukan JSON yang valid.',
    };
  }
}

// Persistent Store for Google Apps Script Web App & Code.gs Settings
export interface PersistedGasSettings {
  webAppUrl: string;
  guruName: string;
  apiSecret: string;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  customCodeGs: string;
  settingsPasswordHash: string;
  updatedAt: string | null;
}

function hashGasSettingsPassword(rawPassword: string): string {
  const clean = String(rawPassword ?? '');
  if (!clean) return '';
  return crypto
    .createHash('sha256')
    .update(`soalpintar-gas-lock:${clean}`, 'utf8')
    .digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

export interface PublicGasSettings {
  webAppUrl: string;
  guruName: string;
  hasApiSecret: boolean;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  customCodeGs: string;
  hasSettingsPassword: boolean;
  updatedAt: string | null;
}

function publicGasSettingsView(s: PersistedGasSettings): PublicGasSettings {
  const { apiSecret, settingsPasswordHash, ...rest } = s;
  return {
    ...rest,
    hasApiSecret: Boolean(apiSecret),
    hasSettingsPassword: Boolean(settingsPasswordHash),
  };
}

const GAS_SETTINGS_FILE = path.resolve(process.cwd(), '.soalpintar-gas-settings.json');
const GAS_SETTINGS_BACKUP_FILE = path.resolve(process.cwd(), '.soalpintar-gas-settings.bak.json');

function getDefaultGasSettings(): PersistedGasSettings {
  return {
    webAppUrl: '',
    guruName: 'Apendi Mukdor, S.Pd.',
    apiSecret: '',
    shuffleQuestions: true,
    shuffleOptions: false,
    customCodeGs: '',
    settingsPasswordHash: '',
    updatedAt: null,
  };
}

function normalizeParsedGasSettings(
  parsed: unknown,
  defaults: PersistedGasSettings
): PersistedGasSettings | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  return {
    webAppUrl: typeof obj.webAppUrl === 'string' ? obj.webAppUrl : defaults.webAppUrl,
    guruName:
      typeof obj.guruName === 'string' && obj.guruName.trim()
        ? obj.guruName
        : defaults.guruName,
    apiSecret: typeof obj.apiSecret === 'string' ? obj.apiSecret : '',
    shuffleQuestions:
      typeof obj.shuffleQuestions === 'boolean'
        ? obj.shuffleQuestions
        : defaults.shuffleQuestions,
    shuffleOptions:
      typeof obj.shuffleOptions === 'boolean'
        ? obj.shuffleOptions
        : defaults.shuffleOptions,
    customCodeGs: typeof obj.customCodeGs === 'string' ? obj.customCodeGs : '',
    settingsPasswordHash:
      typeof obj.settingsPasswordHash === 'string' ? obj.settingsPasswordHash : '',
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : null,
  };
}

function writeFileAtomically(filePath: string, content: string): void {
  const tempPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, content, 'utf-8');
  fs.renameSync(tempPath, filePath);
}

interface PendingAsyncFileWrite {
  serialize: () => string;
  inFlight: boolean;
  dirty: boolean;
}

const asyncFileWriteQueue = new Map<string, PendingAsyncFileWrite>();

function scheduleAsyncAtomicWrite(filePath: string, serialize: () => string): void {
  let entry = asyncFileWriteQueue.get(filePath);
  if (!entry) {
    entry = { serialize, inFlight: false, dirty: false };
    asyncFileWriteQueue.set(filePath, entry);
  } else {
    entry.serialize = serialize;
  }
  entry.dirty = true;
  if (entry.inFlight) return;
  void drainAsyncAtomicWrite(filePath, entry);
}

async function drainAsyncAtomicWrite(filePath: string, entry: PendingAsyncFileWrite): Promise<void> {
  entry.inFlight = true;
  try {
    while (entry.dirty) {
      entry.dirty = false;
      const content = entry.serialize();
      const tempPath = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
      await fs.promises.writeFile(tempPath, content, 'utf-8');
      await fs.promises.rename(tempPath, filePath);
    }
  } catch (err) {
    console.warn(`Async atomic write failed for ${filePath}:`, err);
  } finally {
    entry.inFlight = false;
    if (entry.dirty) {
      void drainAsyncAtomicWrite(filePath, entry);
    }
  }
}

function flushPendingAsyncWritesSync(): void {
  if (persistRoomsTimer) {
    clearTimeout(persistRoomsTimer);
    persistRoomsTimer = null;
    try {
      writeFileAtomically(
        ROOMS_STATE_FILE,
        JSON.stringify({ rooms, completedFormLocks, updatedAt: new Date().toISOString() })
      );
    } catch (err) {
      console.warn('Could not flush rooms state on shutdown:', err);
    }
  }
  if (persistDeviceLoginsTimer) {
    clearTimeout(persistDeviceLoginsTimer);
    persistDeviceLoginsTimer = null;
    try {
      writeFileAtomically(DEVICE_LOGINS_FILE, JSON.stringify(studentDeviceLogins));
    } catch (err) {
      console.warn('Could not flush device logins on shutdown:', err);
    }
  }
  for (const [filePath, entry] of asyncFileWriteQueue.entries()) {
    if (entry.dirty) {
      entry.dirty = false;
      try {
        writeFileAtomically(filePath, entry.serialize());
      } catch (err) {
        console.warn(`Could not flush pending write for ${filePath}:`, err);
      }
    }
  }
}

function loadPersistedGasSettings(): PersistedGasSettings {
  const defaults = getDefaultGasSettings();
  try {
    if (fs.existsSync(GAS_SETTINGS_FILE)) {
      const raw = fs.readFileSync(GAS_SETTINGS_FILE, 'utf-8');
      const parsed = normalizeParsedGasSettings(JSON.parse(raw), defaults);
      if (parsed) {
        if (!fs.existsSync(GAS_SETTINGS_BACKUP_FILE)) {
          try {
            writeFileAtomically(GAS_SETTINGS_BACKUP_FILE, JSON.stringify(parsed, null, 2));
          } catch {
            // Ignore non-fatal backup sync warning
          }
        }
        return parsed;
      }
    }
  } catch (err) {
    console.warn('Could not read primary persisted GAS settings, trying backup:', err);
  }

  try {
    if (fs.existsSync(GAS_SETTINGS_BACKUP_FILE)) {
      const rawBak = fs.readFileSync(GAS_SETTINGS_BACKUP_FILE, 'utf-8');
      const parsedBak = normalizeParsedGasSettings(JSON.parse(rawBak), defaults);
      if (parsedBak) {
        try {
          writeFileAtomically(GAS_SETTINGS_FILE, JSON.stringify(parsedBak, null, 2));
        } catch {
          // Ignore non-fatal restore warning
        }
        return parsedBak;
      }
    }
  } catch (err) {
    console.warn('Could not read backup persisted GAS settings:', err);
  }

  return defaults;
}

let persistedGasSettings: PersistedGasSettings = loadPersistedGasSettings();

function savePersistedGasSettings(next: PersistedGasSettings): PersistedGasSettings {
  persistedGasSettings = next;
  const serialized = JSON.stringify(next, null, 2);
  try {
    writeFileAtomically(GAS_SETTINGS_FILE, serialized);
  } catch (err) {
    console.warn('Could not write persisted GAS settings:', err);
  }
  try {
    writeFileAtomically(GAS_SETTINGS_BACKUP_FILE, serialized);
  } catch (err) {
    console.warn('Could not write backup persisted GAS settings:', err);
  }
  return persistedGasSettings;
}

// Enforce authentication on ALL /api/gas/* routes and HTTP methods
app.use('/api/gas', requireAuth);

// API 2a: Get / Save Google Apps Script Web App & Code.gs Settings (Survives logout & reload)
app.get(
  '/api/gas/settings',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  (_req: Request, res: Response) => {
    return res.json({ success: true, settings: publicGasSettingsView(persistedGasSettings) });
  }
);

const handleUpsertGasSettings = (req: Request, res: Response) => {
  const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
  const {
    settingsPasswordHash: _ignoredSettingsPasswordHash,
    passwordHash: _ignoredPasswordHash,
    explicitAdminSave,
    ...allowedUpdates
  } = rawBody as Record<string, unknown>;

  if (explicitAdminSave !== true) {
    return res.status(403).json({
      success: false,
      message:
        'Setting Web App (Code.gs) terkunci dan hanya dapat diubah secara eksplisit oleh Administrator Utama melalui menu Setting Web App.',
    });
  }

  let nextSettingsPasswordHash = persistedGasSettings.settingsPasswordHash;
  if (typeof allowedUpdates.settingsPassword === 'string') {
    const plainSettingsPassword = allowedUpdates.settingsPassword.trim();
    if (plainSettingsPassword) {
      if (plainSettingsPassword.length < MIN_TEACHER_PASSWORD_LENGTH) {
        return res.status(400).json({
          success: false,
          message: `Kata sandi Setting Web App minimal harus ${MIN_TEACHER_PASSWORD_LENGTH} karakter agar lebih aman.`,
        });
      }
      nextSettingsPasswordHash = hashPassword(plainSettingsPassword);
    }
  }

  const incomingSecret =
    typeof allowedUpdates.apiSecret === 'string' ? allowedUpdates.apiSecret.trim() : '';
  const next: PersistedGasSettings = {
    webAppUrl:
      allowedUpdates.webAppUrl !== undefined
        ? String(allowedUpdates.webAppUrl || '').trim()
        : persistedGasSettings.webAppUrl,
    guruName:
      allowedUpdates.guruName !== undefined
        ? String(allowedUpdates.guruName || '').trim() || persistedGasSettings.guruName || 'Guru'
        : persistedGasSettings.guruName,
    apiSecret: incomingSecret ? incomingSecret : persistedGasSettings.apiSecret,
    shuffleQuestions:
      allowedUpdates.shuffleQuestions !== undefined
        ? Boolean(allowedUpdates.shuffleQuestions)
        : persistedGasSettings.shuffleQuestions,
    shuffleOptions:
      allowedUpdates.shuffleOptions !== undefined
        ? Boolean(allowedUpdates.shuffleOptions)
        : persistedGasSettings.shuffleOptions,
    customCodeGs:
      typeof allowedUpdates.customCodeGs === 'string'
        ? allowedUpdates.customCodeGs
        : persistedGasSettings.customCodeGs,
    settingsPasswordHash: nextSettingsPasswordHash,
    updatedAt: new Date().toISOString(),
  };

  savePersistedGasSettings(next);
  return res.json({ success: true, settings: publicGasSettingsView(persistedGasSettings) });
};

app.put('/api/gas/settings', requireAuth, requirePrimaryAdmin, handleUpsertGasSettings);
app.post('/api/gas/settings', requireAuth, requirePrimaryAdmin, handleUpsertGasSettings);
app.patch('/api/gas/settings', requireAuth, requirePrimaryAdmin, handleUpsertGasSettings);
app.all('/api/gas/settings', requireAuth, requirePrimaryAdmin, (_req: Request, res: Response) => {
  return res.status(405).json({ success: false, message: 'Method Not Allowed' });
});

app.post('/api/gas/settings/sync', requireAuth, requirePrimaryAdmin, (req: Request, res: Response) => {
  const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
  const {
    settingsPasswordHash: _ignoredSettingsPasswordHash,
    passwordHash: _ignoredPasswordHash,
    ...allowedUpdates
  } = rawBody as Record<string, unknown>;

  const hasServerSaved = Boolean(
    persistedGasSettings.updatedAt ||
      persistedGasSettings.webAppUrl ||
      persistedGasSettings.customCodeGs ||
      persistedGasSettings.apiSecret ||
      persistedGasSettings.settingsPasswordHash
  );
  if (!hasServerSaved) {
    const clientUrl =
      typeof allowedUpdates.webAppUrl === 'string' ? allowedUpdates.webAppUrl.trim() : '';
    const clientCustomCode =
      typeof allowedUpdates.customCodeGs === 'string' ? allowedUpdates.customCodeGs : '';
    const clientSecret =
      typeof allowedUpdates.apiSecret === 'string' ? allowedUpdates.apiSecret.trim() : '';
    const clientGuruName =
      typeof allowedUpdates.guruName === 'string' ? allowedUpdates.guruName.trim() : '';
    const plainSettingsPassword =
      typeof allowedUpdates.settingsPassword === 'string'
        ? allowedUpdates.settingsPassword.trim()
        : '';

    let nextSettingsPasswordHash = persistedGasSettings.settingsPasswordHash;
    if (plainSettingsPassword) {
      if (plainSettingsPassword.length < MIN_TEACHER_PASSWORD_LENGTH) {
        return res.status(400).json({
          success: false,
          message: `Kata sandi Setting Web App minimal harus ${MIN_TEACHER_PASSWORD_LENGTH} karakter agar lebih aman.`,
        });
      }
      nextSettingsPasswordHash = hashPassword(plainSettingsPassword);
    }

    if (clientUrl || clientCustomCode || clientSecret || nextSettingsPasswordHash) {
      savePersistedGasSettings({
        webAppUrl: clientUrl,
        guruName: clientGuruName || persistedGasSettings.guruName,
        apiSecret: clientSecret,
        shuffleQuestions:
          allowedUpdates.shuffleQuestions !== undefined
            ? Boolean(allowedUpdates.shuffleQuestions)
            : persistedGasSettings.shuffleQuestions,
        shuffleOptions:
          allowedUpdates.shuffleOptions !== undefined
            ? Boolean(allowedUpdates.shuffleOptions)
            : persistedGasSettings.shuffleOptions,
        customCodeGs: clientCustomCode,
        settingsPasswordHash: nextSettingsPasswordHash,
        updatedAt: new Date().toISOString(),
      });
    }
  }
  return res.json({ success: true, settings: publicGasSettingsView(persistedGasSettings) });
});
app.all('/api/gas/settings/sync', requireAuth, requirePrimaryAdmin, (_req: Request, res: Response) => {
  return res.status(405).json({ success: false, message: 'Method Not Allowed' });
});

function verifyStoredGasPassword(rawPassword: string, storedHash: string): boolean {
  if (!storedHash || !rawPassword) return false;
  if (storedHash.includes(':')) {
    return verifyPassword(rawPassword, storedHash);
  }
  const candidateSha256 = hashGasSettingsPassword(rawPassword);
  const matchedLegacy = safeEqualHex(candidateSha256, storedHash);
  if (matchedLegacy) {
    // Auto-upgrade legacy SHA-256 hash ke scrypt tersalt
    try {
      const minLen = Math.min(MIN_TEACHER_PASSWORD_LENGTH, Math.max(1, rawPassword.length));
      savePersistedGasSettings({
        ...persistedGasSettings,
        settingsPasswordHash: hashPassword(rawPassword, minLen),
        updatedAt: new Date().toISOString(),
      });
    } catch {
      // Tetap izinkan login walau upgrade disk gagal
    }
  }
  return matchedLegacy;
}

app.post(
  '/api/gas/settings/verify-password',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  (req: Request, res: Response) => {
    const password = String(req.body?.password ?? '');
    if (!persistedGasSettings.settingsPasswordHash) {
      return res.json({ success: true, verified: true, hasSettingsPassword: false });
    }
    if (!password) {
      return res.status(400).json({
        success: false,
        verified: false,
        message: 'Harap masukkan kata sandi Setting Web App.',
      });
    }
    if (!verifyStoredGasPassword(password, persistedGasSettings.settingsPasswordHash)) {
      return res.status(401).json({
        success: false,
        verified: false,
        message: 'Kata sandi Setting Web App tidak sesuai.',
      });
    }
    return res.json({ success: true, verified: true, hasSettingsPassword: true });
  }
);

app.post('/api/gas/settings/password', requireAuth, requirePrimaryAdmin, (req: Request, res: Response) => {
  const body = req.body || {};
  const action = body.action === 'remove' ? 'remove' : 'set';
  const currentPassword = String(body.currentPassword ?? '');
  const newPassword = String(body.newPassword ?? '').trim();
  const adminEmail = String(body.adminEmail ?? '').trim().toLowerCase();
  const adminPassword = String(body.adminPassword ?? '');

  if (persistedGasSettings.settingsPasswordHash) {
    let authorized = false;
    if (currentPassword) {
      authorized = verifyStoredGasPassword(currentPassword, persistedGasSettings.settingsPasswordHash);
    }
    if (!authorized && adminEmail && adminPassword) {
      const candidateAdmin = registeredTeachers.find(
        (t) =>
          t.email.toLowerCase() === adminEmail &&
          (isPrimaryAdminEmail(t.email) || t.role === 'Admin Sekolah') &&
          t.status !== 'Nonaktif' &&
          t.isActive
      );
      if (candidateAdmin && verifyPassword(adminPassword, candidateAdmin.passwordHash)) {
        authorized = true;
      }
    }
    if (!authorized) {
      return res.status(401).json({
        success: false,
        message: 'Kata sandi Setting Web App saat ini atau kata sandi Admin tidak sesuai.',
      });
    }
  }

  if (action === 'remove') {
    savePersistedGasSettings({
      ...persistedGasSettings,
      settingsPasswordHash: '',
      updatedAt: new Date().toISOString(),
    });
    return res.json({
      success: true,
      hasSettingsPassword: false,
      message: 'Proteksi kata sandi Setting Web App telah dinonaktifkan.',
    });
  }

  if (newPassword.length < MIN_TEACHER_PASSWORD_LENGTH) {
    return res.status(400).json({
      success: false,
      message: `Kata sandi baru minimal harus ${MIN_TEACHER_PASSWORD_LENGTH} karakter agar lebih aman.`,
    });
  }

  const nextHash = hashPassword(newPassword);
  savePersistedGasSettings({
    ...persistedGasSettings,
    settingsPasswordHash: nextHash,
    updatedAt: new Date().toISOString(),
  });

  return res.json({
    success: true,
    hasSettingsPassword: true,
    message: 'Kata sandi Setting Web App berhasil disimpan dan diaktifkan.',
  });
});

// API 2b: Test Connection to Google Apps Script Web App (Code.gs v3.6)
app.post(
  '/api/gas/test-connection',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  async (req: Request, res: Response) => {
  try {
    const { webAppUrl } = req.body || {};
    const cleanUrl = String(webAppUrl || persistedGasSettings.webAppUrl || '').trim();
    if (!cleanUrl || !cleanUrl.startsWith('https://script.google.com/macros/s/')) {
      return res.status(400).json({
        success: false,
        message: 'URL Web App tidak valid. Format harus: https://script.google.com/macros/s/.../exec',
      });
    }

    const resolvedToken = String(persistedGasSettings.apiSecret || '').trim();

    // Uji via POST { action: 'ping', token } agar token tidak berada di URL dan API_SECRET ikut tervalidasi (v3.6)
    const pingPayload: Record<string, any> = { action: 'ping' };
    if (resolvedToken) {
      pingPayload.token = resolvedToken;
    }

    const postRes = await fetch(cleanUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pingPayload),
      redirect: 'follow',
    });

    const postText = await postRes.text();
    const postParsed = parseGasJsonSafe(postText);

    if (postRes.ok && postParsed.ok && postParsed.data) {
      const data = postParsed.data;
      if (data.status === 'ok' || data.status === 'success') {
        const ver = String(data.version || data.script_version || '3.6');
        return res.json({
          success: true,
          message: 'Koneksi ke Web App Google Apps Script & validasi token berhasil terhubung!',
          data,
          version: ver,
          needsScriptUpdate: ver !== '3.6',
        });
      }
      if (data.code === 'unauthorized') {
        return res.status(401).json({
          success: false,
          message:
            data.message ||
            'Otorisasi gagal. Pastikan API Secret di Pengaturan Web App sama persis dengan Script Property API_SECRET di Apps Script.',
          data,
          version: data.version || data.script_version || '3.6',
        });
      }
    }

    // Fallback ke GET ?action=version untuk Web App versi < 3.6 yang belum mendukung POST action
    const tokenParam = resolvedToken ? `&token=${encodeURIComponent(resolvedToken)}` : '';
    const testUrl = cleanUrl.includes('?')
      ? `${cleanUrl}&action=version${tokenParam}`
      : `${cleanUrl}?action=version${tokenParam}`;
    const response = await fetch(testUrl, {
      method: 'GET',
      redirect: 'follow',
    });

    const text = await response.text();
    const parsed = parseGasJsonSafe(text);
    if (!response.ok || !parsed.ok) {
      return res.status(400).json({
        success: false,
        message: parsed.errorMessage || `Web App mengembalikan status HTTP ${response.status}.`,
        data: parsed.data,
      });
    }

    const data = parsed.data || {};
    if (data.status === 'error') {
      return res.status(400).json({
        success: false,
        message: data.message || 'Web App mengembalikan error.',
        data,
      });
    }

    const detectedVer = String(data.version || data.script_version || '3.5.2');
    return res.json({
      success: true,
      message:
        detectedVer === '3.6'
          ? 'Koneksi ke Web App Google Apps Script v3.6 berhasil terhubung!'
          : `Web App v${detectedVer} terhubung. Disarankan memperbarui Code.gs ke v3.6 untuk keamanan & fitur terbaru.`,
      data,
      version: detectedVer,
      needsScriptUpdate: detectedVer !== '3.6',
    });
  } catch (err: any) {
    console.error('GAS connection test error:', err);
    return res.status(500).json({
      success: false,
      message: 'Gagal menghubungi Web App Google Apps Script: ' + (err.message || 'Network error'),
    });
  }
});

function formatGasErrorMessage(data: Record<string, any> | undefined, hasServerSecret: boolean, fallback: string): string {
  const rawMsg = String(data?.message || '').trim();
  if (data?.code === 'unauthorized' || /token api tidak valid|api_secret/i.test(rawMsg)) {
    if (!hasServerSecret) {
      return 'Token API (API Secret) belum tersimpan di server Pengaturan Web App. Silakan buka menu Pengaturan Web App (Code.gs), masukkan API Secret yang sama persis dengan Script Property API_SECRET di Google Apps Script Anda, lalu klik Simpan.';
    }
    return 'Token API tidak valid: API Secret di Pengaturan Web App tidak cocok dengan Script Property API_SECRET pada Google Apps Script Anda. Silakan buka menu Pengaturan Web App dan samakan nilainya.';
  }
  return rawMsg || fallback;
}

// API 2c: Create Google Form directly via Google Apps Script Web App
app.post(
  '/api/gas/create-form',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  async (req: Request, res: Response) => {
  try {
    const {
      webAppUrl,
      title,
      quiz_id,
      guru_name = 'Guru',
      folder_name,
      questions = [],
      shuffle_questions = false,
      shuffle_options = false,
    } = req.body || {};

    const cleanUrl = String(webAppUrl || persistedGasSettings.webAppUrl || '').trim();
    if (!cleanUrl || !cleanUrl.startsWith('https://script.google.com/macros/s/')) {
      return res.status(400).json({
        success: false,
        message: 'URL Web App belum dikonfigurasi. Silakan atur di menu Pengaturan Web App.',
      });
    }

    const resolvedToken = String(persistedGasSettings.apiSecret || '').trim();

    // Normalisasi payload agar lolos validasi ketat v3.6 (1-200 soal, 2-10 opsi, answer integer 0-based)
    const sanitizedQuestions = (Array.isArray(questions) ? questions : [])
      .slice(0, 200)
      .map((q: any, idx: number) => {
        const cleanedText = String(q?.question || '')
          .replace(/^[\s\u00A0]*(?:undefined\s*\.?\s*|\.+\s+|(?:no\.?\s*)?\d{1,3}[\.\)\-:]\s+)+/i, '')
          .trim()
          .slice(0, 1000);
        const rawOptions = Array.isArray(q?.options) ? q.options.slice(0, 10) : [];
        const isEssay =
          q?.type === 'essay' ||
          q?.type === 'uraian' ||
          q?.type === 'isian' ||
          rawOptions.length < 2;

        if (isEssay) {
          return {
            number: q?.number !== undefined && q?.number !== null ? q.number : '',
            type: 'essay',
            question: cleanedText || `Pertanyaan ${idx + 1}`,
            options: [],
            answer: 0,
          };
        }

        const safeAnswerNum = Number(q?.answer);
        const boundedAnswer =
          Number.isInteger(safeAnswerNum) && safeAnswerNum >= 0 && safeAnswerNum < rawOptions.length
            ? safeAnswerNum
            : 0;

        return {
          number: q?.number !== undefined && q?.number !== null ? q.number : '',
          type: 'choice',
          question: cleanedText || `Pertanyaan ${idx + 1}`,
          options: rawOptions,
          answer: boundedAnswer,
        };
      });

    const payload: Record<string, any> = {
      title: String(title || 'Quiz soalpintar.ai'),
      quiz_id,
      guru_name,
      folder_name: folder_name || guru_name,
      questions: sanitizedQuestions,
      shuffle_questions: Boolean(shuffle_questions),
      shuffle_options: Boolean(shuffle_options),
    };
    if (resolvedToken) {
      payload.token = resolvedToken;
    }

    const response = await fetch(cleanUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'follow',
    });

    const text = await response.text();
    const parsed = parseGasJsonSafe(text);
    if (!response.ok || !parsed.ok) {
      return res.status(400).json({
        success: false,
        message: parsed.errorMessage || `Web App mengembalikan status HTTP ${response.status}.`,
        data: parsed.data,
      });
    }

    const data = parsed.data || {};
    if (data.status === 'error') {
      return res.status(data.code === 'unauthorized' ? 401 : 400).json({
        success: false,
        code: data.code,
        message: formatGasErrorMessage(data, Boolean(resolvedToken), 'Gagal membuat Google Form.'),
      });
    }
    if (!data.form_url) {
      return res.status(400).json({
        success: false,
        message:
          data.message ||
          'Web App tidak mengembalikan form_url. Pastikan kode Code.gs v3.6 sudah di-Deploy sebagai New version.',
        data,
      });
    }

    const detectedVer = String(data.script_version || data.version || '');
    return res.json({
      success: true,
      data,
      form_url: data.form_url,
      edit_url: data.edit_url,
      form_id: data.form_id,
      folder: data.folder,
      updated: Boolean(data.updated),
      stale: Boolean(data.stale),
      note: data.note || '',
      needsScriptUpdate: detectedVer !== '3.6',
    });
  } catch (err: any) {
    console.error('GAS create form error:', err);
    return res.status(500).json({
      success: false,
      message: 'Gagal membuat Google Form via Web App: ' + (err.message || 'Error'),
    });
  }
});

// API 2d: Get Google Form responses & live student scores via Web App (v3.6 POST action + legacy GET fallback)
app.post(
  '/api/gas/get-responses',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  async (req: Request, res: Response) => {
  try {
    const {
      webAppUrl,
      form_id,
      since,
      offset = 0,
      limit = 1000,
      summary_only,
      nocache,
    } = req.body || {};
    const cleanUrl = String(webAppUrl || persistedGasSettings.webAppUrl || '').trim();
    const cleanFormId = String(form_id || '').trim();
    const resolvedToken = String(persistedGasSettings.apiSecret || '').trim();

    if (!cleanUrl || !cleanUrl.startsWith('https://script.google.com/macros/s/')) {
      return res.status(400).json({
        success: false,
        message: 'URL Web App Google Apps Script belum valid.',
      });
    }

    if (!cleanFormId) {
      return res.status(400).json({ success: false, message: 'webAppUrl dan form_id wajib diisi' });
    }

    if (cleanFormId === 'e' || /^1FAIpQL/i.test(cleanFormId)) {
      return res.status(400).json({
        success: false,
        message:
          'ID yang dimasukkan berasal dari tautan siswa (/forms/d/e/1FAIpQL.../viewform). Google Apps Script membutuhkan ID Editor (/forms/d/<ID_FORM>/edit) atau Form ID dari Bank Soal.',
      });
    }

    // Prioritaskan POST action (v3.6) agar token tidak muncul di URL query string
    const postBody: Record<string, any> = {
      action: 'responses',
      form_id: cleanFormId,
      offset: Number(offset) || 0,
      limit: Number(limit) || 1000,
    };
    if (since !== undefined && since !== null && since !== '') postBody.since = since;
    if (summary_only) postBody.summary_only = true;
    if (nocache) postBody.nocache = true;
    if (resolvedToken) postBody.token = resolvedToken;

    let response = await fetch(cleanUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(postBody),
      redirect: 'follow',
    });

    let text = await response.text();
    let parsed = parseGasJsonSafe(text);

    // Fallback ke GET hanya jika Web App versi lama menolak POST action
    const maybeOldScript =
      !parsed.ok ||
      (parsed.data?.status === 'error' &&
        parsed.data?.code !== 'unauthorized' &&
        parsed.data?.code !== 'forbidden' &&
        parsed.data?.code !== 'no_access' &&
        String(parsed.data?.version || '') !== '3.6');

    if (maybeOldScript) {
      const params = new URLSearchParams({
        action: 'responses',
        form_id: cleanFormId,
        offset: String(Number(offset) || 0),
        limit: String(Number(limit) || 1000),
      });
      if (since) params.set('since', String(since));
      if (summary_only) params.set('summary_only', '1');
      if (nocache) params.set('nocache', '1');
      if (resolvedToken) params.set('token', resolvedToken);

      const separator = cleanUrl.includes('?') ? '&' : '?';
      const fetchUrl = `${cleanUrl}${separator}${params.toString()}`;
      response = await fetch(fetchUrl, {
        method: 'GET',
        redirect: 'follow',
      });
      text = await response.text();
      parsed = parseGasJsonSafe(text);
    }

    if (!response.ok || !parsed.ok) {
      return res.status(400).json({
        success: false,
        message: parsed.errorMessage || `Web App mengembalikan status HTTP ${response.status}.`,
        data: parsed.data,
      });
    }

    const data = parsed.data || {};
    if (data.status === 'error') {
      const rawMsg = String(data.message || '');
      const friendlyMessage =
        data.code === 'forbidden' || /di luar folder/i.test(rawMsg)
          ? 'Form berada di luar folder v2-soalpintar.ai di Google Drive Anda. Solusi: (1) Pindahkan file Google Form tersebut ke dalam folder "v2-soalpintar.ai" di Google Drive, ATAU (2) Buka script.google.com > Project Settings > Script Properties lalu tambahkan ALLOW_ANY_FORM dengan nilai 1.'
          : formatGasErrorMessage(
              data,
              Boolean(resolvedToken),
              'Google Form tidak ditemukan atau tidak dapat diakses.'
            );
      return res.status(data.code === 'unauthorized' ? 401 : 400).json({
        success: false,
        message: friendlyMessage,
        data,
      });
    }

    return res.json({ success: true, data });
  } catch (err: any) {
    console.error('GAS get responses error:', err);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengambil respons dari Google Form: ' + (err.message || 'Error'),
    });
  }
});

// API 2e: Configure shuffle questions & shuffle options on a linked Google Form via Apps Script (set_shuffle)
app.post(
  '/api/gas/set-shuffle',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  async (req: Request, res: Response) => {
  try {
    const {
      webAppUrl,
      form_id,
      questions = false,
      options = false,
    } = req.body || {};

    const cleanUrl = String(webAppUrl || persistedGasSettings.webAppUrl || '').trim();
    const cleanFormId = String(form_id || '').trim();
    const resolvedToken = String(persistedGasSettings.apiSecret || '').trim();

    if (!cleanUrl || !cleanUrl.startsWith('https://script.google.com/macros/s/')) {
      return res.status(400).json({
        success: false,
        message: 'URL Web App Google Apps Script belum valid. Silakan atur di Setting Web App (Code.gs).',
      });
    }

    if (!cleanFormId) {
      return res.status(400).json({
        success: false,
        message: 'ID Google Form wajib diisi sebelum menyimpan pengaturan acak.',
      });
    }

    if (cleanFormId === 'e' || /^1FAIpQL/i.test(cleanFormId)) {
      return res.status(400).json({
        success: false,
        message: 'Link yang dimasukkan adalah tautan siswa (/forms/d/e/...). Gunakan link editor (/forms/d/<ID>/edit).',
      });
    }

    const postBody: Record<string, any> = {
      action: 'set_shuffle',
      form_id: cleanFormId,
      questions: Boolean(questions),
      options: Boolean(options),
    };
    if (resolvedToken) postBody.token = resolvedToken;

    let response = await fetch(cleanUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(postBody),
      redirect: 'follow',
    });

    let text = await response.text();
    let parsed = parseGasJsonSafe(text);

    const maybeOldScript =
      !parsed.ok ||
      (parsed.data?.status === 'error' &&
        parsed.data?.code !== 'unauthorized' &&
        parsed.data?.code !== 'forbidden' &&
        String(parsed.data?.version || '') !== '3.6');

    if (maybeOldScript) {
      const params = new URLSearchParams({
        action: 'set_shuffle',
        form_id: cleanFormId,
        questions: questions ? '1' : '0',
        options: options ? '1' : '0',
      });
      if (resolvedToken) params.set('token', resolvedToken);
      const separator = cleanUrl.includes('?') ? '&' : '?';
      response = await fetch(`${cleanUrl}${separator}${params.toString()}`, {
        method: 'GET',
        redirect: 'follow',
      });
      text = await response.text();
      parsed = parseGasJsonSafe(text);
    }

    if (!response.ok || !parsed.ok) {
      return res.status(400).json({
        success: false,
        message: parsed.errorMessage || `Web App mengembalikan status HTTP ${response.status}.`,
        data: parsed.data,
      });
    }

    const data = parsed.data || {};
    if (data.status === 'error') {
      return res.status(data.code === 'unauthorized' ? 401 : 400).json({
        success: false,
        message: formatGasErrorMessage(
          data,
          Boolean(resolvedToken),
          'Gagal menerapkan pengaturan acak di Google Form.'
        ),
        data,
      });
    }

    return res.json({
      success: true,
      data,
      shuffle_questions: Boolean(data.shuffle_questions),
      shuffle_options: Boolean(data.shuffle_options),
      options_message: data.options_message || '',
    });
  } catch (err: any) {
    console.error('GAS set shuffle error:', err);
    return res.status(500).json({
      success: false,
      message: 'Gagal menyimpan pengaturan acak ke Google Form: ' + (err.message || 'Error'),
    });
  }
});

function isRoomExpired(room: LiveExamRoom): boolean {
  if (!room.expiryDateTime) return false;
  const ts = new Date(room.expiryDateTime).getTime();
  return Number.isFinite(ts) && ts > 0 && Date.now() > ts;
}

// API 3: Get Room / Token Info
app.get('/api/rooms/:token', (req: Request, res: Response) => {
  const token = req.params.token.toUpperCase();
  const viewer = String(req.query.viewer || '').toLowerCase();
  const room = rooms[token];
  if (!room) {
    return res.status(404).json({ success: false, notFound: true, message: 'Token ujian tidak ditemukan atau telah kedaluwarsa.' });
  }
  if (viewer === 'teacher') {
    return void requireAuth(req as AuthenticatedRequest, res, () => {
      requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas')(
        req as AuthenticatedRequest,
        res,
        () => {
          const authReq = req as AuthenticatedRequest;
          if (!canAccessRoom(authReq.authContext, room)) {
            return res.status(403).json({
              success: false,
              message: 'Anda tidak memiliki izin akses untuk ruang ujian ini.',
            });
          }
          return res.json({ success: true, room: enrichRoomParticipants(room) });
        }
      );
    });
  }
  const publicRoom = sanitizePublicRoomView(room);
  if (room.isActive === false) {
    return res.status(403).json({ success: false, paused: true, message: 'Token ujian sedang dijeda sementara oleh pengawas.', room: publicRoom });
  }
  if (isRoomExpired(room)) {
    return res.status(403).json({ success: false, expired: true, message: 'Masa berlaku token ujian telah berakhir.', room: publicRoom });
  }
  return res.json({ success: true, room: publicRoom });
});

// API 3b: Check if Device ID / Identity is already locked for this exam token or Google Form link
app.get('/api/rooms/:token/check-device', (req: Request, res: Response) => {
  const token = req.params.token.toUpperCase();
  const room = rooms[token];
  const deviceId = String(req.query.deviceId || '').trim().toLowerCase();
  const nisn = String(req.query.nisn || '').trim().toLowerCase();
  const googleFormUrl = String(req.query.googleFormUrl || '').trim();
  const localCompletedAt = Number(req.query.localCompletedAt || 0);

  if (room?.isActive === false) {
    return res.json({
      success: true,
      locked: false,
      paused: true,
      message: 'Token ujian sedang dijeda sementara oleh pengawas.',
    });
  }
  if (room && isRoomExpired(room)) {
    return res.json({
      success: true,
      locked: false,
      expired: true,
      message: 'Masa berlaku token ujian telah berakhir.',
    });
  }

  const lock = findMatchingDeviceLock(token, room, deviceId, nisn, googleFormUrl);

  let unlockedByTeacher = false;
  if (!lock && room?.unlockedLocks && localCompletedAt > 0) {
    unlockedByTeacher = room.unlockedLocks.some((u) => {
      const matchDev = Boolean(deviceId && u.deviceId && u.deviceId.toLowerCase() === deviceId);
      const matchNisn = Boolean(nisn && nisn !== '-' && u.nisn && u.nisn.toLowerCase() === nisn);
      return (matchDev || matchNisn) && u.unlockedAt > localCompletedAt;
    });
  }

  return res.json({
    success: true,
    locked: Boolean(lock),
    unlockedByTeacher,
    lockInfo: lock,
  });
});

// API 4: Create or Update Exam Room
app.post(
  '/api/rooms',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  (req: AuthenticatedRequest, res: Response) => {
    try {
      const {
        token,
        title,
        subject,
        grade,
        totalQuestions = 0,
        durationMinutes = 90,
        maxViolations = 3,
        waitingRoomEnabled = false,
        isExamStarted,
        isActive,
        expiryDateTime,
        googleFormUrl,
        googleFormEditUrl,
        driveFolderUrl,
        sharedEmails,
        status,
      } = req.body;

      const normalizedToken = String(token || Math.random().toString(36).substring(2, 9)).trim().toUpperCase();
      if (!normalizedToken) {
        return res.status(400).json({ success: false, message: 'Kode token tidak boleh kosong.' });
      }
      const existing = rooms[normalizedToken];
      const ctx = req.authContext!;
      if (existing && !canMutateRoom(ctx, existing)) {
        return res.status(403).json({
          success: false,
          message: 'Anda tidak memiliki hak akses untuk mengubah ruang ujian milik guru lain atau sesi yang telah selesai.',
        });
      }

      const safeTotalQ = Math.max(
        0,
        Number.isFinite(Number(totalQuestions)) ? Number(totalQuestions) : 0
      );
      const safeDuration = Math.max(0, Number.isFinite(Number(durationMinutes)) ? Number(durationMinutes) : 90);
      const safeMaxViolations = Math.max(1, Number(maxViolations) || 3);

      const remainingSeconds = existing
        ? existing.durationMinutes === safeDuration
          ? existing.remainingSeconds
          : safeDuration * 60
        : safeDuration * 60;

      const mergedShared = Array.from(
        new Set([
          ...(Array.isArray(existing?.sharedEmails) ? existing.sharedEmails : []),
          ...(Array.isArray(sharedEmails) ? sharedEmails : []),
        ]
          .map((e) => String(e || '').trim().toLowerCase())
          .filter((e) => e.includes('@')))
      );

      const nextStatus: 'scheduled' | 'active' | 'finished' =
        status === 'scheduled' || status === 'active' || status === 'finished'
          ? status
          : existing?.status || 'active';

      rooms[normalizedToken] = {
        token: normalizedToken,
        quizId: existing?.quizId || 'quiz-' + Date.now(),
        ownerId: existing?.ownerId || ctx.subjectId,
        ownerEmail: existing?.ownerEmail || ctx.email,
        sharedEmails: mergedShared,
        status: nextStatus,
        title: String(title || existing?.title || 'Asesmen Ujian Berbasis Komputer'),
        subject: String(subject || existing?.subject || 'Umum'),
        grade: String(grade || existing?.grade || 'Kelas VII'),
        totalQuestions: safeTotalQ,
        durationMinutes: safeDuration,
        remainingSeconds,
        maxViolations: safeMaxViolations,
        waitingRoomEnabled: Boolean(waitingRoomEnabled),
        isExamStarted:
          isExamStarted !== undefined ? Boolean(isExamStarted) : !Boolean(waitingRoomEnabled),
        isActive: isActive !== undefined ? Boolean(isActive) : (existing?.isActive ?? true),
        expiryDateTime:
          expiryDateTime !== undefined ? String(expiryDateTime || '') : (existing?.expiryDateTime || ''),
        googleFormUrl:
          googleFormUrl !== undefined ? String(googleFormUrl || '') : (existing?.googleFormUrl || ''),
        googleFormEditUrl:
          googleFormEditUrl !== undefined ? String(googleFormEditUrl || '') : (existing?.googleFormEditUrl || ''),
        driveFolderUrl: String(
          driveFolderUrl || existing?.driveFolderUrl || 'https://drive.google.com/drive/folders/v2-soalpintar-ai'
        ),
        createdAt: existing?.createdAt || Date.now(),
        participants: existing?.participants || {},
        completedLocks: existing?.completedLocks || [],
        unlockedLocks: existing?.unlockedLocks || [],
        lastBroadcastAlert: existing?.lastBroadcastAlert ?? null,
      };

      persistRoomsNow();
      return res.json({ success: true, room: rooms[normalizedToken] });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

// API 5: Student Join / Ping / Violation Sync
app.post('/api/rooms/:token/student-sync', async (req: Request, res: Response) => {
  const token = req.params.token.toUpperCase();
  const room = rooms[token];
  if (!room) {
    return res.status(404).json({ success: false, message: 'Token tidak valid' });
  }
  if (room.isActive === false) {
    return res.status(403).json({ success: false, paused: true, message: 'Token ujian sedang dijeda sementara oleh guru.' });
  }
  if (isRoomExpired(room)) {
    return res.status(403).json({ success: false, expired: true, message: 'Masa berlaku token ujian telah berakhir.' });
  }

  const {
    studentId,
    name,
    nisn,
    kelas,
    status,
    newViolation,
    score,
    totalScore,
    currentQuestionIndex,
    deviceId,
    deviceType,
    googleFormUrl,
    bypassDeviceLock,
  } = req.body || {};

  const teacherCtx = await resolveOptionalTeacherOrFirebaseContext(req);
  const rawStudentToken = extractStudentSessionToken(req);
  const studentSession = !teacherCtx ? await verifyStudentExamSessionToken(rawStudentToken) : null;

  if (!teacherCtx) {
    if (!studentSession || (studentSession.token !== token && studentSession.token !== '*')) {
      return res.status(401).json({
        success: false,
        message: 'Sesi ujian siswa tidak valid atau telah berakhir. Silakan login ulang di portal ujian.',
      });
    }
    const cleanBodyNisn = String(nisn || '-').trim().toLowerCase();
    if (
      studentSession.nisn &&
      studentSession.nisn !== '-' &&
      cleanBodyNisn &&
      cleanBodyNisn !== '-' &&
      studentSession.nisn !== cleanBodyNisn
    ) {
      return res.status(403).json({
        success: false,
        message: 'Identitas NISN tidak sesuai dengan sesi ujian siswa yang terverifikasi.',
      });
    }
    const cleanBodyDev = String(deviceId || '').trim().toLowerCase();
    if (studentSession.deviceId && cleanBodyDev && studentSession.deviceId !== cleanBodyDev) {
      return res.status(403).json({
        success: false,
        message: 'ID perangkat tidak sesuai dengan sesi ujian siswa yang terverifikasi.',
      });
    }

    const regParticipant = findParticipantByIdentity(cleanBodyNisn, name);
    if (regParticipant && regParticipant.status === 'Nonaktif') {
      return res.status(403).json({
        success: false,
        message: `Akun peserta "${regParticipant.name}" sedang dinonaktifkan oleh pengawas.`,
      });
    }
  }

  // Hanya guru/admin terautentikasi yang diizinkan mengabaikan device lock (mode pratinjau)
  const effectiveBypassDeviceLock = Boolean(bypassDeviceLock && teacherCtx !== null);

  if (!effectiveBypassDeviceLock && status !== 'selesai') {
    const existingLock = findMatchingDeviceLock(token, room, deviceId, nisn, googleFormUrl);
    if (existingLock) {
      return res.json({
        success: true,
        alreadyCompleted: true,
        lockInfo: existingLock,
        roomRemainingSeconds: room.remainingSeconds,
        isExamStarted: room.isExamStarted,
      });
    }
  }

  let participant = room.participants[studentId];

  if (!participant) {
    participant = {
      id: studentId,
      name: name || 'Siswa CBT',
      nisn: nisn || '-',
      kelas: kelas || '-',
      token: token,
      status: room.waitingRoomEnabled && !room.isExamStarted ? 'ruang_tunggu' : 'mengerjakan',
      startedAt: Date.now(),
      lastPing: Date.now(),
      violationsCount: 0,
      violationsLog: [],
      currentQuestionIndex: 1,
      deviceId: deviceId ? String(deviceId) : undefined,
      deviceType: deviceType ? String(deviceType) : undefined,
    };
    room.participants[studentId] = participant;
  }

  if (!effectiveBypassDeviceLock && participant.status === 'selesai') {
    const existingLock = findMatchingDeviceLock(token, room, deviceId, nisn, googleFormUrl);
    return res.json({
      success: true,
      alreadyCompleted: true,
      participant,
      lockInfo: existingLock || undefined,
      roomRemainingSeconds: room.remainingSeconds,
      isExamStarted: room.isExamStarted,
      isBlocked: false,
    });
  }

  const clientIp = extractClientIp(req);
  const clientUa = String(req.headers['user-agent'] || '');

  // Update ping and data
  participant.lastPing = Date.now();
  if (deviceId) participant.deviceId = String(deviceId);
  if (deviceType) participant.deviceType = String(deviceType);
  if (participant.deviceId) {
    participant.deviceCode = formatServerDeviceCode(participant.deviceId, participant.deviceType);
  }
  if (req.body.osName) participant.osName = String(req.body.osName);
  else if (!participant.osName && clientUa) participant.osName = detectServerOsName(clientUa);
  if (req.body.browserName) participant.browserName = String(req.body.browserName);
  else if (!participant.browserName && clientUa) participant.browserName = detectServerBrowserName(clientUa);
  if (req.body.screenResolution) participant.screenResolution = String(req.body.screenResolution);
  if (clientIp && clientIp !== '-') participant.ipAddress = clientIp;
  if (currentQuestionIndex !== undefined && Number.isFinite(Number(currentQuestionIndex))) {
    participant.currentQuestionIndex = Math.max(1, Math.min(500, Math.round(Number(currentQuestionIndex))));
  }
  if (totalScore !== undefined && Number.isFinite(Number(totalScore))) {
    participant.totalScore = Math.max(1, Math.min(10000, Number(totalScore)));
  }
  if (score !== undefined && Number.isFinite(Number(score))) {
    const maxCap = Math.max(1, Number(participant.totalScore) || 10000);
    participant.score = Math.min(maxCap, Math.max(0, Number(score)));
  }
  enrichParticipantRoomInfo(participant);

  if (newViolation) {
    participant.violationsCount += 1;
    participant.violationsLog.push({
      id: 'v-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      timestamp: Date.now(),
      type: newViolation.type,
      penaltySeconds: newViolation.penaltySeconds || 10,
    });

    if (participant.violationsCount >= room.maxViolations) {
      participant.status = 'diblokir';
    }
  }

  const allowedStudentStatuses = new Set(['ruang_tunggu', 'mengerjakan', 'terputus', 'selesai']);
  if (
    typeof status === 'string' &&
    allowedStudentStatuses.has(status) &&
    participant.status !== 'diblokir' &&
    (effectiveBypassDeviceLock || participant.status !== 'selesai')
  ) {
    participant.status = status as StudentParticipant['status'];
  }

  // Lock device + identity when exam is submitted
  if (status === 'selesai' && !effectiveBypassDeviceLock) {
    const cleanDevice = String(deviceId || participant.deviceId || '').trim().toLowerCase();
    const lockRecord: ExamDeviceLockRecord = {
      token,
      googleFormUrl: googleFormUrl || room.googleFormUrl || '',
      deviceId: cleanDevice,
      nisn: String(nisn || participant.nisn || '-').trim(),
      studentName: String(name || participant.name || 'Siswa CBT').trim(),
      completedAt: Date.now(),
    };
    if (!room.completedLocks) room.completedLocks = [];
    const alreadyInRoom = room.completedLocks.some(
      (l) =>
        (cleanDevice && l.deviceId.toLowerCase() === cleanDevice) ||
        (lockRecord.nisn !== '-' && l.nisn.toLowerCase() === lockRecord.nisn.toLowerCase())
    );
    if (!alreadyInRoom && cleanDevice) {
      room.completedLocks.push(lockRecord);
    }
    const formKey = normalizeFormLinkKey(lockRecord.googleFormUrl);
    if (formKey && cleanDevice) {
      const alreadyInForm = completedFormLocks.some(
        (l) =>
          normalizeFormLinkKey(l.googleFormUrl) === formKey &&
          l.deviceId.toLowerCase() === cleanDevice
      );
      if (!alreadyInForm) {
        completedFormLocks.push(lockRecord);
      }
    }
  }

  if (participant.deviceId) {
    try {
      upsertStudentDeviceLogin({
        studentId: participant.id,
        studentName: participant.name,
        nisn: participant.nisn,
        kelas: participant.kelas,
        token,
        deviceId: participant.deviceId,
        deviceType: participant.deviceType,
        osName: participant.osName,
        browserName: participant.browserName,
        screenResolution: participant.screenResolution,
        ipAddress: clientIp,
        userAgent: clientUa,
        status: participant.status,
        violationsCount: participant.violationsCount,
        isDeviceLocked: status === 'selesai' && !effectiveBypassDeviceLock ? true : undefined,
        lockedAt: status === 'selesai' && !effectiveBypassDeviceLock ? Date.now() : undefined,
      });
    } catch (err) {
      console.warn('Non-fatal device login sync error during student-sync:', err);
    }
  }

  const responseWarning = participant.warningMessage || room.lastBroadcastAlert || null;
  // Clear warning after delivered
  if (participant.warningMessage) participant.warningMessage = null;

  schedulePersistRooms(status === 'selesai' || newViolation ? 100 : 2000);

  return res.json({
    success: true,
    participant,
    roomRemainingSeconds: room.remainingSeconds,
    isExamStarted: room.isExamStarted,
    warningMessage: responseWarning,
    isBlocked: participant.status === 'diblokir',
  });
});

// API 6: Teacher Actions (Peringatan, Izinkan Ulang, Perpanjang Waktu)
app.post(
  '/api/rooms/:token/actions',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const token = req.params.token.toUpperCase();
    const room = rooms[token];
    if (!room) {
      return res.status(404).json({ success: false, message: 'Room tidak ditemukan' });
    }
    if (!canAccessRoom(req.authContext, room)) {
      return res.status(403).json({
        success: false,
        message: 'Anda tidak memiliki hak akses untuk mengontrol ruang ujian ini.',
      });
    }
    if (room.status === 'finished' && !req.authContext?.isPrimaryAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Sesi ujian telah selesai (finished) dan dikunci; hanya Administrator Utama yang dapat mengubahnya.',
      });
    }

    const { action, studentId, studentIds, message, addMinutes } = req.body;

    if (action === 'send_warning') {
      const msg = message || 'Peringatan Pengawas: Fokus pada lembar ujian Anda!';
      if (Array.isArray(studentIds) && studentIds.length > 0) {
        for (const sid of studentIds) {
          if (sid && room.participants[sid]) {
            room.participants[sid].warningMessage = msg;
          }
        }
      } else if (studentId && room.participants[studentId]) {
        room.participants[studentId].warningMessage = msg;
      } else {
        room.lastBroadcastAlert = message || 'Peringatan Umum Pengawas: Tetap tertib dalam mengerjakan ujian!';
      }
      persistRoomsNow();
      return res.json({ success: true, message: 'Peringatan berhasil dikirim.' });
    }

    if (action === 'reset_unblock' || action === 'reset_device_lock') {
      const targetDeviceId = String(req.body.deviceId || '').trim().toLowerCase();
      const targetNisn = String(req.body.nisn || '').trim().toLowerCase();

      if (studentId && room.participants[studentId]) {
        const p = room.participants[studentId];
        const pDevice = (p.deviceId || targetDeviceId || '').toLowerCase();
        const pNisn = (p.nisn || targetNisn || '').toLowerCase();

        if (room.completedLocks) {
          room.completedLocks = room.completedLocks.filter(
            (l) =>
              !(
                (pDevice && l.deviceId.toLowerCase() === pDevice) ||
                (pNisn && pNisn !== '-' && l.nisn.toLowerCase() === pNisn)
              )
          );
        }

        for (let i = completedFormLocks.length - 1; i >= 0; i--) {
          const l = completedFormLocks[i];
          if (
            (pDevice && l.deviceId.toLowerCase() === pDevice) ||
            (pNisn && pNisn !== '-' && l.nisn.toLowerCase() === pNisn)
          ) {
            completedFormLocks.splice(i, 1);
          }
        }

        p.status = 'mengerjakan';
        p.violationsCount = 0;
        p.lastPing = Date.now();
        if (!room.unlockedLocks) room.unlockedLocks = [];
        room.unlockedLocks.push({ deviceId: pDevice, nisn: pNisn, unlockedAt: Date.now() });
        for (const rec of studentDeviceLogins) {
          if (
            rec.token.toUpperCase() === token &&
            ((pDevice && rec.deviceId.toLowerCase() === pDevice) ||
              (pNisn && pNisn !== '-' && rec.nisn.toLowerCase() === pNisn))
          ) {
            rec.isDeviceLocked = false;
            rec.lockedAt = undefined;
            rec.violationsCount = 0;
            if (rec.status === 'diblokir' || rec.status === 'selesai') {
              rec.status = 'mengerjakan';
            }
          }
        }
        clearSubmittedResultKey(token, p.nisn, p.name);
        persistDeviceLoginsNow();
        persistRoomsNow();
        return res.json({
          success: true,
          message: `Akses & kunci perangkat untuk ${p.name} berhasil dibuka ulang.`,
        });
      }

      if (targetDeviceId || targetNisn) {
        if (room.completedLocks) {
          room.completedLocks = room.completedLocks.filter(
            (l) =>
              !(
                (targetDeviceId && l.deviceId.toLowerCase() === targetDeviceId) ||
                (targetNisn && targetNisn !== '-' && l.nisn.toLowerCase() === targetNisn)
              )
          );
        }
        for (let i = completedFormLocks.length - 1; i >= 0; i--) {
          const l = completedFormLocks[i];
          if (
            (targetDeviceId && l.deviceId.toLowerCase() === targetDeviceId) ||
            (targetNisn && targetNisn !== '-' && l.nisn.toLowerCase() === targetNisn)
          ) {
            completedFormLocks.splice(i, 1);
          }
        }
        if (!room.unlockedLocks) room.unlockedLocks = [];
        room.unlockedLocks.push({
          deviceId: targetDeviceId,
          nisn: targetNisn,
          unlockedAt: Date.now(),
        });
        clearSubmittedResultKey(token, targetNisn);
        persistRoomsNow();
        return res.json({ success: true, message: 'Kunci perangkat berhasil di-reset.' });
      }

      return res.status(400).json({ success: false, message: 'Siswa atau perangkat tidak ditemukan' });
    }

    if (action === 'extend_time') {
      const mins = Number(addMinutes) || 15;
      room.durationMinutes = Math.max(1, room.durationMinutes + mins);
      room.remainingSeconds = Math.max(0, room.remainingSeconds + mins * 60);
      persistRoomsNow();
      return res.json({ success: true, remainingSeconds: room.remainingSeconds, durationMinutes: room.durationMinutes });
    }

    if (action === 'set_duration') {
      const rawMins = Number(req.body.durationMinutes);
      const newMins = Number.isFinite(rawMins) ? Math.max(1, Math.min(600, Math.round(rawMins))) : room.durationMinutes;
      room.durationMinutes = newMins;
      room.remainingSeconds = newMins * 60;
      persistRoomsNow();
      return res.json({
        success: true,
        durationMinutes: room.durationMinutes,
        remainingSeconds: room.remainingSeconds,
      });
    }

    if (action === 'start_exam') {
      if (req.body.durationMinutes !== undefined) {
        const rawMins = Number(req.body.durationMinutes);
        if (Number.isFinite(rawMins) && rawMins >= 1) {
          const newMins = Math.min(600, Math.round(rawMins));
          room.durationMinutes = newMins;
          room.remainingSeconds = newMins * 60;
        }
      }
      room.isExamStarted = true;
      room.status = 'active';
      for (const sid in room.participants) {
        if (room.participants[sid].status === 'ruang_tunggu') {
          room.participants[sid].status = 'mengerjakan';
        }
      }
      persistRoomsNow();
      return res.json({
        success: true,
        isExamStarted: true,
        durationMinutes: room.durationMinutes,
        remainingSeconds: room.remainingSeconds,
      });
    }

    if (action === 'pause_exam') {
      room.isExamStarted = false;
      persistRoomsNow();
      return res.json({ success: true, isExamStarted: false });
    }

    if (action === 'set_exam_started') {
      room.isExamStarted = Boolean(req.body.isExamStarted);
      if (room.isExamStarted) {
        room.status = 'active';
        for (const sid in room.participants) {
          if (room.participants[sid].status === 'ruang_tunggu') {
            room.participants[sid].status = 'mengerjakan';
          }
        }
      }
      persistRoomsNow();
      return res.json({ success: true, isExamStarted: room.isExamStarted });
    }

    if (action === 'set_active') {
      room.isActive = Boolean(req.body.isActive);
      persistRoomsNow();
      return res.json({ success: true, isActive: room.isActive });
    }

    if (action === 'finish_exam') {
      if (req.authContext?.canonicalRole === 'Pengawas') {
        return res.status(403).json({
          success: false,
          message: 'Pengawas tidak memiliki hak akses untuk mengakhiri permanen status ujian.',
        });
      }
      room.status = 'finished';
      room.isExamStarted = false;
      persistRoomsNow();
      return res.json({ success: true, status: room.status });
    }

    return res.status(400).json({ success: false, message: 'Aksi tidak dikenal' });
  }
);

// API 7: Get All Rooms for Teacher Dashboard (scoped by ownership/sharedEmails/role)
app.get(
  '/api/rooms',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const enrichedRooms = Object.values(rooms)
      .filter((r) => canAccessRoom(req.authContext, r))
      .map((r) => enrichRoomParticipants(r));
    return res.json({ success: true, rooms: enrichedRooms });
  }
);

// Public Student Portal summary of active, non-expired rooms (omits participants & private edit URLs)
app.get('/api/portal/rooms', (_req: Request, res: Response) => {
  const now = Date.now();
  const activeRooms = Object.values(rooms)
    .filter((r) => {
      if (!r || !r.token || r.isActive === false) return false;
      if (r.expiryDateTime) {
        const exp = new Date(r.expiryDateTime).getTime();
        if (Number.isFinite(exp) && exp > 0 && now > exp) return false;
      }
      return true;
    })
    .map((r) => ({
      token: r.token,
      title: r.title,
      subject: r.subject,
      grade: r.grade,
      isActive: r.isActive !== false,
      expiryDateTime: r.expiryDateTime || '',
    }));
  return res.json({ success: true, rooms: activeRooms });
});

// API 7a: Synchronize persisted client tokens with server rooms (scoped & non-destructive for Pengawas)
app.post(
  '/api/rooms/sync',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const replaceAll = Boolean(req.body?.replaceAll);
    const incoming = Array.isArray(req.body?.tokens) ? req.body.tokens : [];

    if (ctx.canonicalRole === 'Pengawas') {
      if (replaceAll) {
        return res.status(403).json({
          success: false,
          message: 'Pengawas tidak memiliki hak akses untuk menghapus atau mengganti seluruh ruang ujian.',
        });
      }
      return res.json({
        success: true,
        rooms: Object.values(rooms).filter((r) => canAccessRoom(ctx, r)),
      });
    }

    let mutated = false;
    const keepSet = new Set<string>();
    for (const item of incoming) {
      if (!item || typeof item !== 'object' || !item.token) continue;
      const tok = String(item.token).trim().toUpperCase();
      if (!tok) continue;
      keepSet.add(tok);

      const existing = rooms[tok];
      if (existing) {
        if (!canMutateRoom(ctx, existing)) continue;
        existing.title = String(item.quizTitle || item.title || existing.title || 'Ujian CBT');
        existing.subject = String(item.subject || existing.subject || 'Umum');
        existing.grade = String(item.grade || existing.grade || 'SMP');
        existing.totalQuestions = Math.max(
          0,
          Number.isFinite(Number(item.totalQuestions))
            ? Number(item.totalQuestions)
            : existing.totalQuestions
        );
        existing.maxViolations = Math.max(1, Number(item.maxViolations ?? existing.maxViolations) || 3);
        existing.waitingRoomEnabled =
          item.waitingRoomEnabled !== undefined ? Boolean(item.waitingRoomEnabled) : existing.waitingRoomEnabled;
        existing.isExamStarted =
          item.isExamStarted !== undefined ? Boolean(item.isExamStarted) : existing.isExamStarted;
        if (item.isActive !== undefined) existing.isActive = Boolean(item.isActive);
        if (item.expiryDateTime !== undefined) existing.expiryDateTime = String(item.expiryDateTime || '');
        if (item.durationMinutes !== undefined && Number.isFinite(Number(item.durationMinutes))) {
          const nextDur = Math.max(0, Number(item.durationMinutes));
          if (existing.durationMinutes !== nextDur) {
            existing.durationMinutes = nextDur;
            existing.remainingSeconds = nextDur * 60;
          }
        }
        if (item.googleFormUrl !== undefined) existing.googleFormUrl = String(item.googleFormUrl || '');
        if (item.googleFormEditUrl !== undefined) existing.googleFormEditUrl = String(item.googleFormEditUrl || '');
        if (item.driveFolderUrl !== undefined) existing.driveFolderUrl = String(item.driveFolderUrl || existing.driveFolderUrl);
        if (!existing.ownerEmail) existing.ownerEmail = ctx.email;
        if (!existing.ownerId) existing.ownerId = ctx.subjectId;
        mutated = true;
      } else {
        const dur =
          item.durationMinutes !== undefined && Number.isFinite(Number(item.durationMinutes))
            ? Math.max(0, Number(item.durationMinutes))
            : 90;
        const totalQ =
          item.totalQuestions !== undefined && Number.isFinite(Number(item.totalQuestions))
            ? Math.max(0, Number(item.totalQuestions))
            : 0;
        rooms[tok] = {
          token: tok,
          quizId: String(item.quizId || 'quiz-' + tok),
          ownerId: ctx.subjectId,
          ownerEmail: ctx.email,
          sharedEmails: [],
          status: 'active',
          title: String(item.quizTitle || item.title || 'Ujian CBT'),
          subject: String(item.subject || 'Umum'),
          grade: String(item.grade || 'SMP'),
          totalQuestions: totalQ,
          durationMinutes: dur,
          remainingSeconds: dur * 60,
          maxViolations: Math.max(1, Number(item.maxViolations) || 3),
          waitingRoomEnabled: Boolean(item.waitingRoomEnabled),
          isExamStarted: item.isExamStarted !== undefined ? Boolean(item.isExamStarted) : !Boolean(item.waitingRoomEnabled),
          isActive: item.isActive !== undefined ? Boolean(item.isActive) : true,
          expiryDateTime: item.expiryDateTime ? String(item.expiryDateTime) : '',
          googleFormUrl: String(item.googleFormUrl || ''),
          googleFormEditUrl: String(item.googleFormEditUrl || ''),
          driveFolderUrl: String(item.driveFolderUrl || 'https://drive.google.com'),
          createdAt: Number(item.createdAt) || Date.now(),
          participants: {},
          completedLocks: [],
          unlockedLocks: [],
          lastBroadcastAlert: null,
        };
        mutated = true;
      }
    }

    // Only prune rooms that caller has permission to mutate when explicitly instructed
    if (replaceAll && keepSet.size > 0) {
      for (const existingKey of Object.keys(rooms)) {
        if (!keepSet.has(existingKey) && canMutateRoom(ctx, rooms[existingKey])) {
          delete rooms[existingKey];
          mutated = true;
        }
      }
    }

    if (mutated) {
      persistRoomsNow();
    }

    return res.json({
      success: true,
      rooms: Object.values(rooms).filter((r) => canAccessRoom(ctx, r)),
    });
  }
);

// API 7b: Delete a single Live Exam Room / Token
app.delete(
  '/api/rooms/:token',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  (req: AuthenticatedRequest, res: Response) => {
    const token = req.params.token.toUpperCase();
    const existing = rooms[token];
    if (existing && !canMutateRoom(req.authContext, existing)) {
      return res.status(403).json({
        success: false,
        message: 'Anda tidak memiliki izin untuk menghapus ruang ujian ini.',
      });
    }
    if (existing) {
      delete rooms[token];
    }
    for (let i = completedFormLocks.length - 1; i >= 0; i--) {
      if (completedFormLocks[i].token.toUpperCase() === token) {
        completedFormLocks.splice(i, 1);
      }
    }
    persistRoomsNow();
    return res.json({ success: true, deletedToken: token });
  }
);

// API 8: Clear Data & Reset Logs / Live Sessions / Rooms (Primary Admin Exclusive)
app.post('/api/admin/clear-data', requireAuth, requirePrimaryAdmin, (req: Request, res: Response) => {
  const scope = String(req.body?.scope || 'live_sessions');
  const clearRooms = Boolean(req.body?.clearRooms);
  const activeTokens = Array.isArray(req.body?.activeTokens)
    ? new Set(req.body.activeTokens.map((t: unknown) => String(t).toUpperCase()))
    : null;

  if (scope === 'violations') {
    for (const tokenKey of Object.keys(rooms)) {
      const room = rooms[tokenKey];
      for (const sid of Object.keys(room.participants || {})) {
        const p = room.participants[sid];
        p.violationsCount = 0;
        p.violationsLog = [];
        if (p.status === 'diblokir') {
          p.status = 'mengerjakan';
        }
      }
    }
  }

  if (scope === 'live_sessions') {
    for (const tokenKey of Object.keys(rooms)) {
      if (clearRooms || (activeTokens && !activeTokens.has(tokenKey))) {
        delete rooms[tokenKey];
      } else {
        rooms[tokenKey].participants = {};
        rooms[tokenKey].completedLocks = [];
        rooms[tokenKey].unlockedLocks = [];
        rooms[tokenKey].lastBroadcastAlert = null;
      }
    }
    completedFormLocks.splice(0, completedFormLocks.length);
    studentDeviceLogins = [];
    rebuildDeviceLoginsIndex();
    submittedResultKeys.clear();
    persistDeviceLoginsNow();
  }

  if (scope === 'tokens' || scope === 'all') {
    for (const tokenKey of Object.keys(rooms)) {
      delete rooms[tokenKey];
    }
    completedFormLocks.splice(0, completedFormLocks.length);
    studentDeviceLogins = [];
    rebuildDeviceLoginsIndex();
    submittedResultKeys.clear();
    persistDeviceLoginsNow();
    if (scope === 'all') {
      pendingExamResults = [];
      persistPendingExamResultsNow();
    }
  }

  if (scope === 'restore') {
    for (const tokenKey of Object.keys(rooms)) {
      delete rooms[tokenKey];
    }
    completedFormLocks.splice(0, completedFormLocks.length);
    studentDeviceLogins = [];
    rebuildDeviceLoginsIndex();
    submittedResultKeys.clear();
    persistDeviceLoginsNow();
    const seeded = createInitialSeededRooms();
    for (const [k, v] of Object.entries(seeded)) {
      rooms[k] = v;
    }
  }

  persistRoomsNow();
  return res.json({ success: true, scope, roomsCount: Object.keys(rooms).length });
});

// ==========================================================
// Student Login & Computer / Laptop Device ID Monitor API
// ==========================================================
app.post('/api/student-login', async (req: Request, res: Response) => {
  const body = req.body || {};
  const cleanName = String(body.name || body.studentName || '').trim();
  const cleanNisn = String(body.nisn || '-').trim() || '-';
  const cleanKelas = String(body.kelas || '-').trim() || '-';
  const cleanToken = String(body.token || '').trim().toUpperCase();
  const cleanDeviceId = String(body.deviceId || '').trim().toLowerCase();

  if (!cleanName || !cleanToken || !cleanDeviceId) {
    return res.status(400).json({
      success: false,
      message: 'Nama siswa, token ujian, dan ID komputer/perangkat wajib dikirim.',
    });
  }

  const room = rooms[cleanToken];
  if (room) {
    if (room.isActive === false) {
      return res.status(403).json({
        success: false,
        message: 'Token ujian sedang dijeda sementara oleh pengawas.',
      });
    }
    if (isRoomExpired(room)) {
      return res.status(403).json({
        success: false,
        message: 'Masa berlaku token ujian telah berakhir.',
      });
    }
  }

  const regParticipant = findParticipantByIdentity(cleanNisn, cleanName);
  if (regParticipant && regParticipant.status === 'Nonaktif') {
    return res.status(403).json({
      success: false,
      message: `Akun peserta "${regParticipant.name}" sedang dinonaktifkan oleh pengawas.`,
    });
  }

  const existingLock = findMatchingDeviceLock(
    cleanToken,
    room,
    cleanDeviceId,
    cleanNisn,
    room?.googleFormUrl || String(body.googleFormUrl || '')
  );

  let record: ServerStudentDeviceLoginRecord | null = null;
  try {
    record = upsertStudentDeviceLogin({
      studentName: cleanName,
      nisn: cleanNisn,
      kelas: cleanKelas,
      token: cleanToken,
      deviceId: cleanDeviceId,
      deviceType: typeof body.deviceType === 'string' ? body.deviceType : undefined,
      osName: typeof body.osName === 'string' ? body.osName : undefined,
      browserName: typeof body.browserName === 'string' ? body.browserName : undefined,
      screenResolution:
        typeof body.screenResolution === 'string' ? body.screenResolution : undefined,
      ipAddress: extractClientIp(req),
      userAgent: String(req.headers['user-agent'] || ''),
      status: existingLock ? 'selesai' : 'login',
      isDeviceLocked: Boolean(existingLock),
      lockedAt: existingLock?.completedAt,
      incrementLoginCount: true,
    });
  } catch (err) {
    console.warn('Non-fatal device activity log failure during student login:', err);
  }

  const studentSessionToken = await signStudentExamSessionToken({
    token: cleanToken,
    nisn: cleanNisn,
    studentName: cleanName,
    deviceId: cleanDeviceId,
  });

  try {
    res.cookie(STUDENT_SESSION_COOKIE_NAME, studentSessionToken, getStudentCookieOptions(req));
  } catch {
    // Tetap kembalikan token di JSON agar client memakai X-Student-Session jika cookie tidak tersedia
  }

  return res.json({
    success: true,
    record,
    studentSessionToken,
    locked: Boolean(existingLock),
    lockInfo: existingLock,
  });
});

app.get('/api/student/me', async (req: Request, res: Response) => {
  const rawStudentToken = extractStudentSessionToken(req);
  const session = await verifyStudentExamSessionToken(rawStudentToken);
  if (!session) {
    return res.status(401).json({
      success: false,
      message: 'Sesi peserta tidak ditemukan atau telah berakhir.',
    });
  }

  const cleanToken = String(session.token || '').trim().toUpperCase();
  if (cleanToken && cleanToken !== '*') {
    const room = rooms[cleanToken];
    if (room) {
      if (room.isActive === false) {
        return res.status(403).json({
          success: false,
          paused: true,
          message: 'Token ujian sedang dijeda sementara oleh pengawas.',
        });
      }
      if (isRoomExpired(room)) {
        return res.status(403).json({
          success: false,
          expired: true,
          message: 'Masa berlaku token ujian telah berakhir.',
        });
      }
    }
  }

  const regParticipant = findParticipantByIdentity(session.nisn, session.studentName);
  if (regParticipant && regParticipant.status === 'Nonaktif') {
    return res.status(403).json({
      success: false,
      message: `Akun peserta "${regParticipant.name}" sedang dinonaktifkan oleh pengawas.`,
    });
  }

  return res.json({
    success: true,
    student: {
      token: cleanToken,
      nisn: session.nisn,
      studentName: session.studentName,
      deviceId: session.deviceId,
    },
    studentSessionToken: rawStudentToken,
  });
});

app.post('/api/student/logout', (req: Request, res: Response) => {
  try {
    res.clearCookie(STUDENT_SESSION_COOKIE_NAME, getStudentClearCookieOptions(req));
  } catch {
    // Ignore cookie transport error during logout
  }
  return res.json({ success: true });
});

function buildStudentDeviceMonitorSnapshot(authContext?: UnifiedAuthContext): {
  records: ServerStudentDeviceLoginRecord[];
  summary: {
    totalRecords: number;
    onlineCount: number;
    desktopCount: number;
    mobileCount: number;
    uniqueDevicesCount: number;
    lockedCount: number;
    blockedCount: number;
    sharedDevices: Array<{
      deviceId: string;
      deviceCode: string;
      deviceType: string;
      students: Array<{ nisn: string; studentName: string; kelas: string; token: string }>;
    }>;
    multiDeviceStudents: Array<{
      nisn: string;
      studentName: string;
      kelas: string;
      devices: Array<{ deviceId: string; deviceCode: string; deviceType: string; token: string }>;
    }>;
    tokens: string[];
    classes: string[];
  };
} {
  // Merge persisted login records + any active room participants/locks that have deviceId
  const byCompositeKey = new Map<string, ServerStudentDeviceLoginRecord>();
  const makeKey = (deviceId: string, token: string, nisn: string, name: string) =>
    `${deviceId.toLowerCase()}::${token.toUpperCase()}::${
      nisn !== '-' ? nisn.toLowerCase() : name.toLowerCase()
    }`;

  const isTokenAccessible = (rawTok: string): boolean => {
    if (!authContext) return true;
    if (authContext.isPrimaryAdmin || authContext.canonicalRole === 'Admin Sekolah') return true;
    const tok = String(rawTok || '').trim().toUpperCase();
    const matchedRoom = tok ? rooms[tok] : undefined;
    if (!matchedRoom) return true;
    return canAccessRoom(authContext, matchedRoom);
  };

  for (const rec of studentDeviceLogins) {
    if (!isTokenAccessible(rec.token)) continue;
    const k = makeKey(rec.deviceId, rec.token, rec.nisn, rec.studentName);
    byCompositeKey.set(k, { ...rec });
  }

  for (const room of Object.values(rooms)) {
    if (authContext && !canAccessRoom(authContext, room)) continue;
    const cleanToken = String(room.token || '').toUpperCase();
    for (const p of Object.values(room.participants || {})) {
      if (!p.deviceId) continue;
      const cleanDev = String(p.deviceId).trim().toLowerCase();
      const k = makeKey(cleanDev, cleanToken, p.nisn || '-', p.name || 'Siswa CBT');
      const locked = Boolean(findMatchingDeviceLock(cleanToken, room, cleanDev, p.nisn, room.googleFormUrl));
      const matchedEp = findParticipantByIdentity(p.nisn, p.name);
      const existing = byCompositeKey.get(k);
      if (existing) {
        existing.studentId = p.id;
        existing.status = p.status;
        existing.violationsCount = Math.max(existing.violationsCount || 0, p.violationsCount || 0);
        existing.lastActivityAt = Math.max(existing.lastActivityAt || 0, p.lastPing || 0);
        existing.isDeviceLocked = locked;
        if (room.title) existing.roomTitle = room.title;
        if (matchedEp) {
          existing.ruang = matchedEp.roomNumber || matchedEp.ruang || existing.ruang;
          existing.sesi = matchedEp.sesi || existing.sesi;
        }
      } else {
        const devType = p.deviceType || 'Komputer / Laptop';
        byCompositeKey.set(k, {
          id: `room-${cleanToken}-${p.id}`,
          studentId: p.id,
          studentName: p.name || 'Siswa CBT',
          nisn: p.nisn || '-',
          kelas: p.kelas || '-',
          ruang: matchedEp?.roomNumber || matchedEp?.ruang || '',
          sesi: matchedEp?.sesi || '',
          token: cleanToken,
          roomTitle: room.title || '',
          deviceId: cleanDev,
          deviceCode: p.deviceCode || formatServerDeviceCode(cleanDev, devType),
          deviceType: devType,
          osName: p.osName || 'Tidak Diketahui',
          browserName: p.browserName || 'Browser',
          screenResolution: p.screenResolution || '',
          ipAddress: p.ipAddress || '-',
          status: p.status,
          loginAt: p.startedAt || Date.now(),
          lastActivityAt: p.lastPing || p.startedAt || Date.now(),
          loginCount: 1,
          violationsCount: p.violationsCount || 0,
          isDeviceLocked: locked,
        });
      }
    }
  }

  // Refresh dynamic lock status against current completedLocks / completedFormLocks
  const records = Array.from(byCompositeKey.values())
    .map((rec) => {
      const room = rooms[rec.token.toUpperCase()];
      const isLocked = Boolean(
        findMatchingDeviceLock(rec.token, room, rec.deviceId, rec.nisn, room?.googleFormUrl)
      );
      return {
        ...rec,
        isDeviceLocked: isLocked,
        lockedAt: isLocked ? rec.lockedAt || rec.lastActivityAt : undefined,
      };
    })
    .sort((a, b) => (b.lastActivityAt || b.loginAt) - (a.lastActivityAt || a.loginAt));

  // Analytics: shared devices (1 deviceId used by >1 student) & multi-device students (1 NISN using >1 deviceId)
  const byDeviceMap = new Map<
    string,
    {
      deviceId: string;
      deviceCode: string;
      deviceType: string;
      studentsMap: Map<string, { nisn: string; studentName: string; kelas: string; token: string }>;
    }
  >();

  const byStudentMap = new Map<
    string,
    {
      nisn: string;
      studentName: string;
      kelas: string;
      devicesMap: Map<string, { deviceId: string; deviceCode: string; deviceType: string; token: string }>;
    }
  >();

  const uniqueDevices = new Set<string>();
  const tokenSet = new Set<string>();
  const classSet = new Set<string>();

  let onlineCount = 0;
  let desktopCount = 0;
  let mobileCount = 0;
  let lockedCount = 0;
  let blockedCount = 0;

  for (const r of records) {
    uniqueDevices.add(r.deviceId);
    if (r.token && r.token !== '-') tokenSet.add(r.token);
    if (r.kelas && r.kelas !== '-') classSet.add(r.kelas);

    if (r.status === 'login' || r.status === 'ruang_tunggu' || r.status === 'mengerjakan') {
      onlineCount += 1;
    }
    if (String(r.deviceType).toLowerCase().includes('hp')) {
      mobileCount += 1;
    } else {
      desktopCount += 1;
    }
    if (r.isDeviceLocked) lockedCount += 1;
    if (r.status === 'diblokir') blockedCount += 1;

    const studentIdentityKey =
      r.nisn && r.nisn !== '-'
        ? `nisn:${r.nisn.trim().toLowerCase()}`
        : `name:${r.studentName.trim().toLowerCase()}`;

    if (!byDeviceMap.has(r.deviceId)) {
      byDeviceMap.set(r.deviceId, {
        deviceId: r.deviceId,
        deviceCode: r.deviceCode,
        deviceType: r.deviceType,
        studentsMap: new Map(),
      });
    }
    byDeviceMap.get(r.deviceId)!.studentsMap.set(studentIdentityKey, {
      nisn: r.nisn,
      studentName: r.studentName,
      kelas: r.kelas,
      token: r.token,
    });

    if (r.nisn && r.nisn !== '-') {
      if (!byStudentMap.has(studentIdentityKey)) {
        byStudentMap.set(studentIdentityKey, {
          nisn: r.nisn,
          studentName: r.studentName,
          kelas: r.kelas,
          devicesMap: new Map(),
        });
      }
      byStudentMap.get(studentIdentityKey)!.devicesMap.set(r.deviceId, {
        deviceId: r.deviceId,
        deviceCode: r.deviceCode,
        deviceType: r.deviceType,
        token: r.token,
      });
    }
  }

  const sharedDevices = Array.from(byDeviceMap.values())
    .filter((d) => d.studentsMap.size > 1)
    .map((d) => ({
      deviceId: d.deviceId,
      deviceCode: d.deviceCode,
      deviceType: d.deviceType,
      students: Array.from(d.studentsMap.values()),
    }));

  const multiDeviceStudents = Array.from(byStudentMap.values())
    .filter((s) => s.devicesMap.size > 1)
    .map((s) => ({
      nisn: s.nisn,
      studentName: s.studentName,
      kelas: s.kelas,
      devices: Array.from(s.devicesMap.values()),
    }));

  return {
    records,
    summary: {
      totalRecords: records.length,
      onlineCount,
      desktopCount,
      mobileCount,
      uniqueDevicesCount: uniqueDevices.size,
      lockedCount,
      blockedCount,
      sharedDevices,
      multiDeviceStudents,
      tokens: Array.from(tokenSet).sort(),
      classes: Array.from(classSet).sort((a, b) => a.localeCompare(b, 'id')),
    },
  };
}

app.get(
  '/api/monitor/student-logins',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const snapshot = buildStudentDeviceMonitorSnapshot(req.authContext);
    return res.json({
      success: true,
      ...snapshot,
    });
  }
);

app.post(
  '/api/monitor/student-logins/unlock',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const cleanToken = String(req.body?.token || '').trim().toUpperCase();
    const targetDeviceId = String(req.body?.deviceId || '').trim().toLowerCase();
    const targetNisn = String(req.body?.nisn || '').trim().toLowerCase();

    if (!targetDeviceId && (!targetNisn || targetNisn === '-')) {
      return res.status(400).json({
        success: false,
        message: 'Device ID atau NISN siswa wajib disertakan untuk membuka kunci perangkat.',
      });
    }

    const room = cleanToken ? rooms[cleanToken] : undefined;
    if (room) {
      if (!canAccessRoom(req.authContext, room)) {
        return res.status(403).json({
          success: false,
          message: 'Anda tidak memiliki hak akses untuk membuka kunci perangkat pada ruang ujian ini.',
        });
      }
      if (room.completedLocks) {
        room.completedLocks = room.completedLocks.filter(
          (l) =>
            !(
              (targetDeviceId && l.deviceId.toLowerCase() === targetDeviceId) ||
              (targetNisn && targetNisn !== '-' && l.nisn.trim().toLowerCase() === targetNisn)
            )
        );
      }
      for (const p of Object.values(room.participants || {})) {
        const matchDev = Boolean(targetDeviceId && p.deviceId?.toLowerCase() === targetDeviceId);
        const matchNisn = Boolean(targetNisn && targetNisn !== '-' && p.nisn.trim().toLowerCase() === targetNisn);
        if (matchDev || matchNisn) {
          if (p.status === 'diblokir' || p.status === 'selesai') {
            p.status = 'mengerjakan';
          }
          p.violationsCount = 0;
          p.lastPing = Date.now();
        }
      }
      if (!room.unlockedLocks) room.unlockedLocks = [];
      room.unlockedLocks.push({
        deviceId: targetDeviceId,
        nisn: targetNisn,
        unlockedAt: Date.now(),
      });
    }

    for (let i = completedFormLocks.length - 1; i >= 0; i--) {
      const l = completedFormLocks[i];
      if (
        (targetDeviceId && l.deviceId.toLowerCase() === targetDeviceId) ||
        (targetNisn && targetNisn !== '-' && l.nisn.trim().toLowerCase() === targetNisn)
      ) {
        completedFormLocks.splice(i, 1);
      }
    }

    for (const rec of studentDeviceLogins) {
      const sameToken = !cleanToken || rec.token.toUpperCase() === cleanToken;
      const sameDev = Boolean(targetDeviceId && rec.deviceId.toLowerCase() === targetDeviceId);
      const sameNisn = Boolean(targetNisn && targetNisn !== '-' && rec.nisn.trim().toLowerCase() === targetNisn);
      if (sameToken && (sameDev || sameNisn)) {
        rec.isDeviceLocked = false;
        rec.lockedAt = undefined;
        rec.violationsCount = 0;
        if (rec.status === 'diblokir' || rec.status === 'selesai') {
          rec.status = 'login';
        }
      }
    }

    if (cleanToken) {
      clearSubmittedResultKey(cleanToken, targetNisn);
    }
    persistRoomsNow();
    persistDeviceLoginsNow();
    return res.json({
      success: true,
      message: 'Kunci ID perangkat & status blokir peserta berhasil dibuka.',
      ...buildStudentDeviceMonitorSnapshot(req.authContext),
    });
  }
);

app.delete(
  '/api/monitor/student-logins/:id',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id || '').trim();
    const targetRec = studentDeviceLogins.find((rec) => rec.id === id);
    if (targetRec) {
      const targetRoom = rooms[targetRec.token.toUpperCase()];
      if (targetRoom && !canAccessRoom(req.authContext, targetRoom)) {
        return res.status(403).json({
          success: false,
          message: 'Anda tidak memiliki hak akses untuk menghapus catatan perangkat pada ruang ujian ini.',
        });
      }
    }
    const before = studentDeviceLogins.length;
    studentDeviceLogins = studentDeviceLogins.filter((rec) => rec.id !== id);
    if (studentDeviceLogins.length !== before) {
      rebuildDeviceLoginsIndex();
      persistDeviceLoginsNow();
    }
    return res.json({
      success: true,
      ...buildStudentDeviceMonitorSnapshot(req.authContext),
    });
  }
);

app.delete(
  '/api/monitor/student-logins',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  (req: AuthenticatedRequest, res: Response) => {
    studentDeviceLogins = [];
    rebuildDeviceLoginsIndex();
    persistDeviceLoginsNow();
    return res.json({
      success: true,
      ...buildStudentDeviceMonitorSnapshot(req.authContext),
    });
  }
);

function buildAggregatedViolationsList(authContext?: UnifiedAuthContext) {
  const collected: Array<{
    id: string;
    studentId: string;
    studentName: string;
    nisn: string;
    kelas: string;
    token: string;
    roomTitle: string;
    isBlocked: boolean;
    timestamp: number;
    type: string;
    penaltySeconds: number;
  }> = [];

  for (const room of Object.values(rooms)) {
    if (authContext && !canAccessRoom(authContext, room)) continue;
    const roomToken = String(room.token || '').trim().toUpperCase();
    const roomTitle = String(room.title || 'Ujian CBT');
    for (const p of Object.values(room.participants || {})) {
      const logs = Array.isArray(p.violationsLog) ? p.violationsLog : [];
      for (const v of logs) {
        collected.push({
          id: String(v.id || `v-${p.id}-${v.timestamp}`),
          studentId: p.id,
          studentName: p.name || 'Siswa CBT',
          nisn: p.nisn || '-',
          kelas: p.kelas || '-',
          token: roomToken || '-',
          roomTitle,
          isBlocked: p.status === 'diblokir',
          timestamp: Number(v.timestamp) || Date.now(),
          type: String(v.type || 'Pindah Tab'),
          penaltySeconds: Number(v.penaltySeconds) || 10,
        });
      }
    }
  }

  collected.sort((a, b) => b.timestamp - a.timestamp);
  return collected;
}

app.get(
  '/api/violations',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Pengawas', 'Guru Mapel'),
  (req: AuthenticatedRequest, res: Response) => {
    const violationsList = buildAggregatedViolationsList(req.authContext);
    return res.json({
      success: true,
      violations: violationsList,
    });
  }
);

app.delete(
  '/api/violations/:id',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const targetId = String(req.params.id || '').trim();
    let changed = false;

    for (const room of Object.values(rooms)) {
      if (!canAccessRoom(req.authContext, room)) continue;
      for (const p of Object.values(room.participants || {})) {
        if (!Array.isArray(p.violationsLog) || p.violationsLog.length === 0) continue;
        const before = p.violationsLog.length;
        p.violationsLog = p.violationsLog.filter((v) => String(v.id) !== targetId);
        if (p.violationsLog.length !== before) {
          p.violationsCount = Math.max(0, p.violationsLog.length);
          if (p.status === 'diblokir' && p.violationsCount < (room.maxViolations || 3)) {
            p.status = 'mengerjakan';
          }
          changed = true;
        }
      }
    }

    if (changed) {
      persistRoomsNow();
    }
    return res.json({
      success: true,
      violations: buildAggregatedViolationsList(req.authContext),
    });
  }
);

app.post(
  '/api/violations/clear',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Pengawas'),
  (req: AuthenticatedRequest, res: Response) => {
    const allowedTokens = new Set<string>();
    for (const room of Object.values(rooms)) {
      if (!canAccessRoom(req.authContext, room)) continue;
      allowedTokens.add(String(room.token || '').toUpperCase());
      for (const p of Object.values(room.participants || {})) {
        p.violationsCount = 0;
        p.violationsLog = [];
        if (p.status === 'diblokir') {
          p.status = 'mengerjakan';
        }
      }
    }
    for (const rec of studentDeviceLogins) {
      if (
        !req.authContext?.isPrimaryAdmin &&
        req.authContext?.canonicalRole !== 'Admin Sekolah' &&
        !allowedTokens.has(rec.token.toUpperCase())
      ) {
        continue;
      }
      rec.violationsCount = 0;
      if (rec.status === 'diblokir') {
        rec.status = 'mengerjakan';
      }
    }
    persistRoomsNow();
    persistDeviceLoginsNow();
    return res.json({
      success: true,
      violations: buildAggregatedViolationsList(req.authContext),
    });
  }
);

// ==========================================================
// Teacher Accounts Store & API (/api/teachers)
// ==========================================================
export interface TeacherAccountRecord {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  password?: string;
  subject?: string;
  school?: string;
  role: 'Guru Mapel' | 'Admin Sekolah' | 'Pengawas';
  status: 'Aktif' | 'Nonaktif';
  isActive: boolean;
  tokenVersion?: number;
  disabledAt?: string;
  lastPasswordChangedAt?: string;
  createdAt: string;
  source?: 'portal_daftar' | 'pengaturan';
}

const ALLOWED_TEACHER_ROLES: readonly TeacherRole[] = [
  'Admin Sekolah',
  'Guru Mapel',
  'Pengawas',
];

function isValidTeacherRole(role: unknown): role is TeacherRole {
  return (
    typeof role === 'string' &&
    (ALLOWED_TEACHER_ROLES as readonly string[]).includes(role)
  );
}

const TEACHERS_STATE_FILE = path.resolve(process.cwd(), '.soalpintar-teachers.json');

function loadPersistedTeachers(): TeacherAccountRecord[] {
  try {
    if (fs.existsSync(TEACHERS_STATE_FILE)) {
      const raw = fs.readFileSync(TEACHERS_STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.teachers)) {
        return parsed.teachers
          .filter(
            (t: any) =>
              t &&
              typeof t === 'object' &&
              t.name &&
              t.email &&
              typeof t.passwordHash === 'string'
          )
          .map((t: any, idx: number): TeacherAccountRecord => {
            const cleanEmail = String(t.email).trim().toLowerCase();
            const resolvedRole: TeacherRole = normalizeLegacyOrValidRole(t.role, cleanEmail);
            const resolvedIsActive =
              t.status === 'Nonaktif' || t.isActive === false ? false : true;
            const resolvedStatus: 'Aktif' | 'Nonaktif' = resolvedIsActive
              ? 'Aktif'
              : 'Nonaktif';
            return {
              id: String(t.id || `teacher-${idx}-${Date.now()}`),
              name: String(t.name).trim(),
              email: cleanEmail,
              passwordHash: String(t.passwordHash),
              subject: t.subject ? String(t.subject).trim() : '',
              school: t.school ? String(t.school).trim() : '',
              role: resolvedRole,
              status: resolvedStatus,
              isActive: resolvedIsActive,
              tokenVersion:
                typeof t.tokenVersion === 'number' && t.tokenVersion >= 1
                  ? Math.floor(t.tokenVersion)
                  : 1,
              ...(typeof t.disabledAt === 'string' && t.disabledAt ? { disabledAt: t.disabledAt } : {}),
              ...(typeof t.lastPasswordChangedAt === 'string' && t.lastPasswordChangedAt
                ? { lastPasswordChangedAt: t.lastPasswordChangedAt }
                : {}),
              createdAt: String(t.createdAt || new Date().toISOString()),
              source: t.source === 'portal_daftar' ? 'portal_daftar' : 'pengaturan',
            };
          });
      }
    }
  } catch (err) {
    console.warn('Could not read persisted teachers state:', err);
  }
  return [];
}

const registeredTeachers: TeacherAccountRecord[] = loadPersistedTeachers();
const DUMMY_LOGIN_PASSWORD_HASH = hashPassword('soalpintar-timing-equalization-placeholder', MIN_TEACHER_PASSWORD_LENGTH);

function persistTeachersNow() {
  try {
    const safeToPersist = registeredTeachers.map(({ password: _pwd, ...rest }) => rest);
    writeFileAtomically(
      TEACHERS_STATE_FILE,
      JSON.stringify({ teachers: safeToPersist, updatedAt: new Date().toISOString() }, null, 2)
    );
  } catch (err) {
    console.warn('Could not write persisted teachers state:', err);
  }
}

function seedTeachersFromAllowlist(): boolean {
  let changed = false;
  for (const allowEntry of persistedAllowlistState.accounts) {
    const emailLower = String(allowEntry.email || '').trim().toLowerCase();
    if (!emailLower || !emailLower.includes('@')) continue;
    const existing = registeredTeachers.find((t) => t.email.toLowerCase() === emailLower);
    if (!existing) {
      registeredTeachers.push({
        id: 'teacher-' + (allowEntry.id || emailLower.replace(/[^a-z0-9_-]/g, '_')),
        name: allowEntry.displayName || emailLower.split('@')[0] || 'Guru',
        email: emailLower,
        passwordHash: '',
        subject: '',
        school: '',
        role: normalizeLegacyOrValidRole(allowEntry.role, emailLower),
        status: allowEntry.isActive ? 'Aktif' : 'Nonaktif',
        isActive: allowEntry.isActive,
        tokenVersion: allowEntry.tokenVersion ?? 1,
        createdAt: allowEntry.updatedAt || new Date().toISOString(),
        source: 'pengaturan',
      });
      changed = true;
    }
  }
  return changed;
}

if (seedTeachersFromAllowlist()) {
  persistTeachersNow();
}

function syncTeacherToServerAllowlist(teacher: TeacherAccountRecord): boolean {
  const emailLower = String(teacher.email || '').trim().toLowerCase();
  if (!emailLower || !emailLower.includes('@') || isPrimaryAdminEmail(emailLower)) {
    return false;
  }
  const existing = persistedAllowlistState.accounts.find(
    (a) => a.email.toLowerCase() === emailLower
  );
  const nextActive = teacher.status !== 'Nonaktif' && teacher.isActive !== false;
  if (existing) {
    if (
      existing.isActive === nextActive &&
      existing.role === teacher.role &&
      existing.displayName === teacher.name
    ) {
      return false;
    }
    existing.displayName = teacher.name;
    existing.role = teacher.role;
    existing.isActive = nextActive;
    existing.tokenVersion = (existing.tokenVersion ?? 1) + 1;
    existing.updatedAt = new Date().toISOString();
    persistAllowlistNow();
    return true;
  }
  if (!nextActive) {
    return false;
  }
  persistedAllowlistState.accounts.push({
    id: emailLower.replace(/[^a-z0-9_-]/g, '_'),
    email: emailLower,
    displayName: teacher.name,
    role: teacher.role,
    isActive: true,
    tokenVersion: 1,
    updatedAt: new Date().toISOString(),
  });
  persistAllowlistNow();
  return true;
}

export function sanitizeTeacher<T extends Record<string, any>>(
  teacher: T
): Omit<T, 'password' | 'passwordHash'> & { isActive: boolean; hasPassword: boolean } {
  const { password: _password, passwordHash, ...safeTeacher } = teacher;
  const isActive = safeTeacher.status !== 'Nonaktif' && safeTeacher.isActive !== false;
  const hasPassword = Boolean(typeof passwordHash === 'string' && passwordHash.includes(':'));
  return {
    ...safeTeacher,
    isActive,
    hasPassword,
  };
}

export async function seedInitialAdmin(): Promise<boolean> {
  if (seedTeachersFromAllowlist()) {
    persistTeachersNow();
  }

  const adminName = String(process.env.INITIAL_ADMIN_NAME || '').trim();
  const adminEmail = String(process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase();
  const adminPassword = String(process.env.INITIAL_ADMIN_PASSWORD || '');

  // Normalize any existing accounts with legacy roles or INITIAL_ADMIN_EMAIL
  let normalizedExisting = false;
  for (const teacher of registeredTeachers) {
    const expectedRole = normalizeLegacyOrValidRole(teacher.role, teacher.email);
    if (teacher.role !== expectedRole) {
      teacher.role = expectedRole;
      normalizedExisting = true;
    }
    if (adminEmail && teacher.email.toLowerCase() === adminEmail && teacher.role !== 'Admin Sekolah') {
      teacher.role = 'Admin Sekolah';
      normalizedExisting = true;
    }
  }
  if (normalizedExisting) {
    persistTeachersNow();
  }

  if (!adminName || !adminEmail || !adminEmail.includes('@') || !adminPassword.trim()) {
    return false;
  }

  if (registeredTeachers.some((t) => t.email.toLowerCase() === adminEmail)) {
    return false;
  }

  if (adminPassword.length < MIN_TEACHER_PASSWORD_LENGTH) {
    console.warn(
      `[Startup Security] Peringatan: INITIAL_ADMIN_PASSWORD kurang dari ${MIN_TEACHER_PASSWORD_LENGTH} karakter. Segera perbarui setelah login.`
    );
  }

  const passwordHash = hashPassword(
    adminPassword,
    Math.min(MIN_TEACHER_PASSWORD_LENGTH, Math.max(1, adminPassword.trim().length))
  );
  registeredTeachers.push({
    id: 'teacher-' + crypto.randomUUID(),
    name: adminName,
    email: adminEmail,
    passwordHash,
    subject: '',
    school: '',
    role: 'Admin Sekolah',
    status: 'Aktif',
    isActive: true,
    tokenVersion: 1,
    lastPasswordChangedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    source: 'pengaturan',
  });
  persistTeachersNow();
  return true;
}

app.get('/api/portal/teachers', (_req: Request, res: Response) => {
  if (seedTeachersFromAllowlist()) {
    persistTeachersNow();
  }
  const publicTeachers = registeredTeachers
    .filter(
      (t) =>
        t.isActive &&
        t.status !== 'Nonaktif' &&
        (t.role === 'Guru Mapel' || t.role === 'Pengawas')
    )
    .map((t) => sanitizeTeacher(t));
  return res.json({ success: true, teachers: publicTeachers });
});

app.get('/api/teachers/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const ctx = req.authContext!;
  const found = registeredTeachers.find(
    (t) => t.id === ctx.subjectId || t.email.toLowerCase() === ctx.email.toLowerCase()
  );
  if (!found) {
    if (ctx.authMethod === 'firebase_bearer') {
      return res.json({
        success: true,
        teacher: {
          id: ctx.subjectId,
          name: ctx.displayName,
          email: ctx.email,
          role: ctx.canonicalRole === 'Primary Admin' ? 'Admin Sekolah' : ctx.canonicalRole,
          status: 'Aktif',
          isActive: true,
          isPrimaryAdmin: ctx.isPrimaryAdmin,
          createdAt: new Date().toISOString(),
        },
      });
    }
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (found.status === 'Nonaktif' || !found.isActive) {
    return res.status(403).json({ error: 'Forbidden', message: 'Akun dinonaktifkan.' });
  }
  if (!ctx.isPrimaryAdmin && !hasExplicitValidRole(found.role)) {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Akun tidak memiliki peran yang valid.',
    });
  }
  const normalizedRole = normalizeLegacyOrValidRole(found.role, found.email);
  if (found.role !== normalizedRole) {
    found.role = normalizedRole;
    persistTeachersNow();
  }
  return res.json({
    success: true,
    teacher: {
      ...sanitizeTeacher(found),
      isPrimaryAdmin: ctx.isPrimaryAdmin,
    },
  });
});

app.get(
  '/api/teachers',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  (_req: Request, res: Response) => {
    return res.json({ success: true, teachers: registeredTeachers.map(sanitizeTeacher) });
  }
);

app.post(
  '/api/teachers',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  (req: AuthenticatedRequest, res: Response) => {
    const { name, email, password, subject, school, role, status, isActive, source } = req.body || {};
    const cleanName = String(name || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();

    if (!cleanName || !cleanEmail || !cleanEmail.includes('@')) {
      return res.status(400).json({ success: false, message: 'Nama dan email guru yang valid wajib diisi.' });
    }
    if (typeof password !== 'string' || !password.trim()) {
      return res.status(400).json({ success: false, message: 'Kata sandi wajib diisi dan tidak boleh kosong.' });
    }
    if (password.length < MIN_TEACHER_PASSWORD_LENGTH) {
      return res.status(400).json({
        success: false,
        message: `Kata sandi minimal ${MIN_TEACHER_PASSWORD_LENGTH} karakter.`,
      });
    }

    let resolvedRole: TeacherRole = 'Guru Mapel';
    if (role !== undefined && role !== null && String(role).trim() !== '') {
      if (!isValidTeacherRole(role)) {
        return res.status(400).json({
          success: false,
          message: "Role tidak valid. Pilih 'Admin Sekolah', 'Guru Mapel', atau 'Pengawas'.",
        });
      }
      resolvedRole = role;
    }

    if (resolvedRole === 'Admin Sekolah' && !req.authContext?.isPrimaryAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Hanya Administrator Utama yang dapat membuat akun dengan peran Admin Sekolah.',
      });
    }

    const duplicate = registeredTeachers.find((t) => t.email.toLowerCase() === cleanEmail);
    if (duplicate) {
      return res.status(409).json({
        success: false,
        message: `Email "${cleanEmail}" sudah terdaftar di sistem.`,
      });
    }

    let passwordHash: string;
    try {
      passwordHash = hashPassword(password, MIN_TEACHER_PASSWORD_LENGTH);
    } catch (err: any) {
      const statusCode = err instanceof PasswordValidationError || err?.status === 400 ? 400 : 500;
      return res.status(statusCode).json({
        success: false,
        message: err?.message || 'Kata sandi tidak valid.',
      });
    }

    const resolvedIsActive =
      status === 'Nonaktif' || isActive === false ? false : true;
    const resolvedStatus: 'Aktif' | 'Nonaktif' = resolvedIsActive ? 'Aktif' : 'Nonaktif';

    const newTeacher: TeacherAccountRecord = {
      id: 'teacher-' + crypto.randomUUID(),
      name: cleanName,
      email: cleanEmail,
      passwordHash,
      subject: String(subject || '').trim(),
      school: String(school || '').trim(),
      role: resolvedRole,
      status: resolvedStatus,
      isActive: resolvedIsActive,
      tokenVersion: 1,
      lastPasswordChangedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      source: source === 'portal_daftar' ? 'portal_daftar' : 'pengaturan',
    };

    registeredTeachers.unshift(newTeacher);
    persistTeachersNow();
    syncTeacherToServerAllowlist(newTeacher);
    return res.status(201).json({
      success: true,
      teacher: sanitizeTeacher(newTeacher),
      teachers: registeredTeachers.map(sanitizeTeacher),
    });
  }
);

app.post('/api/teachers/register', async (req: Request, res: Response) => {
  const rateKey = `teacher-register:${extractClientIp(req)}`;
  const rate = checkAndConsumeRateLimit(rateKey, 10, 15 * 60 * 1000);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({
      success: false,
      message: `Terlalu banyak percobaan pendaftaran. Silakan coba lagi dalam ${rate.retryAfterSec} detik.`,
    });
  }

  const { name, email, password, subject, school, role } = req.body || {};
  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();

  if (!cleanName || !cleanEmail || !cleanEmail.includes('@')) {
    return res.status(400).json({
      success: false,
      message: 'Nama lengkap dan alamat email yang valid wajib diisi.',
    });
  }
  if (typeof password !== 'string' || !password.trim() || password.length < MIN_TEACHER_PASSWORD_LENGTH) {
    return res.status(400).json({
      success: false,
      message: `Kata sandi minimal ${MIN_TEACHER_PASSWORD_LENGTH} karakter.`,
    });
  }
  if (isPrimaryAdminEmail(cleanEmail)) {
    return res.status(403).json({
      success: false,
      message: 'Email Administrator Utama sudah terdaftar. Silakan masuk melalui tab Admin dengan Google.',
    });
  }

  // Public registration cannot grant privileged roles from client-supplied input.
  // Pengawas access is granted only when an administrator has explicitly added
  // the email to the allowlist with the Pengawas role.
  const duplicate = registeredTeachers.find((t) => t.email.toLowerCase() === cleanEmail);
  if (duplicate) {
    return res.status(409).json({
      success: false,
      message: `Email "${cleanEmail}" sudah terdaftar. Silakan masuk atau atur ulang kata sandi via Google.`,
    });
  }

  let passwordHash: string;
  try {
    passwordHash = hashPassword(password, MIN_TEACHER_PASSWORD_LENGTH);
  } catch (err: any) {
    const statusCode = err instanceof PasswordValidationError || err?.status === 400 ? 400 : 500;
    return res.status(statusCode).json({
      success: false,
      message: err?.message || 'Kata sandi tidak valid.',
    });
  }

  const allowEntry = findAllowlistEntryByEmail(cleanEmail);
  const canActivateImmediately =
    !persistedAllowlistState.allowlistEnabled ||
    Boolean(allowEntry && allowEntry.isActive);
  const resolvedRole: TeacherRole =
    allowEntry && (allowEntry.role === 'Guru Mapel' || allowEntry.role === 'Pengawas')
      ? allowEntry.role
      : 'Guru Mapel';

  const newTeacher: TeacherAccountRecord = {
    id: 'teacher-' + crypto.randomUUID(),
    name: cleanName,
    email: cleanEmail,
    passwordHash,
    subject: String(subject || '').trim(),
    school: String(school || '').trim(),
    role: resolvedRole,
    status: canActivateImmediately ? 'Aktif' : 'Nonaktif',
    isActive: canActivateImmediately,
    tokenVersion: 1,
    lastPasswordChangedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    source: 'portal_daftar',
  };

  registeredTeachers.unshift(newTeacher);
  persistTeachersNow();

  if (!canActivateImmediately) {
    return res.status(201).json({
      success: true,
      activated: false,
      message:
        'Pendaftaran berhasil dikirim! Akun menunggu aktivasi oleh Admin Sekolah pada menu Pengguna Guru & Pengawas.',
      teacher: sanitizeTeacher(newTeacher),
    });
  }

  try {
    const cookieOptions = getTeacherCookieOptions(req);
    const token = await new SignJWT({
      sub: newTeacher.id,
      email: newTeacher.email,
      name: newTeacher.name,
      role: newTeacher.role,
      tokenVersion: 1,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setJti(crypto.randomUUID())
      .setIssuedAt()
      .setExpirationTime('8h')
      .sign(getTeacherJwtSecret());
    res.cookie(TEACHER_SESSION_COOKIE_NAME, token, cookieOptions);
  } catch {
    // Tetap berhasil mendaftar meski cookie tidak dapat diterbitkan
  }

  return res.status(201).json({
    success: true,
    activated: true,
    teacher: sanitizeTeacher(newTeacher),
  });
});

app.post(
  '/api/teachers/activate-all',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  (req: AuthenticatedRequest, res: Response) => {
    const isPrimary = Boolean(req.authContext?.isPrimaryAdmin);
    let teachersChanged = seedTeachersFromAllowlist();
    let activatedCount = 0;
    for (const teacher of registeredTeachers) {
      if (!isPrimary && (teacher.role === 'Admin Sekolah' || isPrimaryAdminEmail(teacher.email))) {
        continue;
      }
      if (teacher.status === 'Nonaktif' || !teacher.isActive) {
        teacher.status = 'Aktif';
        teacher.isActive = true;
        teacher.disabledAt = undefined;
        teacher.tokenVersion = (teacher.tokenVersion ?? 1) + 1;
        activatedCount++;
        teachersChanged = true;
      }
      syncTeacherToServerAllowlist(teacher);
    }
    if (teachersChanged) {
      persistTeachersNow();
    }
    return res.json({
      success: true,
      activatedCount,
      teachers: registeredTeachers.map(sanitizeTeacher),
    });
  }
);

app.post('/api/teachers/login', async (req: Request, res: Response) => {
  const { email, password } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPassword = String(password || '');

  const rateKey = `teacher-login:${extractClientIp(req)}:${cleanEmail || 'unknown'}`;
  const rate = checkAndConsumeRateLimit(rateKey, 8, 15 * 60 * 1000);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({
      success: false,
      message: `Terlalu banyak percobaan login. Silakan coba lagi dalam ${rate.retryAfterSec} detik.`,
    });
  }

  seedTeachersFromAllowlist();
  const found = registeredTeachers.find((t) => t.email.toLowerCase() === cleanEmail);
  const allowEntryPre = findAllowlistEntryByEmail(cleanEmail);
  const hasPasswordHash = Boolean(found && found.passwordHash && found.passwordHash.includes(':'));
  // Anti-enumerasi email: verifikasi hash selalu dijalankan dan respons gagal login selalu seragam
  const passwordOk = verifyPassword(
    cleanPassword,
    hasPasswordHash ? found!.passwordHash : DUMMY_LOGIN_PASSWORD_HASH
  );

  if (!hasPasswordHash && ((found && found.isActive && found.status !== 'Nonaktif') || (allowEntryPre && allowEntryPre.isActive))) {
    return res.status(401).json({
      success: false,
      needsPasswordSetup: true,
      message:
        'Akun ini terdaftar melalui Google/Daftar Izin dan belum memiliki kata sandi lokal. Silakan klik "Masuk dengan Google (Firebase)", atau klik "Lupa kata sandi? Atur ulang via Google" untuk membuat kata sandi.',
    });
  }

  if (!found || !hasPasswordHash || !passwordOk) {
    return res.status(401).json({
      success: false,
      message: 'Email atau kata sandi tidak sesuai.',
    });
  }

  if (found.status === 'Nonaktif' || !found.isActive) {
    return res.status(403).json({
      success: false,
      message: 'Akun guru ini sedang dinonaktifkan oleh Administrator.',
    });
  }

  const primaryAdmin = isPrimaryAdminEmail(found.email);
  const allowEntry = findAllowlistEntryByEmail(found.email);
  if (!primaryAdmin) {
    if (allowEntry && !allowEntry.isActive) {
      return res.status(403).json({
        success: false,
        message: 'Akses akun dinonaktifkan pada daftar izin (allowlist).',
      });
    }
    if (persistedAllowlistState.allowlistEnabled && !allowEntry) {
      return res.status(403).json({
        success: false,
        message: 'Email Anda belum terdaftar pada daftar izin aktif (allowlist) Administrator Utama.',
      });
    }
  }

  const rawLoginRole = allowEntry?.role ?? found.role;
  if (!primaryAdmin && !hasExplicitValidRole(rawLoginRole)) {
    return res.status(403).json({
      success: false,
      message: 'Akun belum memiliki peran aktif (Admin, Pengawas, atau Guru). Hubungi Administrator Utama.',
    });
  }

  try {
    const normalizedRole = normalizeLegacyOrValidRole(rawLoginRole, found.email);
    if (found.role !== normalizedRole) {
      found.role = normalizedRole;
      persistTeachersNow();
    }

    const cookieOptions = getTeacherCookieOptions(req);
    const jti = crypto.randomUUID();
    const tokenVersion = found.tokenVersion ?? 1;

    const token = await new SignJWT({
      sub: found.id,
      email: found.email,
      name: found.name,
      role: found.role,
      tokenVersion,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setJti(jti)
      .setIssuedAt()
      .setExpirationTime('8h')
      .sign(getTeacherJwtSecret());

    clearRateLimit(rateKey);
    res.cookie(TEACHER_SESSION_COOKIE_NAME, token, cookieOptions);

    return res.json({
      success: true,
      teacher: {
        ...sanitizeTeacher(found),
        isPrimaryAdmin: primaryAdmin,
      },
    });
  } catch (err: any) {
    if (err instanceof InsecureCookieTransportError) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
      });
    }
    console.error('Failed to sign teacher session JWT:', err);
    return res.status(500).json({
      success: false,
      message: 'Gagal menerbitkan sesi autentikasi guru. Periksa konfigurasi JWT_SECRET pada server.',
    });
  }
});

app.post('/api/teachers/firebase-login', async (req: Request, res: Response) => {
  const rateKey = `teacher-firebase-login:${extractClientIp(req)}`;
  const rate = checkAndConsumeRateLimit(rateKey, 120, 15 * 60 * 1000);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({
      success: false,
      message: `Terlalu banyak percobaan login Google. Silakan coba lagi dalam ${rate.retryAfterSec} detik.`,
    });
  }

  const authHeader = String(req.headers.authorization || '').trim();
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  if (!bearerToken) {
    return res.status(401).json({
      success: false,
      message: 'Token Google Firebase diperlukan untuk masuk.',
    });
  }

  const resolved = await resolveFirebaseBearerContext(bearerToken);
  if (!resolved.ok) {
    return res.status(resolved.status).json({
      success: false,
      message: resolved.message,
    });
  }

  const ctx = resolved.context;
  let found = registeredTeachers.find(
    (t) => t.email.toLowerCase() === ctx.email.toLowerCase()
  );

  if (found && (found.status === 'Nonaktif' || !found.isActive)) {
    return res.status(403).json({
      success: false,
      message: 'Akun guru ini sedang dinonaktifkan oleh Administrator.',
    });
  }

  const resolvedRole: TeacherRole =
    ctx.canonicalRole === 'Primary Admin' ? 'Admin Sekolah' : ctx.canonicalRole;

  if (!found) {
    found = {
      id: ctx.subjectId || 'teacher-' + crypto.randomUUID(),
      name: ctx.displayName || ctx.email.split('@')[0] || 'Guru',
      email: ctx.email.toLowerCase(),
      passwordHash: '',
      subject: '',
      school: '',
      role: resolvedRole,
      status: 'Aktif',
      isActive: true,
      tokenVersion: 1,
      createdAt: new Date().toISOString(),
      source: 'pengaturan',
    };
    registeredTeachers.push(found);
    persistTeachersNow();
  } else if (found.role !== resolvedRole) {
    found.role = normalizeLegacyOrValidRole(resolvedRole, found.email);
    persistTeachersNow();
  }

  clearRateLimit(rateKey);
  clearRateLimit(`teacher-login:${extractClientIp(req)}:${ctx.email.toLowerCase()}`);

  try {
    const cookieOptions = getTeacherCookieOptions(req);
    const token = await new SignJWT({
      sub: found.id,
      email: found.email,
      name: found.name,
      role: found.role,
      tokenVersion: found.tokenVersion ?? 1,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setJti(crypto.randomUUID())
      .setIssuedAt()
      .setExpirationTime('8h')
      .sign(getTeacherJwtSecret());
    res.cookie(TEACHER_SESSION_COOKIE_NAME, token, cookieOptions);
  } catch (err: any) {
    if (err instanceof InsecureCookieTransportError) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
      });
    }
    // Tetap lanjut dengan Firebase Bearer auth jika cookie gagal diterbitkan
  }

  return res.json({
    success: true,
    teacher: {
      ...sanitizeTeacher(found),
      isPrimaryAdmin: ctx.isPrimaryAdmin,
    },
  });
});

app.post('/api/teachers/reset-password-via-google', async (req: Request, res: Response) => {
  const rateKey = `teacher-reset-pwd:${extractClientIp(req)}`;
  const rate = checkAndConsumeRateLimit(rateKey, 8, 15 * 60 * 1000);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({
      success: false,
      message: `Terlalu banyak percobaan atur ulang sandi. Coba lagi dalam ${rate.retryAfterSec} detik.`,
    });
  }

  const authHeader = String(req.headers.authorization || '').trim();
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  if (!bearerToken) {
    return res.status(401).json({
      success: false,
      message: 'Autentikasi Google Firebase wajib dilakukan untuk mengatur ulang kata sandi.',
    });
  }

  const resolved = await resolveFirebaseBearerContext(bearerToken);
  if (!resolved.ok) {
    return res.status(resolved.status).json({
      success: false,
      message: resolved.message,
    });
  }

  const ctx = resolved.context;
  const nextPwd = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  if (!nextPwd.trim() || nextPwd.length < MIN_TEACHER_PASSWORD_LENGTH) {
    return res.status(400).json({
      success: false,
      message: `Kata sandi baru minimal ${MIN_TEACHER_PASSWORD_LENGTH} karakter.`,
    });
  }

  let passwordHash: string;
  try {
    passwordHash = hashPassword(nextPwd, MIN_TEACHER_PASSWORD_LENGTH);
  } catch (err: any) {
    const statusCode = err instanceof PasswordValidationError || err?.status === 400 ? 400 : 500;
    return res.status(statusCode).json({
      success: false,
      message: err?.message || 'Kata sandi baru tidak valid.',
    });
  }

  seedTeachersFromAllowlist();
  let target = registeredTeachers.find(
    (t) => t.email.toLowerCase() === ctx.email.toLowerCase()
  );

  const resolvedResetRole: TeacherRole =
    ctx.canonicalRole === 'Primary Admin' ? 'Admin Sekolah' : ctx.canonicalRole;

  if (!target) {
    target = {
      id: 'teacher-' + ctx.email.toLowerCase().replace(/[^a-z0-9_-]/g, '_'),
      name: ctx.displayName || ctx.email.split('@')[0] || (ctx.isPrimaryAdmin ? 'Administrator Utama' : 'Guru'),
      email: ctx.email.toLowerCase(),
      passwordHash,
      subject: '',
      school: '',
      role: resolvedResetRole,
      status: 'Aktif',
      isActive: true,
      tokenVersion: 1,
      lastPasswordChangedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      source: 'pengaturan',
    };
    registeredTeachers.unshift(target);
  } else {
    if (target.status === 'Nonaktif' || !target.isActive) {
      return res.status(403).json({
        success: false,
        message: 'Akun ini sedang dinonaktifkan oleh Administrator.',
      });
    }
    target.passwordHash = passwordHash;
    target.tokenVersion = (target.tokenVersion ?? 1) + 1;
    target.lastPasswordChangedAt = new Date().toISOString();
    if (ctx.isPrimaryAdmin && target.role !== 'Admin Sekolah') {
      target.role = 'Admin Sekolah';
    }
  }

  persistTeachersNow();
  clearRateLimit(rateKey);
  clearRateLimit(`teacher-login:${extractClientIp(req)}:${ctx.email.toLowerCase()}`);

  try {
    const cookieOptions = getTeacherCookieOptions(req);
    const nextToken = await new SignJWT({
      sub: target.id,
      email: target.email,
      name: target.name,
      role: target.role,
      tokenVersion: target.tokenVersion ?? 1,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setJti(crypto.randomUUID())
      .setIssuedAt()
      .setExpirationTime('8h')
      .sign(getTeacherJwtSecret());
    res.cookie(TEACHER_SESSION_COOKIE_NAME, nextToken, cookieOptions);
  } catch {
    // Tetap berhasil menyimpan sandi baru meskipun cookie gagal ditulis
  }

  return res.json({
    success: true,
    message: `Kata sandi baru untuk ${target.email} berhasil disimpan.`,
    teacher: {
      ...sanitizeTeacher(target),
      isPrimaryAdmin: ctx.isPrimaryAdmin,
    },
  });
});

app.post('/api/teachers/logout', async (req: Request, res: Response) => {
  try {
    const rawToken = getCookieValue(req, TEACHER_SESSION_COOKIE_NAME);
    if (rawToken) {
      for (const key of getTeacherJwtVerificationSecrets()) {
        try {
          const { payload } = await jwtVerify(rawToken, key, { algorithms: ['HS256'] });
          if (typeof payload.jti === 'string' && payload.jti) {
            revokeTokenId(payload.jti, typeof payload.exp === 'number' ? payload.exp : undefined);
          }
          break;
        } catch {
          // coba key rotasi berikutnya
        }
      }
    }
    res.clearCookie(TEACHER_SESSION_COOKIE_NAME, getTeacherClearCookieOptions(req));
    return res.json({ success: true });
  } catch (err: any) {
    if (err instanceof InsecureCookieTransportError) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
      });
    }
    return res.status(500).json({ success: false, message: 'Gagal membersihkan sesi.' });
  }
});

app.post('/api/teachers/change-password', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const { currentPassword, newPassword } = req.body || {};
  const currentPwd = String(currentPassword ?? '');
  const nextPwd = typeof newPassword === 'string' ? newPassword : '';

  const target = registeredTeachers.find(
    (t) =>
      t.id === req.authContext?.subjectId ||
      t.email.toLowerCase() === req.authContext?.email.toLowerCase()
  );
  if (!target) {
    return res.status(404).json({ success: false, message: 'Akun guru tidak ditemukan.' });
  }
  if (!currentPwd || !verifyPassword(currentPwd, target.passwordHash)) {
    return res.status(401).json({ success: false, message: 'Kata sandi lama tidak sesuai.' });
  }
  if (!nextPwd.trim() || nextPwd.length < MIN_TEACHER_PASSWORD_LENGTH) {
    return res.status(400).json({
      success: false,
      message: `Kata sandi baru minimal ${MIN_TEACHER_PASSWORD_LENGTH} karakter.`,
    });
  }

  try {
    target.passwordHash = hashPassword(nextPwd, MIN_TEACHER_PASSWORD_LENGTH);
  } catch (err: any) {
    const statusCode = err instanceof PasswordValidationError || err?.status === 400 ? 400 : 500;
    return res.status(statusCode).json({
      success: false,
      message: err?.message || 'Kata sandi baru tidak valid.',
    });
  }

  target.tokenVersion = (target.tokenVersion ?? 1) + 1;
  target.lastPasswordChangedAt = new Date().toISOString();
  if (req.authContext?.jti) {
    revokeTokenId(req.authContext.jti);
  }
  persistTeachersNow();

  // Terbitkan ulang cookie dengan tokenVersion terbaru agar perangkat aktif tetap login sementara sesi lama dicabut
  if (req.authContext?.authMethod === 'teacher_session') {
    try {
      const cookieOptions = getTeacherCookieOptions(req);
      const nextToken = await new SignJWT({
        sub: target.id,
        email: target.email,
        name: target.name,
        role: target.role,
        tokenVersion: target.tokenVersion,
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer(JWT_ISSUER)
        .setAudience(JWT_AUDIENCE)
        .setJti(crypto.randomUUID())
        .setIssuedAt()
        .setExpirationTime('8h')
        .sign(getTeacherJwtSecret());
      res.cookie(TEACHER_SESSION_COOKIE_NAME, nextToken, cookieOptions);
    } catch {
      // Tetap kembalikan sukses perubahan sandi
    }
  }

  return res.json({
    success: true,
    message: 'Kata sandi berhasil diperbarui.',
    teacher: sanitizeTeacher(target),
  });
});

app.post(
  '/api/teachers/sync',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  (req: AuthenticatedRequest, res: Response) => {
    const list = Array.isArray(req.body?.teachers) ? req.body.teachers : [];
    let changed = false;
    for (const item of list) {
      if (!item || !item.email || !item.name || typeof item.password !== 'string') continue;
      if (!item.password.trim() || item.password.length < MIN_TEACHER_PASSWORD_LENGTH) continue;
      const emailLower = String(item.email).trim().toLowerCase();
      const exists = registeredTeachers.some((t) => t.email.toLowerCase() === emailLower);
      if (!exists) {
        const requestedRole: TeacherRole = isValidTeacherRole(item.role) ? item.role : 'Guru Mapel';
        const resolvedRole: TeacherRole =
          requestedRole === 'Admin Sekolah' && !req.authContext?.isPrimaryAdmin
            ? 'Guru Mapel'
            : requestedRole;
        const passwordHash = hashPassword(item.password, MIN_TEACHER_PASSWORD_LENGTH);
        const resolvedIsActive = item.status === 'Nonaktif' || item.isActive === false ? false : true;
        const createdTeacher: TeacherAccountRecord = {
          id: String(item.id || 'teacher-' + crypto.randomUUID()),
          name: String(item.name).trim(),
          email: emailLower,
          passwordHash,
          subject: item.subject ? String(item.subject).trim() : '',
          school: item.school ? String(item.school).trim() : '',
          role: resolvedRole,
          status: resolvedIsActive ? 'Aktif' : 'Nonaktif',
          isActive: resolvedIsActive,
          tokenVersion: 1,
          lastPasswordChangedAt: new Date().toISOString(),
          createdAt: item.createdAt || new Date().toISOString(),
          source: item.source === 'portal_daftar' ? 'portal_daftar' : 'pengaturan',
        };
        registeredTeachers.push(createdTeacher);
        syncTeacherToServerAllowlist(createdTeacher);
        changed = true;
      }
    }
    if (changed) persistTeachersNow();
    return res.json({ success: true, teachers: registeredTeachers.map(sanitizeTeacher) });
  }
);

const handleUpdateTeacherById = (req: AuthenticatedRequest, res: Response) => {
  seedTeachersFromAllowlist();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const rawParamId = String(req.params.id || '').trim();
  const rawLookupEmail = String(body.targetEmail || body.email || '').trim().toLowerCase();

  let target = registeredTeachers.find((t) => t.id === rawParamId);
  if (!target && rawLookupEmail && rawLookupEmail.includes('@')) {
    target = registeredTeachers.find((t) => t.email.toLowerCase() === rawLookupEmail);
  }
  if (!target && rawParamId.startsWith('teacher-')) {
    const allowSlug = rawParamId.slice('teacher-'.length);
    const allowMatch = persistedAllowlistState.accounts.find((a) => a.id === allowSlug);
    if (allowMatch) {
      target = registeredTeachers.find(
        (t) => t.email.toLowerCase() === allowMatch.email.toLowerCase()
      );
    }
  }

  // Upsert gracefully if the record exists in Firestore/client directory but hasn't hydrated into this server instance yet
  if (!target && rawLookupEmail && rawLookupEmail.includes('@')) {
    const allowMatch = findAllowlistEntryByEmail(rawLookupEmail);
    const fallbackName = String(body.name || allowMatch?.displayName || rawLookupEmail.split('@')[0] || 'Guru').trim();
    const fallbackRole: TeacherRole = isValidTeacherRole(body.role)
      ? body.role
      : allowMatch?.role || 'Guru Mapel';
    const actor = req.authContext!;
    if (!actor.isPrimaryAdmin && (isPrimaryAdminEmail(rawLookupEmail) || fallbackRole === 'Admin Sekolah')) {
      return res.status(403).json({
        success: false,
        message: 'Hanya Administrator Utama yang dapat mengubah akun Administrator.',
      });
    }
    target = {
      id: rawParamId || 'teacher-' + rawLookupEmail.replace(/[^a-z0-9_-]/g, '_'),
      name: fallbackName,
      email: rawLookupEmail,
      passwordHash: '',
      subject: String(body.subject || '').trim(),
      school: String(body.school || '').trim(),
      role: fallbackRole,
      status: allowMatch?.isActive === false ? 'Nonaktif' : 'Aktif',
      isActive: allowMatch?.isActive !== false,
      tokenVersion: allowMatch?.tokenVersion ?? 1,
      createdAt: new Date().toISOString(),
      source: 'pengaturan',
    };
    registeredTeachers.unshift(target);
  }

  if (!target) {
    return res.status(404).json({ success: false, message: 'Pengguna guru tidak ditemukan.' });
  }

  const actor = req.authContext!;
  if (
    !actor.isPrimaryAdmin &&
    (isPrimaryAdminEmail(target.email) || target.role === 'Admin Sekolah')
  ) {
    return res.status(403).json({
      success: false,
      message: 'Hanya Administrator Utama yang dapat mengubah akun Administrator.',
    });
  }

  const { name, email, password, subject, school, role, status, isActive } = body;

  if (role !== undefined) {
    if (!isValidTeacherRole(role)) {
      return res.status(400).json({
        success: false,
        message: "Role tidak valid. Pilih 'Admin Sekolah', 'Guru Mapel', atau 'Pengawas'.",
      });
    }
    if (role === 'Admin Sekolah' && !actor.isPrimaryAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Hanya Administrator Utama yang dapat menetapkan peran Admin Sekolah.',
      });
    }
    if (isPrimaryAdminEmail(target.email) && role !== 'Admin Sekolah') {
      return res.status(403).json({
        success: false,
        message: 'Peran Administrator Utama tidak dapat diturunkan.',
      });
    }
  }

  const previousEmail = target.email.toLowerCase();
  if (email !== undefined) {
    const cleanEmail = String(email).trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return res.status(400).json({ success: false, message: 'Format email guru tidak valid.' });
    }
    if (isPrimaryAdminEmail(target.email) && cleanEmail !== target.email.toLowerCase()) {
      return res.status(403).json({
        success: false,
        message: 'Email Administrator Utama hanya dapat diubah melalui Pengaturan Utama Firebase.',
      });
    }
    const duplicate = registeredTeachers.find((t) => t.id !== target!.id && t.email.toLowerCase() === cleanEmail);
    if (duplicate) {
      return res.status(409).json({ success: false, message: `Email "${cleanEmail}" sudah dipakai akun lain.` });
    }
    target.email = cleanEmail;
  }

  if (name !== undefined) {
    const cleanName = String(name).trim();
    if (!cleanName) {
      return res.status(400).json({ success: false, message: 'Nama lengkap guru tidak boleh kosong.' });
    }
    target.name = cleanName;
  }

  let shouldBumpTokenVersion = false;

  if (password !== undefined && password !== null && password !== '') {
    if (typeof password !== 'string' || !password.trim()) {
      return res.status(400).json({ success: false, message: 'Kata sandi baru tidak boleh kosong atau hanya spasi.' });
    }
    if (password.length < MIN_TEACHER_PASSWORD_LENGTH) {
      return res.status(400).json({
        success: false,
        message: `Kata sandi baru minimal ${MIN_TEACHER_PASSWORD_LENGTH} karakter.`,
      });
    }
    try {
      target.passwordHash = hashPassword(password, MIN_TEACHER_PASSWORD_LENGTH);
      target.lastPasswordChangedAt = new Date().toISOString();
      shouldBumpTokenVersion = true;
    } catch (err: any) {
      const statusCode = err instanceof PasswordValidationError || err?.status === 400 ? 400 : 500;
      return res.status(statusCode).json({
        success: false,
        message: err?.message || 'Kata sandi baru tidak valid.',
      });
    }
  }

  if (subject !== undefined) target.subject = String(subject).trim();
  if (school !== undefined) target.school = String(school).trim();
  if (isValidTeacherRole(role) && role !== target.role) {
    target.role = role;
    shouldBumpTokenVersion = true;
  }

  const nextRequestedActive =
    status === 'Aktif'
      ? true
      : status === 'Nonaktif'
        ? false
        : typeof isActive === 'boolean'
          ? isActive
          : undefined;

  if (nextRequestedActive !== undefined) {
    if (isPrimaryAdminEmail(target.email) && !nextRequestedActive) {
      return res.status(403).json({
        success: false,
        message: 'Akun Administrator Utama tidak dapat dinonaktifkan.',
      });
    }
    if (target.isActive !== nextRequestedActive) {
      target.isActive = nextRequestedActive;
      target.status = nextRequestedActive ? 'Aktif' : 'Nonaktif';
      target.disabledAt = nextRequestedActive ? undefined : new Date().toISOString();
      shouldBumpTokenVersion = true;
    }
  }

  if (shouldBumpTokenVersion) {
    target.tokenVersion = (target.tokenVersion ?? 1) + 1;
  }

  if (previousEmail !== target.email.toLowerCase()) {
    const oldAllowIdx = persistedAllowlistState.accounts.findIndex(
      (a) => a.email.toLowerCase() === previousEmail
    );
    if (oldAllowIdx !== -1) {
      persistedAllowlistState.accounts.splice(oldAllowIdx, 1);
      persistAllowlistNow();
    }
  }

  persistTeachersNow();
  syncTeacherToServerAllowlist(target);
  return res.json({
    success: true,
    teacher: sanitizeTeacher(target),
    teachers: registeredTeachers.map(sanitizeTeacher),
  });
};

app.patch('/api/teachers/:id', requireAuth, requireCanonicalRole('Primary Admin', 'Admin Sekolah'), handleUpdateTeacherById);
app.put('/api/teachers/:id', requireAuth, requireCanonicalRole('Primary Admin', 'Admin Sekolah'), handleUpdateTeacherById);

app.delete(
  '/api/teachers/:id',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  (req: AuthenticatedRequest, res: Response) => {
    seedTeachersFromAllowlist();
    const rawParamId = String(req.params.id || '').trim();
    const lookupEmail = String(req.query.email || req.body?.email || '').trim().toLowerCase();
    let idx = registeredTeachers.findIndex((t) => t.id === rawParamId);
    if (idx === -1 && lookupEmail && lookupEmail.includes('@')) {
      idx = registeredTeachers.findIndex((t) => t.email.toLowerCase() === lookupEmail);
    }
    if (idx === -1 && rawParamId.startsWith('teacher-')) {
      const allowSlug = rawParamId.slice('teacher-'.length);
      const allowMatch = persistedAllowlistState.accounts.find((a) => a.id === allowSlug);
      if (allowMatch) {
        idx = registeredTeachers.findIndex(
          (t) => t.email.toLowerCase() === allowMatch.email.toLowerCase()
        );
      }
    }
    if (idx === -1) {
      return res.status(404).json({ success: false, message: 'Pengguna guru tidak ditemukan.' });
    }
    const target = registeredTeachers[idx];
    if (isPrimaryAdminEmail(target.email)) {
      return res.status(403).json({
        success: false,
        message: 'Akun Administrator Utama tidak dapat dihapus.',
      });
    }
    if (!req.authContext?.isPrimaryAdmin && target.role === 'Admin Sekolah') {
      return res.status(403).json({
        success: false,
        message: 'Hanya Administrator Utama yang dapat menghapus akun Admin Sekolah.',
      });
    }
    if (req.authContext?.subjectId && target.id === req.authContext.subjectId) {
      return res.status(400).json({ success: false, message: 'Akun Admin yang sedang login tidak dapat dihapus.' });
    }
    registeredTeachers.splice(idx, 1);
    persistTeachersNow();
    const allowIdx = persistedAllowlistState.accounts.findIndex(
      (a) => a.email.toLowerCase() === target.email.toLowerCase()
    );
    if (allowIdx !== -1) {
      persistedAllowlistState.accounts.splice(allowIdx, 1);
      persistAllowlistNow();
    }
    return res.json({ success: true, teachers: registeredTeachers.map(sanitizeTeacher) });
  }
);

// ==========================================================
// Exam Participants Store & API (/api/participants)
// ==========================================================
export interface ExamParticipantItem {
  id: string;
  name: string;
  nisn: string;
  absen?: string;
  kelas: string;
  ruang?: string;
  sesi?: string;
  roomNumber?: string;
  email?: string;
  gender?: 'L' | 'P' | '';
  status: 'Aktif' | 'Nonaktif';
  createdAt: string;
  source?: 'manual' | 'excel';
  accessCode: string;
}

function generateParticipantAccessCode(): string {
  return String(crypto.randomInt(1000000, 10000000));
}

function normalizeParticipantAccessCode(raw: unknown): string {
  const digits = String(raw || '').replace(/\D/g, '');
  return /^\d{7}$/.test(digits) ? digits : '';
}

const PARTICIPANTS_STATE_FILE = path.resolve(process.cwd(), '.soalpintar-participants.json');

function loadPersistedParticipants(): ExamParticipantItem[] {
  try {
    if (fs.existsSync(PARTICIPANTS_STATE_FILE)) {
      const raw = fs.readFileSync(PARTICIPANTS_STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.participants)) {
        return parsed.participants
          .filter((p: any) => p && typeof p === 'object' && p.name)
          .map((p: any, idx: number) => ({
            id: String(p.id || `std-${Date.now()}-${idx}`),
            name: String(p.name).trim(),
            nisn: String(p.nisn || '-').trim() || '-',
            absen: p.absen ? String(p.absen).trim() : '',
            kelas: String(p.kelas || '-').trim() || '-',
            ruang: p.ruang ? String(p.ruang).trim() : p.roomNumber ? String(p.roomNumber).trim() : '',
            sesi: p.sesi ? String(p.sesi).trim() : '',
            roomNumber: p.roomNumber ? String(p.roomNumber).trim() : p.ruang ? String(p.ruang).trim() : '',
            email: p.email ? String(p.email).trim() : '',
            gender: p.gender === 'L' || p.gender === 'P' ? p.gender : '',
            status: p.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
            createdAt: String(p.createdAt || new Date().toISOString()),
            source: p.source === 'excel' ? 'excel' : 'manual',
            accessCode: normalizeParticipantAccessCode(p.accessCode) || generateParticipantAccessCode(),
          }));
      }
    }
  } catch (err) {
    console.warn('Could not read persisted participants state:', err);
  }
  return [];
}

let examParticipants: ExamParticipantItem[] = loadPersistedParticipants();
rebuildParticipantsIndex(examParticipants);

function persistParticipantsNow() {
  rebuildParticipantsIndex(examParticipants);
  scheduleAsyncAtomicWrite(PARTICIPANTS_STATE_FILE, () =>
    JSON.stringify({ participants: examParticipants, updatedAt: new Date().toISOString() })
  );
}

// Public Student Portal list of active participants from Peserta Ujian (omits email, accessCode & internal fields)
app.get('/api/portal/participants', (_req: Request, res: Response) => {
  const portalParticipants = examParticipants
    .filter((p) => p.status !== 'Nonaktif')
    .map((p) => ({
      id: p.id,
      name: p.name,
      nisn: p.nisn,
      absen: p.absen || '',
      kelas: p.kelas,
      ruang: p.ruang || '',
      sesi: p.sesi || '',
      roomNumber: p.roomNumber || '',
      status: p.status,
      createdAt: p.createdAt,
    }));
  return res.json({ success: true, participants: portalParticipants });
});

app.post('/api/portal/participants/verify-access', async (req: Request, res: Response) => {
  const body = req.body || {};
  const cleanNisn = String(body.nisn || '').trim().toLowerCase();
  const cleanName = String(body.name || body.studentName || '').trim().toLowerCase();
  const cleanToken = String(body.token || '').trim().toUpperCase();
  const cleanDeviceId = String(body.deviceId || '').trim().toLowerCase();
  const enteredCode = normalizeParticipantAccessCode(body.accessCode);

  const clientIp = extractClientIp(req);
  const rateIdentity =
    (cleanNisn && cleanNisn !== '-' ? cleanNisn : cleanName) ||
    cleanDeviceId ||
    'anonymous';
  const rateKey = `verify-access:${clientIp}:${rateIdentity}`;
  const rate = checkAndConsumeRateLimit(rateKey, 12, 5 * 60 * 1000);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({
      success: false,
      verified: false,
      message: `Terlalu banyak percobaan kode akses. Coba lagi dalam ${rate.retryAfterSec} detik.`,
    });
  }
  const ipFloodRate = checkAndConsumeRateLimit(`verify-access-ip:${clientIp}`, 3000, 5 * 60 * 1000);
  if (!ipFloodRate.allowed) {
    res.setHeader('Retry-After', String(ipFloodRate.retryAfterSec));
    return res.status(429).json({
      success: false,
      verified: false,
      message: `Lalu lintas verifikasi dari jaringan ini terlalu padat. Coba lagi dalam ${ipFloodRate.retryAfterSec} detik.`,
    });
  }

  if (cleanToken && rooms[cleanToken]) {
    if (rooms[cleanToken].isActive === false) {
      return res.status(403).json({
        success: false,
        verified: false,
        message: 'Token ujian sedang dijeda sementara oleh pengawas.',
      });
    }
    if (isRoomExpired(rooms[cleanToken])) {
      return res.status(403).json({
        success: false,
        verified: false,
        message: 'Masa berlaku token ujian telah berakhir.',
      });
    }
  }

  if (!enteredCode) {
    return res.status(400).json({
      success: false,
      verified: false,
      message: 'Harap masukkan 7 angka kode akses ujian dengan lengkap.',
    });
  }

  if (examParticipants.length === 0) {
    clearRateLimit(rateKey);
    const studentSessionToken = await signStudentExamSessionToken({
      token: cleanToken || '*',
      nisn: cleanNisn || '-',
      studentName: String(body.name || body.studentName || 'Siswa CBT').trim(),
      deviceId: cleanDeviceId,
    });
    return res.json({
      success: true,
      verified: true,
      noRegistry: true,
      studentSessionToken,
    });
  }

  const candidates = examParticipants.filter((p) => {
    if (cleanNisn && cleanNisn !== '-' && p.nisn.trim().toLowerCase() === cleanNisn) {
      return true;
    }
    if (cleanName && p.name.trim().toLowerCase() === cleanName) {
      return true;
    }
    return false;
  });

  if (candidates.length === 0) {
    return res.status(403).json({
      success: false,
      verified: false,
      message: 'Data peserta tidak ditemukan di daftar Peserta Ujian atau belum terdaftar.',
    });
  }

  const matched = candidates.find(
    (p) => (normalizeParticipantAccessCode(p.accessCode) || p.accessCode) === enteredCode
  );
  if (!matched) {
    return res.status(403).json({
      success: false,
      verified: false,
      message: 'Kode akses 7 angka salah atau tidak sesuai dengan data Peserta Ujian.',
    });
  }

  if (matched.status === 'Nonaktif') {
    return res.status(403).json({
      success: false,
      verified: false,
      message: `Akun peserta "${matched.name}" sedang dinonaktifkan oleh pengawas.`,
    });
  }

  clearRateLimit(rateKey);
  const studentSessionToken = await signStudentExamSessionToken({
    token: cleanToken || '*',
    nisn: matched.nisn || cleanNisn || '-',
    studentName: matched.name,
    deviceId: cleanDeviceId,
  });

  try {
    res.cookie(STUDENT_SESSION_COOKIE_NAME, studentSessionToken, getStudentCookieOptions(req));
  } catch {
    // Tetap kembalikan studentSessionToken di JSON
  }

  return res.json({
    success: true,
    verified: true,
    participantId: matched.id,
    participantName: matched.name,
    studentSessionToken,
  });
});

app.get('/api/portal/participants/lookup', (req: Request, res: Response) => {
  const nisn = String(req.query.nisn || '').trim().toLowerCase();
  const nameQuery = String(req.query.name || '').trim().toLowerCase();
  if (!nisn && !nameQuery) {
    return res.json({ success: true, found: false, participant: null });
  }
  const found = findParticipantByIdentity(nisn, nameQuery);
  return res.json({
    success: true,
    found: Boolean(found),
    participant: found
      ? {
          id: found.id,
          name: found.name,
          nisn: found.nisn,
          kelas: found.kelas,
          ruang: found.ruang || '',
          sesi: found.sesi || '',
          roomNumber: found.roomNumber || '',
          status: found.status,
        }
      : null,
  });
});

app.get('/api/participants', requireAuth, requireRole('Admin Sekolah', 'Guru Mapel', 'Pengawas'), (_req: Request, res: Response) => {
  return res.json({ success: true, participants: examParticipants });
});

app.get('/api/participants/lookup', requireAuth, requireRole('Admin Sekolah', 'Guru Mapel', 'Pengawas'), (req: Request, res: Response) => {
  const nisn = String(req.query.nisn || '').trim().toLowerCase();
  const nameQuery = String(req.query.name || '').trim().toLowerCase();
  if (!nisn && !nameQuery) {
    return res.json({ success: true, found: false, participant: null });
  }
  const found = findParticipantByIdentity(nisn, nameQuery);
  return res.json({ success: true, found: Boolean(found), participant: found || null });
});

app.post('/api/participants', requireAuth, requireCanonicalRole('Primary Admin', 'Admin Sekolah'), (req: Request, res: Response) => {
  const { name, nisn, absen, kelas, ruang, sesi, roomNumber, email, gender, status, source, accessCode } = req.body || {};
  const cleanName = String(name || '').trim();
  const cleanNisn = String(nisn || '').trim();
  const cleanKelas = String(kelas || '').trim() || '-';

  if (!cleanName || !cleanNisn) {
    return res.status(400).json({ success: false, message: 'Nama lengkap dan NISN / Nomor Peserta wajib diisi.' });
  }

  const rawAccessStr = accessCode !== undefined && accessCode !== null ? String(accessCode).trim() : '';
  let resolvedAccessCode = '';
  if (rawAccessStr) {
    const normalized = normalizeParticipantAccessCode(rawAccessStr);
    if (!normalized) {
      return res.status(400).json({
        success: false,
        message: 'Kode akses peserta harus terdiri dari tepat 7 digit angka.',
      });
    }
    resolvedAccessCode = normalized;
  } else {
    resolvedAccessCode = generateParticipantAccessCode();
  }

  if (cleanNisn !== '-') {
    const duplicate = examParticipants.find((p) => p.nisn.trim().toLowerCase() === cleanNisn.toLowerCase());
    if (duplicate) {
      return res.status(409).json({
        success: false,
        message: `NISN / Nomor Peserta "${cleanNisn}" sudah terdaftar atas nama ${duplicate.name}.`,
      });
    }
  }

  const cleanRuang = String(ruang || '').trim();
  const cleanSesi = String(sesi || '').trim();
  const explicitRoom = String(roomNumber || '').trim();
  const resolvedRoom = explicitRoom || [cleanRuang, cleanSesi].filter(Boolean).join(' / ');
  const resolvedRuang = cleanRuang || explicitRoom;

  const created: ExamParticipantItem = {
    id: `std-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    nisn: cleanNisn,
    absen: String(absen || '').trim(),
    kelas: cleanKelas,
    ruang: resolvedRuang,
    sesi: cleanSesi,
    roomNumber: resolvedRoom,
    email: String(email || '').trim(),
    gender: gender === 'L' || gender === 'P' ? gender : '',
    status: status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
    createdAt: new Date().toISOString(),
    source: source === 'excel' ? 'excel' : 'manual',
    accessCode: resolvedAccessCode,
  };

  examParticipants.unshift(created);
  persistParticipantsNow();
  return res.json({ success: true, participant: created, participants: examParticipants });
});

function handleBulkParticipantsImport(req: Request, res: Response) {
  const incoming = Array.isArray(req.body?.participants) ? req.body.participants : [];
  const replaceAll = Boolean(req.body?.replaceAll ?? req.body?.replaceExisting);

  if (incoming.length === 0) {
    return res.status(400).json({ success: false, message: 'Tidak ada data peserta yang dikirim untuk diimpor.' });
  }

  if (replaceAll) {
    examParticipants = [];
  }

  let added = 0;
  let updated = 0;
  let skipped = 0;
  const nowIso = new Date().toISOString();

  for (let i = 0; i < incoming.length; i++) {
    const raw = incoming[i];
    if (!raw || typeof raw !== 'object') {
      skipped += 1;
      continue;
    }
    const cleanName = String(raw.name || '').trim();
    const cleanNisn = String(raw.nisn || '-').trim() || '-';
    if (!cleanName) {
      skipped += 1;
      continue;
    }

    const cleanKelas = String(raw.kelas || '').trim() || '-';
    const cleanAbsen = String(raw.absen || '').trim();
    const cleanRoomNumber = String(raw.roomNumber || raw.ruang || '').trim();
    const cleanRuang = String(raw.ruang || cleanRoomNumber).trim();
    const cleanSesi = String(raw.sesi || '').trim();
    const cleanEmail = String(raw.email || '').trim();
    const cleanGender: 'L' | 'P' | '' = raw.gender === 'L' || raw.gender === 'P' ? raw.gender : '';
    const cleanStatus: 'Aktif' | 'Nonaktif' = raw.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif';

    const existing =
      cleanNisn !== '-'
        ? examParticipants.find((p) => p.nisn.trim().toLowerCase() === cleanNisn.toLowerCase())
        : undefined;
    if (existing) {
      existing.name = cleanName;
      existing.kelas = cleanKelas;
      if (cleanAbsen) existing.absen = cleanAbsen;
      if (cleanRuang) existing.ruang = cleanRuang;
      if (cleanRoomNumber) existing.roomNumber = cleanRoomNumber;
      if (cleanSesi) existing.sesi = cleanSesi;
      if (cleanEmail) existing.email = cleanEmail;
      if (cleanGender) existing.gender = cleanGender;
      existing.status = cleanStatus;
      existing.source = 'excel';
      existing.accessCode =
        normalizeParticipantAccessCode(raw.accessCode) ||
        normalizeParticipantAccessCode(existing.accessCode) ||
        generateParticipantAccessCode();
      updated += 1;
    } else {
      examParticipants.push({
        id: String(raw.id || `std-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 5)}`),
        name: cleanName,
        nisn: cleanNisn,
        absen: cleanAbsen,
        kelas: cleanKelas,
        ruang: cleanRuang,
        sesi: cleanSesi,
        roomNumber: cleanRoomNumber,
        email: cleanEmail,
        gender: cleanGender,
        status: cleanStatus,
        createdAt: String(raw.createdAt || nowIso),
        source: 'excel',
        accessCode: normalizeParticipantAccessCode(raw.accessCode) || generateParticipantAccessCode(),
      });
      added += 1;
    }
  }

  persistParticipantsNow();
  return res.json({
    success: true,
    importedCount: added + updated,
    added,
    updated,
    skipped,
    participants: examParticipants,
  });
}

app.post('/api/participants/bulk', requireAuth, requireCanonicalRole('Primary Admin', 'Admin Sekolah'), handleBulkParticipantsImport);
app.post('/api/participants/import', requireAuth, requireCanonicalRole('Primary Admin', 'Admin Sekolah'), handleBulkParticipantsImport);

app.post('/api/participants/sync', requireAuth, requireCanonicalRole('Primary Admin', 'Admin Sekolah'), (req: Request, res: Response) => {
  const incoming = Array.isArray(req.body?.participants) ? req.body.participants : [];
  const replaceExisting = req.body?.replaceExisting === true;

  if (replaceExisting) {
    const previousById = new Map(examParticipants.map((p) => [p.id, p]));
    const previousByNisn = new Map(
      examParticipants
        .filter((p) => p.nisn && p.nisn !== '-')
        .map((p) => [p.nisn.trim().toLowerCase(), p])
    );
    const nextList: ExamParticipantItem[] = [];
    const seenIds = new Set<string>();
    const seenNisn = new Set<string>();

    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object') continue;
      const cleanName = String(raw.name || '').trim();
      const cleanNisn = String(raw.nisn || '-').trim() || '-';
      if (!cleanName) continue;
      const id = String(raw.id || `std-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
      if (seenIds.has(id)) continue;
      const lowerNisn = cleanNisn !== '-' ? cleanNisn.toLowerCase() : '';
      if (lowerNisn && seenNisn.has(lowerNisn)) continue;
      seenIds.add(id);
      if (lowerNisn) seenNisn.add(lowerNisn);

      const prev = previousById.get(id) || (lowerNisn ? previousByNisn.get(lowerNisn) : undefined);
      const resolvedRoom = String(raw.roomNumber || raw.ruang || '').trim();
      nextList.push({
        id,
        name: cleanName,
        nisn: cleanNisn,
        absen: String(raw.absen || '').trim(),
        kelas: String(raw.kelas || '-').trim() || '-',
        ruang: String(raw.ruang || resolvedRoom).trim(),
        sesi: String(raw.sesi || '').trim(),
        roomNumber: resolvedRoom,
        email: String(raw.email || '').trim(),
        gender: raw.gender === 'L' || raw.gender === 'P' ? raw.gender : '',
        status: raw.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
        createdAt: String(raw.createdAt || prev?.createdAt || new Date().toISOString()),
        source: raw.source === 'excel' ? 'excel' : 'manual',
        accessCode:
          normalizeParticipantAccessCode(raw.accessCode) ||
          prev?.accessCode ||
          generateParticipantAccessCode(),
      });
    }

    examParticipants.length = 0;
    examParticipants.push(...nextList);
    persistParticipantsNow();
    return res.json({ success: true, participants: examParticipants });
  }

  let changed = false;

  for (const raw of incoming) {
    if (!raw || typeof raw !== 'object') continue;
    const cleanName = String(raw.name || '').trim();
    const cleanNisn = String(raw.nisn || '-').trim() || '-';
    if (!cleanName) continue;
    const exists = examParticipants.some(
      (p) =>
        p.id === raw.id ||
        (cleanNisn !== '-' && p.nisn.trim().toLowerCase() === cleanNisn.toLowerCase())
    );
    if (!exists) {
      const resolvedRoom = String(raw.roomNumber || raw.ruang || '').trim();
      examParticipants.push({
        id: String(raw.id || `std-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
        name: cleanName,
        nisn: cleanNisn,
        absen: String(raw.absen || '').trim(),
        kelas: String(raw.kelas || '-').trim() || '-',
        ruang: String(raw.ruang || resolvedRoom).trim(),
        sesi: String(raw.sesi || '').trim(),
        roomNumber: resolvedRoom,
        email: String(raw.email || '').trim(),
        gender: raw.gender === 'L' || raw.gender === 'P' ? raw.gender : '',
        status: raw.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
        createdAt: String(raw.createdAt || new Date().toISOString()),
        source: raw.source === 'excel' ? 'excel' : 'manual',
        accessCode: normalizeParticipantAccessCode(raw.accessCode) || generateParticipantAccessCode(),
      });
      changed = true;
    }
  }

  if (changed) persistParticipantsNow();
  return res.json({ success: true, participants: examParticipants });
});

app.patch('/api/participants/:id', requireAuth, requireCanonicalRole('Primary Admin', 'Admin Sekolah'), (req: Request, res: Response) => {
  const originalNisn = String(req.body?.originalNisn || '').trim().toLowerCase();
  const target =
    examParticipants.find((p) => p.id === req.params.id) ||
    (originalNisn && originalNisn !== '-'
      ? examParticipants.find((p) => p.nisn.trim().toLowerCase() === originalNisn)
      : undefined);
  if (!target) {
    return res.status(404).json({ success: false, message: 'Data peserta ujian tidak ditemukan.' });
  }

  const { name, nisn, absen, kelas, ruang, sesi, roomNumber, email, gender, status, accessCode, regenerateAccessCode } = req.body || {};
  if (name !== undefined && !String(name).trim()) {
    return res.status(400).json({ success: false, message: 'Nama lengkap peserta tidak boleh kosong.' });
  }
  if (kelas !== undefined && !String(kelas).trim()) {
    return res.status(400).json({ success: false, message: 'Kelas / Rombel peserta tidak boleh kosong.' });
  }

  if (nisn !== undefined) {
    const cleanNisn = String(nisn).trim();
    if (!cleanNisn) {
      return res.status(400).json({ success: false, message: 'NISN / Nomor Peserta tidak boleh kosong.' });
    }
    if (cleanNisn !== '-') {
      const duplicate = examParticipants.find(
        (p) => p.id !== target.id && p.nisn.trim().toLowerCase() === cleanNisn.toLowerCase()
      );
      if (duplicate) {
        return res.status(409).json({
          success: false,
          message: `NISN "${cleanNisn}" sudah dipakai peserta ${duplicate.name}.`,
        });
      }
    }
    target.nisn = cleanNisn;
  }

  if (regenerateAccessCode) {
    target.accessCode = generateParticipantAccessCode();
  } else if (accessCode !== undefined) {
    const rawCode = String(accessCode).trim();
    if (rawCode) {
      const validCode = normalizeParticipantAccessCode(rawCode);
      if (!validCode) {
        return res.status(400).json({
          success: false,
          message: 'Kode akses peserta harus terdiri dari tepat 7 digit angka.',
        });
      }
      target.accessCode = validCode;
    }
  } else if (!normalizeParticipantAccessCode(target.accessCode)) {
    target.accessCode = generateParticipantAccessCode();
  }

  if (name !== undefined) target.name = String(name).trim();
  if (absen !== undefined) target.absen = String(absen).trim();
  if (kelas !== undefined) target.kelas = String(kelas).trim();
  if (ruang !== undefined) target.ruang = String(ruang).trim();
  if (sesi !== undefined) target.sesi = String(sesi).trim();
  if (roomNumber !== undefined) {
    target.roomNumber = String(roomNumber).trim();
    if (ruang === undefined) target.ruang = target.roomNumber;
  } else if (ruang !== undefined || sesi !== undefined) {
    target.roomNumber = [target.ruang || '', target.sesi || ''].filter(Boolean).join(' / ');
  }
  if (email !== undefined) target.email = String(email).trim();
  if (gender === 'L' || gender === 'P' || gender === '') target.gender = gender;
  if (status === 'Aktif' || status === 'Nonaktif') target.status = status;

  persistParticipantsNow();
  return res.json({ success: true, participant: target, participants: examParticipants });
});

app.delete('/api/participants/:id', requireAuth, requireCanonicalRole('Primary Admin', 'Admin Sekolah'), (req: Request, res: Response) => {
  const cleanNisn = String(req.query.nisn || '').trim().toLowerCase();
  let idx = examParticipants.findIndex((p) => p.id === req.params.id);
  if (idx === -1 && cleanNisn && cleanNisn !== '-') {
    idx = examParticipants.findIndex((p) => p.nisn.trim().toLowerCase() === cleanNisn);
  }
  if (idx === -1) {
    return res.status(404).json({ success: false, message: 'Data peserta ujian tidak ditemukan.' });
  }
  examParticipants.splice(idx, 1);
  persistParticipantsNow();
  return res.json({ success: true, participants: examParticipants });
});

app.delete(
  '/api/participants',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah'),
  (req: AuthenticatedRequest, res: Response) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : [];
    const confirmClearAll = req.body?.confirmClearAll === true;

    if (ids.length > 0) {
      const idSet = new Set(ids);
      examParticipants = examParticipants.filter((p) => !idSet.has(p.id));
    } else if (confirmClearAll && req.authContext?.isPrimaryAdmin) {
      examParticipants = [];
    } else {
      return res.status(403).json({
        success: false,
        message:
          'Penghapusan massal seluruh peserta memerlukan daftar ID atau otorisasi Administrator Utama (confirmClearAll).',
      });
    }
    persistParticipantsNow();
    return res.json({ success: true, participants: examParticipants });
  }
);

interface BufferedExamResultItem {
  id: string;
  studentName: string;
  nisn: string;
  absen?: string;
  email?: string;
  kelas: string;
  token: string;
  formId?: string;
  formTitle?: string;
  score: number;
  maxScore: number;
  percentage: number;
  statusKetuntasan: 'Tuntas' | 'Belum Tuntas';
  submittedAt: string;
  submittedTimestamp?: number;
  violations: number;
}

const EXAM_RESULTS_BUFFER_FILE = path.resolve(process.cwd(), '.soalpintar-exam-results.json');

function loadPendingExamResults(): BufferedExamResultItem[] {
  try {
    if (fs.existsSync(EXAM_RESULTS_BUFFER_FILE)) {
      const raw = fs.readFileSync(EXAM_RESULTS_BUFFER_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.results)) {
        return parsed.results.filter((r: any) => r && typeof r === 'object' && r.id && r.studentName);
      }
    }
  } catch (err) {
    console.warn('Could not read buffered exam results:', err);
  }
  return [];
}

let pendingExamResults: BufferedExamResultItem[] = loadPendingExamResults();
const submittedResultKeys = new Map<string, number>();

function makeSubmittedResultKey(token: string, nisn?: string, studentName?: string): string {
  const cleanTok = String(token || '').trim().toUpperCase();
  const cleanNisn = String(nisn || '-').trim().toLowerCase();
  if (cleanNisn && cleanNisn !== '-') return `${cleanTok}::nisn:${cleanNisn}`;
  const cleanName = String(studentName || '').trim().toLowerCase();
  return `${cleanTok}::name:${cleanName}`;
}

function clearSubmittedResultKey(token: string, nisn?: string, studentName?: string): void {
  const cleanTok = String(token || '').trim().toUpperCase();
  if (!cleanTok) return;
  const cleanNisn = String(nisn || '-').trim().toLowerCase();
  if (cleanNisn && cleanNisn !== '-') {
    submittedResultKeys.delete(`${cleanTok}::nisn:${cleanNisn}`);
  }
  const cleanName = String(studentName || '').trim().toLowerCase();
  if (cleanName) {
    submittedResultKeys.delete(`${cleanTok}::name:${cleanName}`);
  }
}

for (const r of pendingExamResults) {
  submittedResultKeys.set(makeSubmittedResultKey(r.token, r.nisn, r.studentName), Date.now());
}

function persistPendingExamResultsNow() {
  scheduleAsyncAtomicWrite(EXAM_RESULTS_BUFFER_FILE, () =>
    JSON.stringify({ results: pendingExamResults, updatedAt: new Date().toISOString() })
  );
}

// Authenticated/signed endpoint used by student CBT devices (with X-Student-Session) or teacher preview to submit score
app.post('/api/exam-results', async (req: Request, res: Response) => {
  const b = req.body || {};
  const id = String(b.id || `res-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`).trim();
  const studentName = String(b.studentName || '').trim();
  const token = String(b.token || '').trim().toUpperCase();
  if (!studentName || !token) {
    return res.status(400).json({ success: false, message: 'Nama siswa dan token ujian wajib disertakan.' });
  }

  const teacherCtx = await resolveOptionalTeacherOrFirebaseContext(req);
  const cleanNisn = String(b.nisn || '-').trim().toLowerCase();
  if (!teacherCtx) {
    const rawStudentToken = extractStudentSessionToken(req);
    const studentSession = await verifyStudentExamSessionToken(rawStudentToken);
    if (!studentSession || (studentSession.token !== token && studentSession.token !== '*')) {
      return res.status(401).json({
        success: false,
        message: 'Sesi ujian siswa tidak valid atau tidak terotorisasi untuk mengirim nilai.',
      });
    }
    if (
      studentSession.nisn &&
      studentSession.nisn !== '-' &&
      cleanNisn &&
      cleanNisn !== '-' &&
      studentSession.nisn !== cleanNisn
    ) {
      return res.status(403).json({
        success: false,
        message: 'NISN hasil ujian tidak cocok dengan sesi ujian siswa.',
      });
    }
    const targetRoom = rooms[token];
    if (!targetRoom || targetRoom.isActive === false) {
      return res.status(403).json({
        success: false,
        message: 'Ruang ujian tidak ditemukan atau sudah tidak aktif.',
      });
    }
    const resultKey = makeSubmittedResultKey(token, b.nisn, studentName);
    const alreadyInBuffer = pendingExamResults.some((r) => {
      if (r.token.toUpperCase() !== token) return false;
      if (cleanNisn && cleanNisn !== '-') return r.nisn.trim().toLowerCase() === cleanNisn;
      return r.studentName.trim().toLowerCase() === studentName.toLowerCase();
    });
    if (alreadyInBuffer || submittedResultKeys.has(resultKey)) {
      return res.status(409).json({
        success: false,
        alreadySubmitted: true,
        message: 'Nilai untuk sesi ujian ini sudah dikirim dan dikunci.',
      });
    }
  }

  const rawMaxScore = Number(b.maxScore);
  const maxScore = Number.isFinite(rawMaxScore) ? Math.min(10000, Math.max(1, rawMaxScore)) : 100;
  const rawScore = Number(b.score);
  const score = Number.isFinite(rawScore) ? Math.min(maxScore, Math.max(0, rawScore)) : 0;
  const percentage = Math.min(100, Math.max(0, Math.round((score / maxScore) * 100)));

  const roomParticipant = Object.values(rooms[token]?.participants || {}).find((p) => {
    if (cleanNisn && cleanNisn !== '-' && String(p.nisn || '').trim().toLowerCase() === cleanNisn) {
      return true;
    }
    return String(p.name || '').trim().toLowerCase() === studentName.toLowerCase();
  });
  const clientViolations = Math.max(0, Math.min(100, Math.round(Number(b.violations) || 0)));
  const resolvedViolations = Math.max(clientViolations, roomParticipant?.violationsCount || 0);

  const item: BufferedExamResultItem = {
    id,
    studentName: studentName.slice(0, 120),
    nisn: String(b.nisn || '-').trim().slice(0, 40) || '-',
    kelas: String(b.kelas || '-').trim().slice(0, 40) || '-',
    token: token.slice(0, 40),
    score,
    maxScore,
    percentage,
    statusKetuntasan: b.statusKetuntasan === 'Tuntas' ? 'Tuntas' : 'Belum Tuntas',
    submittedAt: String(b.submittedAt || new Date().toISOString()).slice(0, 80),
    violations: resolvedViolations,
    ...(b.absen ? { absen: String(b.absen).trim().slice(0, 30) } : {}),
    ...(b.email ? { email: String(b.email).trim().slice(0, 160) } : {}),
    ...(b.formId ? { formId: String(b.formId).trim().slice(0, 160) } : {}),
    ...(b.formTitle ? { formTitle: String(b.formTitle).trim().slice(0, 180) } : {}),
    ...(Number.isFinite(Number(b.submittedTimestamp))
      ? { submittedTimestamp: Math.round(Number(b.submittedTimestamp)) }
      : { submittedTimestamp: Date.now() }),
  };

  submittedResultKeys.set(makeSubmittedResultKey(token, item.nisn, item.studentName), Date.now());
  pendingExamResults = [item, ...pendingExamResults.filter((r) => r.id !== item.id)].slice(0, 1000);
  persistPendingExamResultsNow();
  return res.json({ success: true, result: item });
});

app.get(
  '/api/exam-results',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const filtered =
      ctx.isPrimaryAdmin || ctx.canonicalRole === 'Admin Sekolah'
        ? pendingExamResults
        : pendingExamResults.filter((r) => {
            const room = rooms[String(r.token || '').trim().toUpperCase()];
            return !room || canAccessRoom(ctx, room);
          });
    return res.json({ success: true, results: filtered });
  }
);

app.post(
  '/api/exam-results/ack',
  requireAuth,
  requireCanonicalRole('Primary Admin', 'Admin Sekolah', 'Guru Mapel'),
  (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (ids.length === 0) {
      return res.json({ success: true, remaining: pendingExamResults.length });
    }
    const idSet = new Set(ids);
    const before = pendingExamResults.length;
    pendingExamResults = pendingExamResults.filter((r) => {
      if (!idSet.has(r.id)) return true;
      if (ctx.isPrimaryAdmin || ctx.canonicalRole === 'Admin Sekolah') return false;
      const room = rooms[String(r.token || '').trim().toUpperCase()];
      if (room && !canAccessRoom(ctx, room)) return true;
      return false;
    });
    if (pendingExamResults.length !== before) {
      persistPendingExamResultsNow();
    }
    return res.json({ success: true, remaining: pendingExamResults.length });
  }
);

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    status: 'healthy',
    timestamp: Date.now(),
    runtimeMode: startupSecretStatus.mode,
    secretConfiguredFromEnv: !startupSecretStatus.ephemeral,
    secretSource: startupSecretStatus.secretSource,
    hasPreviousSecret: Boolean(String(process.env.JWT_SECRET_PREVIOUS || '').trim()),
  });
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception (kept server alive):', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection (kept server alive):', reason);
});

process.once('SIGINT', () => {
  flushPendingAsyncWritesSync();
  process.exit(0);
});

process.once('SIGTERM', () => {
  flushPendingAsyncWritesSync();
  process.exit(0);
});

// Ensure unmatched /api/* routes ALWAYS return JSON instead of SPA <!doctype html>
app.use('/api', (_req: Request, res: Response) => {
  return res.status(404).json({
    success: false,
    message: 'Endpoint API tidak ditemukan.',
  });
});

// Setup Vite dev server or static serve
async function startServer() {
  initializeStartupSecrets();
  const httpServer = http.createServer(app);
  let viteReady = process.env.NODE_ENV === 'production';
  let viteMiddleware: express.RequestHandler | null = null;

  if (process.env.NODE_ENV !== 'production') {
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/')) {
        return next();
      }
      if (viteReady && viteMiddleware) {
        return viteMiddleware(req, res, next);
      }
      res
        .status(200)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .send(
          '<!doctype html><html lang="id" class="dark"><head><meta charset="UTF-8"><meta http-equiv="refresh" content="2"><title>Memuat Soalpintar.ai...</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#020617;color:#e2e8f0;font-family:sans-serif"><div>Memuat server aplikasi...</div></body></html>'
        );
    });
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  // Global Express error middleware so unexpected route errors never crash or return HTML for APIs
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled Express route error:', err);
    if (!res.headersSent) {
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : 500;
      res.status(status).json({
        success: false,
        message: 'Terjadi kesalahan internal pada server.',
      });
    }
  });

  await seedInitialAdmin();

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(PORT, '0.0.0.0', () => {
      httpServer.off('error', reject);
      console.log(`🚀 Soalpintar.ai Server running at http://localhost:${PORT}`);
      resolve();
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: hmrDisabled ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    viteMiddleware = vite.middlewares;
    viteReady = true;
  }
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
