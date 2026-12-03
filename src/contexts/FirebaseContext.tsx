import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import {
  User,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  DocumentData,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  Query,
  query,
  QueryDocumentSnapshot,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type WriteBatch,
} from 'firebase/firestore';
import {
  auth,
  authPersistenceReady,
  db,
  googleProvider,
  BOOTSTRAPPED_ADMIN_EMAIL,
  BLUEPRINT_LIMITS,
  OperationType,
  emailToAllowlistId,
  ensureFirebaseLocalPersistence,
  handleFirestoreError,
  isNetworkOrOfflineError,
  sanitizeBlueprintId,
  sanitizeBlueprintToken,
  truncateString,
  verifyFirestoreConnection,
} from '../firebase';
import type {
  ExamParticipantRecord,
  ExamTokenConfig,
  FormItemMeta,
  ManagedTokenEntry,
  QuestionItem,
  QuestionPackage,
  StudentScoreRecord,
  StudentViolationLog,
  TeacherAccount,
} from '../types';
import type { OutboxManualFormEntry } from '../utils/tempSyncOutbox';
import {
  getCloudDocTimestampMs,
  getLocalRecordTimestampMs,
  type CollectionParityCheck,
  type FullLegacyStorageInspection,
  type MigrationVerificationReport,
  type SafeMigrationCollectionStats,
  type SafeMigrationRunReport,
} from '../utils/legacyMigration';

export type CloudSyncState = 'offline' | 'syncing' | 'error' | 'success' | 'connected';

export type FirebaseCanonicalRole = 'Admin Utama' | 'Admin Sekolah' | 'Guru Mapel' | 'Pengawas';

export interface CloudUserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  role: FirebaseCanonicalRole;
  isActive: boolean;
  primaryAdminEmail?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CloudMigrationActivityEntry {
  id: string;
  action: string;
  targetCollection: string;
  details: string;
  createdAt: string;
}

export interface CloudAllowedAccount {
  id: string;
  email: string;
  displayName: string;
  role: 'Guru Mapel' | 'Pengawas' | 'Admin Sekolah';
  isActive: boolean;
  addedByUid: string;
}

export interface CloudSystemSettings {
  primaryAdminEmail: string;
  allowlistEnabled: boolean;
  migrationApproved: boolean;
  schoolName: string;
  updatedByUid?: string;
}

export interface CloudWebAppSettings {
  webAppUrl: string;
  guruName: string;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  customCodeGs: string;
}

export interface CloudRekapFormMetaEntry {
  formId?: string;
  editUrl?: string;
  title?: string;
  lastSyncedAt?: number;
  maxScore?: number;
  shuffleQuestions?: boolean;
  shuffleOptions?: boolean;
  items?: FormItemMeta[];
}

export type CloudRekapMetaMap = Record<string, CloudRekapFormMetaEntry>;

export interface CloudUtsSchedule {
  utsScheduled: boolean;
  utsDate: string;
  utsStudentCount: string;
  utsNotes: string;
}

export interface CloudPrintReportMeta {
  schoolName: string;
  academicYear: string;
  city: string;
  printDate: string;
  principalName: string;
  principalNip: string;
  subjectTeacherName: string;
  subjectTeacherNip: string;
}

export interface CloudAutoArchiveConfig {
  enabled: boolean;
  frequency: 'after_exam' | 'daily' | 'weekly' | 'manual';
  retentionDays: number;
  includePackages: boolean;
  includeParticipants: boolean;
  includeTokens: boolean;
  includeScores: boolean;
  includeViolations: boolean;
  lastArchivedAt?: string;
}

export interface CloudSchoolPreferences {
  dismissedLiveTokens: string[];
  hiddenFormKeys: string[];
  utsSchedule?: CloudUtsSchedule;
  printMeta?: CloudPrintReportMeta;
  autoArchiveConfig?: CloudAutoArchiveConfig;
  driveBackupFolderUrl?: string;
}

export interface CollectionCounters {
  students: number;
  questionBanks: number;
  exams: number;
  examResults: number;
  activityLogs: number;
  manualForms: number;
  violations: number;
  rekapMeta: number;
  teacherAccounts: number;
}

interface FirebaseContextValue {
  user: User | null;
  isAuthReady: boolean;
  isSignedIn: boolean;
  isAllowed: boolean;
  isPrimaryAdmin: boolean;
  firebaseUserRole: FirebaseCanonicalRole | null;
  firebaseUserProfile: CloudUserProfile | null;
  cloudUserProfiles: CloudUserProfile[];
  primaryAdminUid: string | null;
  isOffline: boolean;
  isSigningIn: boolean;
  authError: string | null;
  syncError: string | null;
  systemSettings: CloudSystemSettings | null;
  webAppSettings: CloudWebAppSettings | null;
  allowedAccounts: CloudAllowedAccount[];
  collectionCounts: CollectionCounters;
  cloudStudents: ExamParticipantRecord[];
  cloudQuestionBanks: QuestionPackage[];
  cloudExams: ManagedTokenEntry[];
  cloudExamResults: StudentScoreRecord[];
  cloudManualForms: OutboxManualFormEntry[];
  cloudViolations: StudentViolationLog[];
  cloudRekapMetaMap: CloudRekapMetaMap;
  cloudTeacherAccounts: TeacherAccount[];
  cloudSchoolPreferences: CloudSchoolPreferences | null;
  hasHydratedWebAppSettings: boolean;
  hasHydratedStudents: boolean;
  hasHydratedQuestionBanks: boolean;
  hasHydratedExams: boolean;
  hasHydratedExamResults: boolean;
  hasHydratedManualForms: boolean;
  hasHydratedViolations: boolean;
  hasHydratedRekapMeta: boolean;
  hasHydratedTeacherAccounts: boolean;
  hasHydratedSchoolPreferences: boolean;
  isCloudHydrated: boolean;
  isSyncingToCloud: boolean;
  syncState: CloudSyncState;
  syncStatusLabel: string;
  lastSyncNotice: string | null;
  lastConfirmedSyncAt: string | null;
  cloudMigrationLogs: CloudMigrationActivityEntry[];
  verifyCloudPersistence: () => Promise<boolean>;
  signInWithGoogle: () => Promise<User | null>;
  getLastAuthError: () => string | null;
  signOutFirebase: () => Promise<void>;
  addAllowedAccount: (input: {
    email: string;
    displayName: string;
    role: 'Guru Mapel' | 'Pengawas' | 'Admin Sekolah';
  }) => Promise<{ success: boolean; message: string }>;
  toggleAllowedAccount: (
    accountId: string,
    isActive: boolean
  ) => Promise<{ success: boolean; message: string }>;
  removeAllowedAccount: (accountId: string) => Promise<{ success: boolean; message: string }>;
  updateUserProfileAccess: (
    targetUid: string,
    updates: { role?: 'Guru Mapel' | 'Pengawas' | 'Admin Sekolah'; isActive?: boolean }
  ) => Promise<{ success: boolean; message: string }>;
  updatePrimaryAdminSettings: (input: {
    primaryAdminEmail: string;
    schoolName: string;
    allowlistEnabled: boolean;
  }) => Promise<{ success: boolean; message: string }>;
  syncWebAppSettingsToCloud: (
    input: CloudWebAppSettings
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncStudentToCloud: (
    student: ExamParticipantRecord
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncStudentsBatchToCloud: (
    students: ExamParticipantRecord[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteStudentFromCloud: (
    studentId: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearStudentsInCloud: (
    ids?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  syncQuestionBankToCloud: (
    pkg: QuestionPackage
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncQuestionBanksBatchToCloud: (
    pkgs: QuestionPackage[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteQuestionBankFromCloud: (
    bankId: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearQuestionBanksInCloud: (
    ids?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  syncExamToCloud: (
    entry: ManagedTokenEntry
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncExamsBatchToCloud: (
    entries: ManagedTokenEntry[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteExamFromCloud: (
    token: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearExamsInCloud: (
    tokens?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  syncExamResultToCloud: (
    record: StudentScoreRecord,
    fallbackExam?: ManagedTokenEntry | ExamTokenConfig
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncExamResultsBatchToCloud: (
    records: StudentScoreRecord[],
    fallbackExam?: ManagedTokenEntry | ExamTokenConfig
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteExamResultFromCloud: (
    resultId: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearExamResultsInCloud: (
    ids?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  syncManualFormToCloud: (
    form: OutboxManualFormEntry
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncManualFormsBatchToCloud: (
    forms: OutboxManualFormEntry[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteManualFormFromCloud: (
    formId: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearManualFormsInCloud: (
    ids?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  syncViolationToCloud: (
    log: StudentViolationLog
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncViolationsBatchToCloud: (
    logs: StudentViolationLog[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteViolationFromCloud: (
    violationId: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearViolationsInCloud: (
    ids?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  upsertRekapMetaToCloud: (
    metaKey: string,
    meta: CloudRekapFormMetaEntry
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  deleteRekapMetaFromCloud: (
    metaKey: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  clearRekapMetaInCloud: (
    keys?: string[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  syncTeacherAccountToCloud: (
    teacher: TeacherAccount
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncTeacherAccountsBatchToCloud: (
    teachers: TeacherAccount[]
  ) => Promise<{ success: boolean; skipped?: boolean; count: number; message: string }>;
  deleteTeacherAccountFromCloud: (
    teacherId: string
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  syncSchoolPreferencesToCloud: (
    updates: Partial<CloudSchoolPreferences>
  ) => Promise<{ success: boolean; skipped?: boolean; message: string }>;
  migrateLegacyDataToCloud: (payload: {
    participants: ExamParticipantRecord[];
    packages: QuestionPackage[];
    tokens: ManagedTokenEntry[];
    scores: StudentScoreRecord[];
    manualForms?: OutboxManualFormEntry[];
    violations?: StudentViolationLog[];
    fallbackExamConfig?: ExamTokenConfig;
  }) => Promise<{
    success: boolean;
    verified?: boolean;
    summary: { students: number; questionBanks: number; exams: number; examResults: number };
    message: string;
  }>;
  runSafeLegacyMigration: (
    inspection: FullLegacyStorageInspection,
    options: {
      adminApproved: boolean;
      backupConfirmed: boolean;
      backupFileName?: string;
      fallbackExamConfig?: ExamTokenConfig;
    }
  ) => Promise<SafeMigrationRunReport>;
  verifyLegacyMigrationOnServer: (
    inspection: FullLegacyStorageInspection
  ) => Promise<MigrationVerificationReport>;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

export function useFirebase(): FirebaseContextValue {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error('useFirebase must be used inside FirebaseProvider');
  }
  return ctx;
}

function timestampToIso(ts: unknown, fallback = ''): string {
  if (ts instanceof Timestamp) {
    return ts.toDate().toISOString();
  }
  if (ts && typeof (ts as { toDate?: () => Date }).toDate === 'function') {
    try {
      return (ts as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return fallback;
    }
  }
  if (typeof ts === 'string' && ts.trim()) return ts;
  return fallback;
}

function timestampToMillis(ts: unknown, fallback = Date.now()): number {
  if (ts instanceof Timestamp) {
    return ts.toMillis();
  }
  if (ts && typeof (ts as { toMillis?: () => number }).toMillis === 'function') {
    try {
      return (ts as { toMillis: () => number }).toMillis();
    } catch {
      return fallback;
    }
  }
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function normalizeEmailList(emails: Array<string | undefined | null>): string[] {
  const set = new Set<string>();
  for (const raw of emails) {
    const clean = String(raw || '').trim().toLowerCase();
    if (clean && clean.includes('@') && clean.length <= BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH) {
      set.add(clean);
    }
    if (set.size >= 100) break;
  }
  return Array.from(set).sort();
}

function arraysEqual(a: unknown, b: string[]): boolean {
  if (!Array.isArray(a)) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) {
    if (String(a[i] || '').toLowerCase() !== b[i]) return false;
  }
  return true;
}

function normalizeFirebaseRole(rawRole: unknown): FirebaseCanonicalRole | null {
  const s = String(rawRole || '').trim().toLowerCase();
  if (!s) return null;
  if (s === 'admin utama') return 'Admin Utama';
  if (s === 'admin' || s === 'admin sekolah') return 'Admin Sekolah';
  if (s === 'pengawas') return 'Pengawas';
  if (s === 'guru' || s === 'guru mapel') return 'Guru Mapel';
  return null;
}

function mapUserProfileDoc(docId: string, data: Record<string, any>): CloudUserProfile | null {
  const normalizedRole = normalizeFirebaseRole(data.role);
  if (!normalizedRole) return null;
  return {
    uid: String(data.uid || docId),
    email: String(data.email || '').trim().toLowerCase(),
    displayName: String(data.displayName || ''),
    photoURL: String(data.photoURL || ''),
    role: normalizedRole,
    isActive: data.isActive === true,
    ...(data.primaryAdminEmail ? { primaryAdminEmail: String(data.primaryAdminEmail).toLowerCase() } : {}),
    createdAt: timestampToIso(data.createdAt, new Date().toISOString()),
    updatedAt: timestampToIso(data.updatedAt, new Date().toISOString()),
  };
}

function mapStudentDoc(docId: string, data: Record<string, any>): ExamParticipantRecord {
  const cleanCode = String(data.accessCode ?? '').replace(/\D/g, '');
  const cleanRuang = String(data.ruang || '').trim();
  const cleanSesi = String(data.sesi || '').trim();
  return {
    id: String(data.id || docId),
    name: String(data.name || 'Siswa').trim(),
    nisn: String(data.nisn || '-').trim() || '-',
    absen: data.absen ? String(data.absen).trim() : '',
    kelas: String(data.kelas || '-').trim() || '-',
    ruang: cleanRuang,
    sesi: cleanSesi,
    roomNumber: [cleanRuang, cleanSesi].filter(Boolean).join(' / '),
    email: data.email ? String(data.email).trim() : '',
    gender: data.gender === 'L' || data.gender === 'P' ? data.gender : '',
    status: data.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
    accessCode: /^\d{7}$/.test(cleanCode) ? cleanCode : '',
    createdAt: timestampToIso(data.createdAt, new Date().toISOString()),
    source: data.source === 'excel' ? 'excel' : 'manual',
  };
}

function buildQuestionBankPayload(pkg: QuestionPackage) {
  const mappedSummary = Array.isArray(pkg.questions)
    ? pkg.questions.slice(0, BLUEPRINT_LIMITS.MAX_QUESTIONS_LIST).map((q, idx) => {
        const validType =
          q.type === 'pgk_mcma' ||
          q.type === 'pgk_kategori' ||
          q.type === 'isian' ||
          q.type === 'uraian'
            ? q.type
            : 'pilihan_ganda';
        return {
          id: sanitizeBlueprintId(q.id || `q_${idx + 1}`, `q_${idx + 1}`),
          number: Math.min(500, Math.max(1, Math.round(Number(q.number) || idx + 1))),
          type: validType,
          question: truncateString(q.question || '', BLUEPRINT_LIMITS.MAX_QUESTION_TEXT_LENGTH, ''),
          correctAnswer: truncateString(
            typeof q.correctAnswer === 'string'
              ? q.correctAnswer
              : q.correctAnswer != null
              ? JSON.stringify(q.correctAnswer)
              : '',
            BLUEPRINT_LIMITS.MAX_ANSWER_TEXT_LENGTH,
            ''
          ),
          points: Math.min(1000, Math.max(0, Number(q.points) || 0)),
        };
      })
    : [];

  const optionCount = Number(pkg.optionCount);
  const contentFields: Record<string, any> = {
    title: truncateString(pkg.title, BLUEPRINT_LIMITS.MAX_TITLE_LENGTH, 'Paket Soal'),
    subject: truncateString(pkg.subject, BLUEPRINT_LIMITS.MAX_SUBJECT_LENGTH, 'Umum'),
    grade: truncateString(pkg.grade, BLUEPRINT_LIMITS.MAX_GRADE_LENGTH, 'SMP'),
    topic: truncateString(pkg.topic || '', BLUEPRINT_LIMITS.MAX_TOPIC_LENGTH, ''),
    questionCount: Math.min(
      500,
      Math.max(0, Number(pkg.questions?.length ?? mappedSummary.length) || 0)
    ),
    questions: mappedSummary,
    googleFormUrl: truncateString(pkg.googleFormUrl || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
    googleFormEditUrl: truncateString(pkg.googleFormEditUrl || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
    driveFolderUrl: truncateString(pkg.driveFolderUrl || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
    formId: truncateString(pkg.formId || '', 160, ''),
    batchCode: truncateString(pkg.batchCode || '', 60, ''),
  };
  if (Number.isFinite(optionCount) && optionCount >= 2 && optionCount <= 6) {
    contentFields.optionCount = Math.round(optionCount);
  }
  return { contentFields, mappedSummary };
}

function buildQuestionItemPayload(q: QuestionItem, idx: number, ownerId: string) {
  const safeItemId = sanitizeBlueprintId(q.id || `q_${idx + 1}`, `q_${idx + 1}`);
  const validType =
    q.type === 'pgk_mcma' ||
    q.type === 'pgk_kategori' ||
    q.type === 'isian' ||
    q.type === 'uraian'
      ? q.type
      : 'pilihan_ganda';
  const options = Array.isArray(q.options)
    ? q.options.slice(0, 6).map((opt, optIdx) => ({
        key: truncateString(opt?.key || String.fromCharCode(65 + optIdx), 8, String.fromCharCode(65 + optIdx)),
        text: truncateString(opt?.text || '', 2000, ''),
      }))
    : [];
  const categoryLabels = Array.isArray(q.categoryLabels)
    ? q.categoryLabels.slice(0, 6).map((c) => truncateString(c, 100, '')).filter(Boolean)
    : [];
  const statements = Array.isArray(q.statements)
    ? q.statements.slice(0, 20).map((st, sIdx) => ({
        id: sanitizeBlueprintId(st?.id || `st_${idx + 1}_${sIdx + 1}`, `st_${sIdx + 1}`),
        text: truncateString(st?.text || '', 1000, ''),
        correctCategory: truncateString(st?.correctCategory || '', 100, ''),
      }))
    : [];

  return {
    safeItemId,
    payloadCore: {
      number: Math.min(500, Math.max(1, Math.round(Number(q.number) || idx + 1))),
      type: validType,
      stimulus: truncateString(q.stimulus || '', 4000, ''),
      question: truncateString(q.question || '', 4000, ''),
      options,
      categoryLabels,
      statements,
      correctAnswer: truncateString(
        typeof q.correctAnswer === 'string'
          ? q.correctAnswer
          : q.correctAnswer != null
          ? JSON.stringify(q.correctAnswer)
          : '',
        BLUEPRINT_LIMITS.MAX_ANSWER_TEXT_LENGTH,
        ''
      ),
      explanation: truncateString(q.explanation || '', 4000, ''),
      cognitiveLevel: truncateString(q.cognitiveLevel || 'C2', 32, 'C2'),
      points: Math.min(1000, Math.max(0, Number(q.points) || 0)),
    },
    ownerId,
  };
}

function buildStudentPayloadCore(student: ExamParticipantRecord) {
  const cleanCode = String(student.accessCode ?? '').replace(/\D/g, '');
  return {
    name: truncateString(student.name, BLUEPRINT_LIMITS.MAX_STUDENT_NAME_LENGTH, 'Siswa'),
    nisn: truncateString(student.nisn, BLUEPRINT_LIMITS.MAX_NISN_LENGTH, '-'),
    kelas: truncateString(student.kelas, BLUEPRINT_LIMITS.MAX_KELAS_LENGTH, '-'),
    ruang: truncateString(
      student.ruang || student.roomNumber || '',
      BLUEPRINT_LIMITS.MAX_SHORT_TEXT_LENGTH,
      ''
    ),
    sesi: truncateString(student.sesi || '', BLUEPRINT_LIMITS.MAX_SHORT_TEXT_LENGTH, ''),
    status: student.status === 'Nonaktif' ? ('Nonaktif' as const) : ('Aktif' as const),
    absen: truncateString(student.absen || '', 30, ''),
    email: truncateString(student.email || '', 160, ''),
    gender: student.gender === 'L' || student.gender === 'P' ? student.gender : '',
    accessCode: /^\d{7}$/.test(cleanCode) ? cleanCode : '',
    source: student.source === 'excel' ? ('excel' as const) : ('manual' as const),
  };
}

export const FirebaseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [isAllowed, setIsAllowed] = useState(false);
  const [isPrimaryAdmin, setIsPrimaryAdmin] = useState(false);
  const [firebaseUserRole, setFirebaseUserRole] = useState<FirebaseCanonicalRole | null>(null);
  const [firebaseUserProfile, setFirebaseUserProfile] = useState<CloudUserProfile | null>(null);
  const [cloudUserProfiles, setCloudUserProfiles] = useState<CloudUserProfile[]>([]);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [systemSettings, setSystemSettings] = useState<CloudSystemSettings | null>(null);
  const [webAppSettings, setWebAppSettings] = useState<CloudWebAppSettings | null>(null);
  const [allowedAccounts, setAllowedAccounts] = useState<CloudAllowedAccount[]>([]);
  const [collectionCounts, setCollectionCounts] = useState<CollectionCounters>({
    students: 0,
    questionBanks: 0,
    exams: 0,
    examResults: 0,
    activityLogs: 0,
    manualForms: 0,
    violations: 0,
    rekapMeta: 0,
    teacherAccounts: 0,
  });

  const [cloudStudents, setCloudStudents] = useState<ExamParticipantRecord[]>([]);
  const [cloudQuestionBanks, setCloudQuestionBanks] = useState<QuestionPackage[]>([]);
  const [cloudExams, setCloudExams] = useState<ManagedTokenEntry[]>([]);
  const [cloudExamResults, setCloudExamResults] = useState<StudentScoreRecord[]>([]);
  const [cloudManualForms, setCloudManualForms] = useState<OutboxManualFormEntry[]>([]);
  const [cloudViolations, setCloudViolations] = useState<StudentViolationLog[]>([]);
  const [cloudRekapMetaMap, setCloudRekapMetaMap] = useState<CloudRekapMetaMap>({});
  const [cloudTeacherAccounts, setCloudTeacherAccounts] = useState<TeacherAccount[]>([]);
  const [cloudSchoolPreferences, setCloudSchoolPreferences] = useState<CloudSchoolPreferences | null>(null);

  const [hasHydratedWebAppSettings, setHasHydratedWebAppSettings] = useState(false);
  const [hasHydratedStudents, setHasHydratedStudents] = useState(false);
  const [hasHydratedQuestionBanks, setHasHydratedQuestionBanks] = useState(false);
  const [hasHydratedExams, setHasHydratedExams] = useState(false);
  const [hasHydratedExamResults, setHasHydratedExamResults] = useState(false);
  const [hasHydratedManualForms, setHasHydratedManualForms] = useState(false);
  const [hasHydratedViolations, setHasHydratedViolations] = useState(false);
  const [hasHydratedRekapMeta, setHasHydratedRekapMeta] = useState(false);
  const [hasHydratedTeacherAccounts, setHasHydratedTeacherAccounts] = useState(false);
  const [hasHydratedSchoolPreferences, setHasHydratedSchoolPreferences] = useState(false);

  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  );
  const [pendingOpsCount, setPendingOpsCount] = useState(0);
  const [lastSyncNotice, setLastSyncNotice] = useState<string | null>(null);
  const [lastConfirmedSyncAt, setLastConfirmedSyncAt] = useState<string | null>(null);
  const [cloudMigrationLogs, setCloudMigrationLogs] = useState<CloudMigrationActivityEntry[]>([]);

  const isOfflineRef = useRef<boolean>(isOffline);
  isOfflineRef.current = isOffline;
  const bankItemsRefreshSeq = useRef(0);
  const backfillDoneSigRef = useRef<string>('');
  const allowlistSyncSigRef = useRef<string>('');
  const lastAuthErrorRef = useRef<string | null>(null);

  const markCloudReachable = useCallback(() => {
    isOfflineRef.current = false;
    setIsOffline(false);
    setSyncError((prev) => {
      if (!prev) return prev;
      const lower = prev.toLowerCase();
      if (
        lower.includes('offline') ||
        lower.includes('unavailable') ||
        lower.includes('network')
      ) {
        return null;
      }
      return prev;
    });
  }, []);

  const recordConfirmedSyncSuccess = useCallback((notice: string) => {
    const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (browserOffline || isOfflineRef.current) {
      setIsOffline(true);
      return;
    }
    markCloudReachable();
    setSyncError(null);
    setLastSyncNotice(notice);
    setLastConfirmedSyncAt(new Date().toISOString());
  }, [markCloudReachable]);

  const beginSync = useCallback(() => {
    setSyncError(null);
    setPendingOpsCount((c) => c + 1);
  }, []);
  const endSync = useCallback(() => setPendingOpsCount((c) => Math.max(0, c - 1)), []);

  const commitBatchChunks = useCallback(
    async (ops: Array<(batch: WriteBatch) => void>, chunkSize = 380): Promise<void> => {
      for (let i = 0; i < ops.length; i += chunkSize) {
        const chunk = ops.slice(i, i + chunkSize);
        const batch = writeBatch(db);
        for (const applyOp of chunk) {
          applyOp(batch);
        }
        await batch.commit();
      }
    },
    []
  );

  const reportNonFatalSyncError = useCallback(
    (err: unknown, operationType: OperationType, path: string | null) => {
      if (isNetworkOrOfflineError(err)) {
        isOfflineRef.current = true;
        setIsOffline(true);
      }
      try {
        handleFirestoreError(err, operationType, path);
      } catch (wrapped) {
        setSyncError(wrapped instanceof Error ? wrapped.message : String(wrapped));
      }
    },
    []
  );

  const verifyCloudPersistence = useCallback(async (): Promise<boolean> => {
    const status = await verifyFirestoreConnection();
    isOfflineRef.current = !status.online;
    setIsOffline(!status.online);
    if (status.online) {
      markCloudReachable();
    }
    return status.online;
  }, [markCloudReachable]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => {
      void verifyCloudPersistence();
    };
    const handleOffline = () => {
      setIsOffline(true);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [verifyCloudPersistence]);

  const getOperationalSharedFields = useCallback((): {
    primaryAdminEmail: string;
    sharedEmails: string[];
  } => {
    const primaryAdminEmail = truncateString(
      (systemSettings?.primaryAdminEmail || BOOTSTRAPPED_ADMIN_EMAIL).toLowerCase(),
      BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH,
      BOOTSTRAPPED_ADMIN_EMAIL
    ).toLowerCase();
    const sharedEmails = normalizeEmailList([
      BOOTSTRAPPED_ADMIN_EMAIL,
      primaryAdminEmail,
      user?.email,
      ...allowedAccounts.filter((a) => a.isActive).map((a) => a.email),
    ]);
    return { primaryAdminEmail, sharedEmails };
  }, [systemSettings?.primaryAdminEmail, user?.email, allowedAccounts]);

  const getTeacherAdminSharedFields = useCallback((): {
    primaryAdminEmail: string;
    sharedEmails: string[];
  } => {
    const primaryAdminEmail = truncateString(
      (systemSettings?.primaryAdminEmail || BOOTSTRAPPED_ADMIN_EMAIL).toLowerCase(),
      BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH,
      BOOTSTRAPPED_ADMIN_EMAIL
    ).toLowerCase();
    const includeCurrentUser = firebaseUserRole !== 'Pengawas';
    const sharedEmails = normalizeEmailList([
      BOOTSTRAPPED_ADMIN_EMAIL,
      primaryAdminEmail,
      ...(includeCurrentUser ? [user?.email] : []),
      ...allowedAccounts
        .filter((a) => a.isActive && a.role !== 'Pengawas')
        .map((a) => a.email),
    ]);
    return { primaryAdminEmail, sharedEmails };
  }, [systemSettings?.primaryAdminEmail, user?.email, firebaseUserRole, allowedAccounts]);

  const getAdminOnlySharedFields = useCallback((): {
    primaryAdminEmail: string;
    sharedEmails: string[];
  } => {
    const primaryAdminEmail = truncateString(
      (systemSettings?.primaryAdminEmail || BOOTSTRAPPED_ADMIN_EMAIL).toLowerCase(),
      BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH,
      BOOTSTRAPPED_ADMIN_EMAIL
    ).toLowerCase();
    const includeCurrentUser =
      isPrimaryAdmin ||
      firebaseUserRole === 'Admin Utama' ||
      firebaseUserRole === 'Admin Sekolah';
    const sharedEmails = normalizeEmailList([
      BOOTSTRAPPED_ADMIN_EMAIL,
      primaryAdminEmail,
      ...(includeCurrentUser ? [user?.email] : []),
      ...allowedAccounts
        .filter((a) => a.isActive && a.role === 'Admin Sekolah')
        .map((a) => a.email),
    ]);
    return { primaryAdminEmail, sharedEmails };
  }, [systemSettings?.primaryAdminEmail, user?.email, isPrimaryAdmin, firebaseUserRole, allowedAccounts]);

  const getSharedScopeFields = getOperationalSharedFields;

  const writeActivityLog = useCallback(
    async (
      uid: string,
      action: string,
      targetCollection: string,
      targetId: string,
      details: string
    ) => {
      const logId = sanitizeBlueprintId(
        `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        'log'
      );
      const path = `activityLogs/${logId}`;
      const primaryEmail = truncateString(
        (systemSettings?.primaryAdminEmail || BOOTSTRAPPED_ADMIN_EMAIL).toLowerCase(),
        BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH,
        BOOTSTRAPPED_ADMIN_EMAIL
      );
      try {
        await setDoc(doc(db, 'activityLogs', logId), {
          id: logId,
          actorUid: uid,
          ownerId: uid,
          primaryAdminEmail: primaryEmail,
          action: truncateString(action, BLUEPRINT_LIMITS.MAX_LOG_ACTION_LENGTH, 'EVENT'),
          targetCollection: truncateString(
            targetCollection,
            BLUEPRINT_LIMITS.MAX_LOG_COLLECTION_LENGTH,
            'system'
          ),
          targetId: truncateString(targetId, BLUEPRINT_LIMITS.MAX_ID_LENGTH, ''),
          details: truncateString(details, BLUEPRINT_LIMITS.MAX_LOG_DETAILS_LENGTH, ''),
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.CREATE, path);
      }
    },
    [systemSettings?.primaryAdminEmail, reportNonFatalSyncError]
  );

  const formatFirebaseAuthError = useCallback((err: unknown): string => {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return 'Login Google dibatalkan sebelum selesai. Silakan pilih akun Google Anda untuk masuk.';
    }
    if (code === 'auth/popup-blocked') {
      return 'Jendela login Google diblokir oleh browser. Mengalihkan ke halaman login Google...';
    }
    if (code === 'auth/unauthorized-domain') {
      return 'Domain aplikasi belum diizinkan pada Firebase Authentication (Authorized Domains). Hubungi Administrator Utama.';
    }
    if (code === 'auth/network-request-failed') {
      return 'Koneksi internet bermasalah saat menghubungi Google Firebase. Periksa jaringan lalu coba lagi.';
    }
    if (code === 'auth/user-disabled') {
      return 'Akun Google ini dinonaktifkan pada Firebase Authentication. Hubungi Administrator Utama.';
    }
    return err instanceof Error && err.message
      ? err.message
      : 'Gagal masuk dengan Google Firebase.';
  }, []);

  useEffect(() => {
    let mounted = true;
    let unsubscribe = () => {};

    void authPersistenceReady.finally(() => {
      if (!mounted) return;

      void getRedirectResult(auth).catch((err) => {
        if (!mounted) return;
        const msg = formatFirebaseAuthError(err);
        lastAuthErrorRef.current = msg;
        setAuthError(msg);
      });

      unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
        if (!mounted) return;
        setUser(nextUser);

      if (!nextUser || !nextUser.emailVerified || !nextUser.email) {
        setIsAllowed(false);
        setIsPrimaryAdmin(false);
        setFirebaseUserRole(null);
        setFirebaseUserProfile(null);
        setCloudUserProfiles([]);
        setSyncError(null);
        setLastSyncNotice(null);
        setLastConfirmedSyncAt(null);
        setCloudMigrationLogs([]);
        setSystemSettings(null);
        setWebAppSettings(null);
        setAllowedAccounts([]);
        setCloudStudents([]);
        setCloudQuestionBanks([]);
        setCloudExams([]);
        setCloudExamResults([]);
        setCloudManualForms([]);
        setCloudViolations([]);
        setCloudRekapMetaMap({});
        setCloudTeacherAccounts([]);
        setCloudSchoolPreferences(null);
        setHasHydratedWebAppSettings(false);
        setHasHydratedStudents(false);
        setHasHydratedQuestionBanks(false);
        setHasHydratedExams(false);
        setHasHydratedExamResults(false);
        setHasHydratedManualForms(false);
        setHasHydratedViolations(false);
        setHasHydratedRekapMeta(false);
        setHasHydratedTeacherAccounts(false);
        setHasHydratedSchoolPreferences(false);
        setCollectionCounts({
          students: 0,
          questionBanks: 0,
          exams: 0,
          examResults: 0,
          activityLogs: 0,
          manualForms: 0,
          violations: 0,
          rekapMeta: 0,
          teacherAccounts: 0,
        });
        setIsAuthReady(true);
        return;
      }

      const cleanEmail = nextUser.email.trim().toLowerCase();
      const safeUid = sanitizeBlueprintId(nextUser.uid, 'user');

      let adminMatch = false;
      let loadedSettings: CloudSystemSettings | null = null;
      let settingsOffline = false;

      try {
        const settingsRef = doc(db, 'systemSettings', 'primary');
        const settingsSnap = await getDoc(settingsRef);
        if (settingsSnap.exists()) {
          const data = settingsSnap.data();
          const storedAdminUid = data.updatedByUid
            ? sanitizeBlueprintId(String(data.updatedByUid), 'admin')
            : '';
          loadedSettings = {
            primaryAdminEmail: String(data.primaryAdminEmail || '').toLowerCase(),
            allowlistEnabled: Boolean(data.allowlistEnabled),
            migrationApproved: Boolean(data.migrationApproved),
            schoolName: String(data.schoolName || ''),
            ...(storedAdminUid ? { updatedByUid: storedAdminUid } : {}),
          };
          adminMatch =
            loadedSettings.primaryAdminEmail === cleanEmail &&
            (!storedAdminUid || storedAdminUid === safeUid);
        }
      } catch (err) {
        if (isNetworkOrOfflineError(err)) {
          settingsOffline = true;
        }
        // Non-admin or offline -> proceed to allowlist & users/{uid} check
      }

      if (!loadedSettings && cleanEmail === BOOTSTRAPPED_ADMIN_EMAIL) {
        adminMatch = true;
        const settingsPath = 'systemSettings/primary';
        if (settingsOffline) {
          loadedSettings = {
            primaryAdminEmail: BOOTSTRAPPED_ADMIN_EMAIL,
            allowlistEnabled: true,
            migrationApproved: false,
            schoolName: 'SoalPintar.ai School',
            updatedByUid: safeUid,
          };
        } else {
          try {
            const defaultSettings = {
              id: 'primary',
              primaryAdminEmail: BOOTSTRAPPED_ADMIN_EMAIL,
              allowlistEnabled: true,
              migrationApproved: false,
              schoolName: 'SoalPintar.ai School',
              updatedByUid: safeUid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            };
            await setDoc(doc(db, 'systemSettings', 'primary'), defaultSettings);
            loadedSettings = {
              primaryAdminEmail: BOOTSTRAPPED_ADMIN_EMAIL,
              allowlistEnabled: true,
              migrationApproved: false,
              schoolName: 'SoalPintar.ai School',
              updatedByUid: safeUid,
            };
          } catch (err) {
            reportNonFatalSyncError(err, OperationType.CREATE, settingsPath);
            if (isNetworkOrOfflineError(err)) {
              loadedSettings = {
                primaryAdminEmail: BOOTSTRAPPED_ADMIN_EMAIL,
                allowlistEnabled: true,
                migrationApproved: false,
                schoolName: 'SoalPintar.ai School',
                updatedByUid: safeUid,
              };
            } else {
              if (mounted) setIsAuthReady(true);
              return;
            }
          }
        }
      }

      const primaryAdminEmailForScope = (
        loadedSettings?.primaryAdminEmail || BOOTSTRAPPED_ADMIN_EMAIL
      )
        .trim()
        .toLowerCase();

      const userRef = doc(db, 'users', safeUid);
      let existingUserSnap: Awaited<ReturnType<typeof getDoc>> | null = null;
      let userDocRole: FirebaseCanonicalRole | null = null;
      let userDocDisabled = false;
      let userDocMissingRole = false;
      let userReadTransientError = false;

      try {
        existingUserSnap = await getDoc(userRef);
        if (existingUserSnap.exists()) {
          const uData = existingUserSnap.data() as Record<string, any>;
          if (uData.isActive !== true) {
            userDocDisabled = true;
          }
          userDocRole = normalizeFirebaseRole(uData.role);
          if (!userDocRole) {
            userDocMissingRole = true;
          }
        }
      } catch (err) {
        existingUserSnap = null;
        if (isNetworkOrOfflineError(err)) {
          userReadTransientError = true;
        }
      }

      let resolvedRole: FirebaseCanonicalRole | null = adminMatch ? 'Admin Utama' : null;
      let rejectionReason = '';
      let allowReadTransientError = false;

      if (!adminMatch) {
        if (userDocDisabled) {
          rejectionReason = `Akses ditolak: akun ${cleanEmail} saat ini dinonaktifkan (isActive = false). Hubungi Administrator Utama.`;
        } else if (userDocMissingRole) {
          rejectionReason = `Akses ditolak: akun ${cleanEmail} tidak memiliki peran (role) yang valid. Hubungi Administrator Utama.`;
        } else {
          const allowId = emailToAllowlistId(cleanEmail);
          const allowPath = `allowedAccounts/${allowId}`;
          let allowSnapExists = false;
          let allowSnapDisabled = false;
          let allowDocRole: FirebaseCanonicalRole | null = null;
          try {
            const allowSnap = await getDoc(doc(db, 'allowedAccounts', allowId));
            if (allowSnap.exists()) {
              allowSnapExists = true;
              const aData = allowSnap.data();
              if (aData?.isActive !== true) {
                allowSnapDisabled = true;
              } else {
                allowDocRole = normalizeFirebaseRole(aData?.role);
              }
            }
          } catch (err) {
            if (isNetworkOrOfflineError(err)) {
              allowReadTransientError = true;
            }
            const msg = err instanceof Error ? err.message : String(err);
            if (!msg.toLowerCase().includes('permission')) {
              reportNonFatalSyncError(err, OperationType.GET, allowPath);
            }
          }

          if (allowSnapDisabled) {
            rejectionReason = `Akses ditolak: akun Google (${cleanEmail}) dinonaktifkan oleh Administrator Utama.`;
          } else if (allowSnapExists && !allowDocRole) {
            rejectionReason = `Akses ditolak: peran akun (${cleanEmail}) belum ditetapkan dengan benar.`;
          } else {
            resolvedRole = allowDocRole || userDocRole;
            if (!resolvedRole && !userReadTransientError && !allowReadTransientError && !settingsOffline) {
              rejectionReason = `Akses ditolak: akun Google (${cleanEmail}) belum terdaftar atau belum memiliki peran aktif pada daftar izin Administrator Utama.`;
            }
          }
        }
      }

      if (!resolvedRole && !rejectionReason && (userReadTransientError || allowReadTransientError || settingsOffline)) {
        try {
          const idToken = await nextUser.getIdToken();
          if (idToken) {
            const res = await fetch('/api/teachers/firebase-login', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
                'X-Requested-With': 'SoalPintar',
              },
              credentials: 'include',
              body: JSON.stringify({}),
            });
            const data = await res.json().catch(() => null);
            if (res.ok && data?.success && data?.teacher) {
              resolvedRole = normalizeFirebaseRole(data.teacher.role) || 'Guru Mapel';
              setSyncError('Firestore sedang offline; peran terverifikasi melalui server aplikasi.');
            } else if (res.status === 403) {
              rejectionReason =
                data?.message ||
                `Akses ditolak: akun Google (${cleanEmail}) belum diizinkan atau dinonaktifkan.`;
            }
          }
        } catch {
          // Network unreachable: preserve Firebase session rather than wiping it
        }
      }

      if (!resolvedRole) {
        if (rejectionReason) {
          setAuthError(rejectionReason);
          setIsAllowed(false);
          setIsPrimaryAdmin(false);
          setFirebaseUserRole(null);
          setFirebaseUserProfile(null);
          if (mounted) setIsAuthReady(true);
          await signOut(auth);
          return;
        }
        // Transient/offline verification failure: do NOT destroy valid Firebase session
        setSyncError('Koneksi Firestore sedang terputus sementara. Mencoba memulihkan sesi...');
        setIsAllowed(false);
        setIsPrimaryAdmin(false);
        setFirebaseUserRole(null);
        if (mounted) setIsAuthReady(true);
        return;
      }

      setAuthError(null);
      setSyncError(null);
      setIsPrimaryAdmin(adminMatch);
      setFirebaseUserRole(resolvedRole);
      setIsAllowed(true);
      if (loadedSettings) setSystemSettings(loadedSettings);

      const userDocPath = `users/${safeUid}`;
      const privateDocPath = `users/${safeUid}/private/info`;
      const safeDisplayName = truncateString(
        nextUser.displayName || cleanEmail.split('@')[0] || 'Guru',
        BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LENGTH,
        'Guru'
      );
      const safePhotoUrl = truncateString(
        nextUser.photoURL || '',
        BLUEPRINT_LIMITS.MAX_PHOTO_URL_LENGTH
      );

      try {
        if (!existingUserSnap || !existingUserSnap.exists()) {
          await setDoc(userRef, {
            uid: safeUid,
            email: truncateString(cleanEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH),
            displayName: safeDisplayName,
            photoURL: safePhotoUrl,
            role: resolvedRole,
            isActive: true,
            primaryAdminEmail: primaryAdminEmailForScope,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const existingData = existingUserSnap.data() as Record<string, any>;
          const updatePayload: Record<string, any> = {};
          if (!existingData.email || String(existingData.email).toLowerCase() !== cleanEmail) {
            updatePayload.email = truncateString(cleanEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH);
          }
          if (existingData.primaryAdminEmail !== primaryAdminEmailForScope) {
            updatePayload.primaryAdminEmail = primaryAdminEmailForScope;
          }
          if (!existingData.displayName && safeDisplayName) {
            updatePayload.displayName = safeDisplayName;
          }
          if (safePhotoUrl && existingData.photoURL !== safePhotoUrl) {
            updatePayload.photoURL = safePhotoUrl;
          }
          if (adminMatch) {
            if (existingData.role !== 'Admin Utama') updatePayload.role = 'Admin Utama';
            if (existingData.isActive !== true) updatePayload.isActive = true;
          }
          if (Object.keys(updatePayload).length > 0) {
            updatePayload.updatedAt = serverTimestamp();
            await updateDoc(userRef, updatePayload);
          }
        }
        setFirebaseUserProfile({
          uid: safeUid,
          email: cleanEmail,
          displayName: safeDisplayName,
          photoURL: safePhotoUrl,
          role: resolvedRole,
          isActive: true,
          primaryAdminEmail: primaryAdminEmailForScope,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, userDocPath);
      }

      try {
        const privRef = doc(db, 'users', safeUid, 'private', 'info');
        const existingPriv = await getDoc(privRef);
        if (!existingPriv.exists()) {
          await setDoc(privRef, {
            uid: safeUid,
            email: truncateString(cleanEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, privateDocPath);
      }

      if (mounted) setIsAuthReady(true);
      });
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [reportNonFatalSyncError, formatFirebaseAuthError]);

  // Attach real-time onSnapshot listeners ONLY when auth is ready, verified, allowlisted, and role-scoped
  useEffect(() => {
    if (!isAuthReady || !user || !user.emailVerified || !isAllowed || !firebaseUserRole) {
      return;
    }

    const cleanEmail = (user.email || '').trim().toLowerCase();
    const safeUid = sanitizeBlueprintId(user.uid, 'user');
    const canListAllSchoolDocs = isPrimaryAdmin && cleanEmail === BOOTSTRAPPED_ADMIN_EMAIL;
    const isAdminRole =
      isPrimaryAdmin || firebaseUserRole === 'Admin Utama' || firebaseUserRole === 'Admin Sekolah';
    const isGuruRole = firebaseUserRole === 'Guru Mapel';
    const isPengawasRole = firebaseUserRole === 'Pengawas';
    const isAdminOrGuruRole = isAdminRole || isGuruRole;
    const isAdminOrPengawasRole = isAdminRole || isPengawasRole;

    const unsubscribers: Array<() => void> = [];

    // 0. Real-time own profile listener (`users/{uid}`) for immediate revocation / role updates
    unsubscribers.push(
      onSnapshot(
        doc(db, 'users', safeUid),
        (snap) => {
          if (!snap.exists()) return;
          const parsed = mapUserProfileDoc(snap.id, snap.data() as Record<string, any>);
          if (parsed) {
            setFirebaseUserProfile(parsed);
            if (!isPrimaryAdmin) {
              if (!parsed.isActive) {
                setAuthError(
                  `Sesi diakhiri: akun ${cleanEmail} dinonaktifkan oleh Administrator Utama.`
                );
                setIsAllowed(false);
                setFirebaseUserRole(null);
                void signOut(auth);
                return;
              }
              setFirebaseUserRole(parsed.role);
            }
          } else if (!isPrimaryAdmin) {
            setAuthError(`Sesi diakhiri: peran akun ${cleanEmail} tidak valid.`);
            setIsAllowed(false);
            setFirebaseUserRole(null);
            void signOut(auth);
          }
        },
        (err) => {
          reportNonFatalSyncError(err, OperationType.GET, `users/${safeUid}`);
        }
      )
    );

    if (!isPrimaryAdmin) {
      const ownAllowId = emailToAllowlistId(cleanEmail);
      unsubscribers.push(
        onSnapshot(
          doc(db, 'allowedAccounts', ownAllowId),
          (snap) => {
            if (!snap.exists()) {
              setAuthError(`Akses dicabut: akun ${cleanEmail} dihapus dari daftar izin Administrator.`);
              setIsAllowed(false);
              setFirebaseUserRole(null);
              void signOut(auth);
              return;
            }
            const aData = snap.data();
            const nextRole = normalizeFirebaseRole(aData?.role);
            if (aData?.isActive !== true || !nextRole) {
              setAuthError(
                `Akses ditolak: akun ${cleanEmail} dinonaktifkan atau belum memiliki peran aktif.`
              );
              setIsAllowed(false);
              setFirebaseUserRole(null);
              void signOut(auth);
              return;
            }
            setFirebaseUserRole(nextRole);
          },
          () => {
            // Keep active if transient read issue; Firestore rules still protect collections
          }
        )
      );
    }

    const subscribeMergedCollection = (
      colName: string,
      onDocs: (docs: QueryDocumentSnapshot[]) => void,
      onErr?: (err: unknown) => void,
      options?: { maxDocs?: number }
    ) => {
      const maxDocs = options?.maxDocs;
      if (canListAllSchoolDocs) {
        const allQuery = maxDocs
          ? query(collection(db, colName), orderBy('createdAt', 'desc'), limit(maxDocs))
          : query(collection(db, colName));
        unsubscribers.push(
          onSnapshot(
            allQuery,
            (snap) => {
              markCloudReachable();
              onDocs(snap.docs);
            },
            (err) => {
              reportNonFatalSyncError(err, OperationType.LIST, colName);
              onErr?.(err);
            }
          )
        );
        return;
      }

      const buckets: Record<string, Map<string, QueryDocumentSnapshot<DocumentData>>> = {};
      const buildScopedQuery = (field: string, op: '==' | 'array-contains', val: string) =>
        maxDocs
          ? query(collection(db, colName), where(field, op, val), limit(maxDocs))
          : query(collection(db, colName), where(field, op, val));

      const queryEntries: Array<{ key: string; q: Query<DocumentData> }> = [
        { key: 'owned', q: buildScopedQuery('ownerId', '==', user.uid) },
        {
          key: 'shared',
          q: buildScopedQuery('sharedEmails', 'array-contains', cleanEmail),
        },
      ];
      if (isPrimaryAdmin) {
        queryEntries.push({
          key: 'admin',
          q: buildScopedQuery('primaryAdminEmail', '==', cleanEmail),
        });
      }

      const emitMerged = () => {
        const merged = new Map<string, QueryDocumentSnapshot>();
        for (const entry of queryEntries) {
          const bucket = buckets[entry.key];
          if (!bucket) continue;
          for (const [docId, docSnap] of bucket) {
            merged.set(docId, docSnap);
          }
        }
        onDocs(Array.from(merged.values()));
      };

      for (const entry of queryEntries) {
        unsubscribers.push(
          onSnapshot(
            entry.q,
            (snap) => {
              const map = new Map<string, QueryDocumentSnapshot>();
              snap.docs.forEach((d) => map.set(d.id, d));
              buckets[entry.key] = map;
              emitMerged();
            },
            (err) => {
              reportNonFatalSyncError(err, OperationType.LIST, colName);
              if (!buckets[entry.key]) {
                buckets[entry.key] = new Map();
              }
              emitMerged();
              onErr?.(err);
            }
          )
        );
      }
    };

    // 0a. Allowlist & Users Profile Directory listener (Primary Admin only)
    if (isPrimaryAdmin) {
      const allowQuery =
        cleanEmail === BOOTSTRAPPED_ADMIN_EMAIL
          ? query(collection(db, 'allowedAccounts'))
          : query(collection(db, 'allowedAccounts'), where('addedByUid', '==', user.uid));
      unsubscribers.push(
        onSnapshot(
          allowQuery,
          (snap) => {
            setAllowedAccounts(
              snap.docs.map((d) => {
                const data = d.data();
                const norm = normalizeFirebaseRole(data.role);
                return {
                  id: String(data.id || d.id),
                  email: String(data.email || ''),
                  displayName: String(data.displayName || ''),
                  role:
                    norm === 'Pengawas'
                      ? 'Pengawas'
                      : norm === 'Admin Sekolah' || norm === 'Admin Utama'
                        ? 'Admin Sekolah'
                        : 'Guru Mapel',
                  isActive: Boolean(data.isActive),
                  addedByUid: String(data.addedByUid || ''),
                };
              })
            );
          },
          (err) => {
            reportNonFatalSyncError(err, OperationType.LIST, 'allowedAccounts');
          }
        )
      );

      const usersQuery =
        cleanEmail === BOOTSTRAPPED_ADMIN_EMAIL
          ? query(collection(db, 'users'))
          : query(collection(db, 'users'), where('primaryAdminEmail', '==', cleanEmail));
      unsubscribers.push(
        onSnapshot(
          usersQuery,
          (snap) => {
            const list = snap.docs
              .map((d) => mapUserProfileDoc(d.id, d.data() as Record<string, any>))
              .filter((u): u is CloudUserProfile => Boolean(u))
              .sort((a, b) => (a.displayName || a.email).localeCompare(b.displayName || b.email, 'id'));
            setCloudUserProfiles(list);
          },
          (err) => {
            reportNonFatalSyncError(err, OperationType.LIST, 'users');
          }
        )
      );
    }

    // 0b. Real-time Web App Settings listener (Admin & Guru only; Pengawas excluded by rules)
    if (isAdminOrGuruRole) {
      unsubscribers.push(
        onSnapshot(
          doc(db, 'webAppSettings', 'primary'),
          (snap) => {
            markCloudReachable();
            if (snap.exists()) {
              const w = snap.data();
              setWebAppSettings({
                webAppUrl: String(w.webAppUrl || ''),
                guruName: String(w.guruName || 'Apendi Mukdor, S.Pd.'),
                shuffleQuestions: Boolean(w.shuffleQuestions),
                shuffleOptions: Boolean(w.shuffleOptions),
                customCodeGs: String(w.customCodeGs || ''),
              });
            } else {
              setWebAppSettings(null);
            }
            setHasHydratedWebAppSettings(true);
          },
          (err) => {
            reportNonFatalSyncError(err, OperationType.GET, 'webAppSettings/primary');
            setHasHydratedWebAppSettings(true);
          }
        )
      );
    } else {
      setWebAppSettings(null);
      setHasHydratedWebAppSettings(true);
    }

    // 0c. Real-time School Operational & UI Preferences listener
    unsubscribers.push(
      onSnapshot(
        doc(db, 'schoolPreferences', 'primary'),
        (snap) => {
          markCloudReachable();
          if (snap.exists()) {
            const d = snap.data();
            setCloudSchoolPreferences({
              dismissedLiveTokens: Array.isArray(d.dismissedLiveTokens)
                ? d.dismissedLiveTokens.map((t: unknown) => String(t || '').trim().toUpperCase()).filter(Boolean)
                : [],
              hiddenFormKeys: Array.isArray(d.hiddenFormKeys)
                ? d.hiddenFormKeys.map((k: unknown) => String(k || '').trim()).filter(Boolean)
                : [],
              ...(d.utsSchedule && typeof d.utsSchedule === 'object' ? { utsSchedule: d.utsSchedule } : {}),
              ...(d.printMeta && typeof d.printMeta === 'object' ? { printMeta: d.printMeta } : {}),
              ...(d.autoArchiveConfig && typeof d.autoArchiveConfig === 'object'
                ? { autoArchiveConfig: d.autoArchiveConfig }
                : {}),
              ...(typeof d.driveBackupFolderUrl === 'string'
                ? { driveBackupFolderUrl: d.driveBackupFolderUrl }
                : {}),
            });
          } else {
            setCloudSchoolPreferences(null);
          }
          setHasHydratedSchoolPreferences(true);
        },
        (err) => {
          reportNonFatalSyncError(err, OperationType.GET, 'schoolPreferences/primary');
          setHasHydratedSchoolPreferences(true);
        }
      )
    );

    // 1. Students listener (hydrates ExamParticipantRecord[])
    subscribeMergedCollection(
      'students',
      (docs) => {
        setCollectionCounts((prev) => ({ ...prev, students: docs.length }));
        const list = docs
          .map((d) => mapStudentDoc(d.id, d.data()))
          .sort((a, b) => a.name.localeCompare(b.name, 'id'));
        setCloudStudents(list);
        setHasHydratedStudents(true);
      },
      () => setHasHydratedStudents(true)
    );

    // 2. QuestionBanks listener + signature-triggered /items hydration (avoids 3*N permanent subcollection listeners)
    const bankDocsMap = new Map<string, QueryDocumentSnapshot<DocumentData>>();
    const bankItemsMap = new Map<string, QuestionItem[]>();
    const bankItemSignatureMap = new Map<string, string>();
    const inFlightBankItemFetches = new Set<string>();
    let isDisposed = false;
    let hasReceivedBanksSnapshot = false;

    const parseItemDoc = (itemDoc: QueryDocumentSnapshot<DocumentData>): QuestionItem => {
      const qData = itemDoc.data();
      const categoryLabels = Array.isArray(qData.categoryLabels)
        ? qData.categoryLabels.map(String).filter(Boolean)
        : undefined;
      const statements = Array.isArray(qData.statements)
        ? qData.statements
            .filter((st: any) => Boolean(st && typeof st === 'object'))
            .map((st: any, sIdx: number) => ({
              id: String(st.id || `st-${sIdx + 1}`),
              text: String(st.text || ''),
              correctCategory: String(st.correctCategory || ''),
            }))
        : undefined;
      return {
        id: String(qData.id || itemDoc.id),
        number: Number(qData.number) || 1,
        type:
          qData.type === 'pgk_mcma' ||
          qData.type === 'pgk_kategori' ||
          qData.type === 'isian' ||
          qData.type === 'uraian'
            ? qData.type
            : 'pilihan_ganda',
        stimulus: qData.stimulus ? String(qData.stimulus) : '',
        question: String(qData.question || ''),
        options: Array.isArray(qData.options)
          ? qData.options.map((o: any, oIdx: number) => ({
              key: String(o?.key || String.fromCharCode(65 + oIdx)),
              text: String(o?.text || ''),
            }))
          : [],
        ...(categoryLabels && categoryLabels.length > 0 ? { categoryLabels } : {}),
        ...(statements && statements.length > 0 ? { statements } : {}),
        correctAnswer: String(qData.correctAnswer || ''),
        explanation: String(qData.explanation || ''),
        cognitiveLevel: String(qData.cognitiveLevel || 'C2'),
        points: Number(qData.points) || 10,
      };
    };

    const emitHydratedQuestionBanks = () => {
      if (!hasReceivedBanksSnapshot || isDisposed) return;
      const seq = ++bankItemsRefreshSeq.current;
      const hydrated: QuestionPackage[] = Array.from(bankDocsMap.values()).map((d) => {
        const data = d.data();
        const safeBankId = String(data.id || d.id);
        const summaryQuestions: QuestionItem[] = Array.isArray(data.questions)
          ? data.questions.map((q: any, idx: number) => ({
              id: String(q?.id || `q-${idx + 1}`),
              number: Number(q?.number) || idx + 1,
              type:
                q?.type === 'pgk_mcma' ||
                q?.type === 'pgk_kategori' ||
                q?.type === 'isian' ||
                q?.type === 'uraian'
                  ? q.type
                  : 'pilihan_ganda',
              stimulus: '',
              question: String(q?.question || ''),
              options: [],
              correctAnswer: String(q?.correctAnswer || ''),
              explanation: '',
              cognitiveLevel: 'C2',
              points: Number(q?.points) || 10,
            }))
          : [];
        const liveItems = bankItemsMap.get(safeBankId);
        const fullQuestions = liveItems && liveItems.length > 0 ? liveItems : summaryQuestions;
        const createdIso = timestampToIso(data.createdAt, new Date().toISOString());
        return {
          id: safeBankId,
          title: String(data.title || 'Paket Soal'),
          subject: String(data.subject || 'Umum'),
          grade: String(data.grade || 'SMP'),
          topic: String(data.topic || ''),
          createdAt: createdIso,
          questions: fullQuestions,
          googleFormUrl: String(data.googleFormUrl || ''),
          googleFormEditUrl: String(data.googleFormEditUrl || ''),
          driveFolderUrl: String(data.driveFolderUrl || 'https://drive.google.com'),
          formId: String(data.formId || ''),
          batchCode: String(data.batchCode || ''),
          ...(typeof data.optionCount === 'number' ? { optionCount: data.optionCount } : {}),
          status: String(data.status || 'draft'),
        } as QuestionPackage;
      });
      if (seq !== bankItemsRefreshSeq.current || isDisposed) return;
      hydrated.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
      setCloudQuestionBanks(hydrated);
      setHasHydratedQuestionBanks(true);
    };

    const fetchBankItemsIfNeeded = async (safeBankId: string, sig: string) => {
      if (isDisposed) return;
      if (bankItemSignatureMap.get(safeBankId) === sig && bankItemsMap.has(safeBankId)) {
        return;
      }
      if (inFlightBankItemFetches.has(safeBankId)) return;
      inFlightBankItemFetches.add(safeBankId);
      try {
        const itemsCol = collection(db, 'questionBanks', safeBankId, 'items');
        let itemDocs: QueryDocumentSnapshot<DocumentData>[] = [];
        if (canListAllSchoolDocs) {
          const snap = await getDocs(query(itemsCol));
          itemDocs = snap.docs;
        } else {
          const queries = [
            getDocs(query(itemsCol, where('ownerId', '==', user.uid))),
            getDocs(query(itemsCol, where('sharedEmails', 'array-contains', cleanEmail))),
            ...(isPrimaryAdmin
              ? [getDocs(query(itemsCol, where('primaryAdminEmail', '==', cleanEmail)))]
              : []),
          ];
          const results = await Promise.allSettled(queries);
          const merged = new Map<string, QueryDocumentSnapshot<DocumentData>>();
          for (const res of results) {
            if (res.status === 'fulfilled') {
              res.value.docs.forEach((docSnap) => merged.set(docSnap.id, docSnap));
            }
          }
          itemDocs = Array.from(merged.values());
        }
        if (isDisposed) return;
        markCloudReachable();
        const parsed = itemDocs.map(parseItemDoc).sort((a, b) => a.number - b.number);
        bankItemsMap.set(safeBankId, parsed);
        bankItemSignatureMap.set(safeBankId, sig);
        emitHydratedQuestionBanks();
      } catch {
        // Keep summaryQuestions fallback if subcollection read errors
      } finally {
        inFlightBankItemFetches.delete(safeBankId);
      }
    };

    if (isAdminOrGuruRole) {
      subscribeMergedCollection(
        'questionBanks',
        (docs) => {
          setCollectionCounts((prev) => ({ ...prev, questionBanks: docs.length }));
          hasReceivedBanksSnapshot = true;
          const activeIds = new Set<string>();
          bankDocsMap.clear();

          for (const d of docs) {
            const data = d.data();
            const safeBankId = String(data.id || d.id);
            activeIds.add(safeBankId);
            bankDocsMap.set(safeBankId, d);
            const sig = `${timestampToMillis(data.updatedAt, 0)}:${Number(data.questionCount || 0)}:${Array.isArray(data.questions) ? data.questions.length : 0}`;
            void fetchBankItemsIfNeeded(safeBankId, sig);
          }

          for (const existingBankId of Array.from(bankItemsMap.keys())) {
            if (!activeIds.has(existingBankId)) {
              bankItemsMap.delete(existingBankId);
              bankItemSignatureMap.delete(existingBankId);
            }
          }

          emitHydratedQuestionBanks();
        },
        () => {
          hasReceivedBanksSnapshot = true;
          setHasHydratedQuestionBanks(true);
        }
      );
    } else {
      setCloudQuestionBanks([]);
      setCollectionCounts((prev) => ({ ...prev, questionBanks: 0 }));
      setHasHydratedQuestionBanks(true);
    }

    // 3. Exams listener (hydrates ManagedTokenEntry[])
    subscribeMergedCollection(
      'exams',
      (docs) => {
        setCollectionCounts((prev) => ({ ...prev, exams: docs.length }));
        const list: ManagedTokenEntry[] = docs
          .map((d) => {
            const data = d.data();
            return {
              token: String(data.token || d.id).trim().toUpperCase(),
              label: String(data.label || 'ASAS'),
              quizTitle: String(data.quizTitle || 'Ujian CBT'),
              subject: String(data.subject || 'Umum'),
              grade: String(data.grade || 'SMP'),
              totalQuestions: Math.max(0, Number(data.totalQuestions) || 0),
              durationMinutes: Number.isFinite(Number(data.durationMinutes))
                ? Number(data.durationMinutes)
                : 90,
              googleFormUrl: String(data.googleFormUrl || ''),
              googleFormEditUrl: String(data.googleFormEditUrl || ''),
              driveFolderUrl: String(data.driveFolderUrl || 'https://drive.google.com'),
              maxViolations: Math.max(1, Number(data.maxViolations) || 3),
              expiryDateTime: String(data.expiryDateTime || ''),
              waitingRoomEnabled: Boolean(data.waitingRoomEnabled),
              isExamStarted: data.isExamStarted !== false,
              isActive: data.isActive !== false,
              createdAt: timestampToMillis(data.createdAt, Date.now()),
            };
          })
          .sort((a, b) => b.createdAt - a.createdAt);
        setCloudExams(list);
        setHasHydratedExams(true);
      },
      () => setHasHydratedExams(true)
    );

    // 4. ExamResults listener (Admin & Guru only)
    if (isAdminOrGuruRole) {
      subscribeMergedCollection(
        'examResults',
        (docs) => {
          setCollectionCounts((prev) => ({ ...prev, examResults: docs.length }));
          const list: StudentScoreRecord[] = docs
            .map((d) => {
              const data = d.data();
              const subTs = Number(data.submittedTimestamp);
              return {
                id: String(data.id || d.id),
                studentName: String(data.studentName || 'Siswa'),
                nisn: String(data.nisn || '-'),
                kelas: String(data.kelas || '-'),
                token: String(data.token || data.examId || 'CBT'),
                score: Number(data.score) || 0,
                maxScore: Number(data.maxScore) || 100,
                percentage: Number(data.percentage) || 0,
                statusKetuntasan:
                  data.statusKetuntasan === 'Tuntas' ? ('Tuntas' as const) : ('Belum Tuntas' as const),
                submittedAt: String(data.submittedAt || '-'),
                violations: Number(data.violations) || 0,
                ...(data.absen ? { absen: String(data.absen) } : {}),
                ...(data.email ? { email: String(data.email) } : {}),
                ...(data.formId ? { formId: String(data.formId) } : {}),
                ...(data.formTitle ? { formTitle: String(data.formTitle) } : {}),
                ...(Number.isFinite(subTs) && subTs > 0
                  ? { submittedTimestamp: subTs }
                  : { submittedTimestamp: timestampToMillis(data.createdAt, Date.now()) }),
              };
            })
            .sort(
              (a, b) => (Number(b.submittedTimestamp) || 0) - (Number(a.submittedTimestamp) || 0)
            );
          setCloudExamResults(list);
          setHasHydratedExamResults(true);
        },
        () => setHasHydratedExamResults(true)
      );
    } else {
      setCloudExamResults([]);
      setCollectionCounts((prev) => ({ ...prev, examResults: 0 }));
      setHasHydratedExamResults(true);
    }

    // 5. ManualForms listener (Admin & Guru only)
    if (isAdminOrGuruRole) {
      subscribeMergedCollection(
        'manualForms',
        (docs) => {
          setCollectionCounts((prev) => ({ ...prev, manualForms: docs.length }));
          const list: OutboxManualFormEntry[] = docs
            .map((d) => {
              const data = d.data();
              return {
                id: String(data.id || d.id),
                label: String(data.label || 'Google Form Kuis'),
                url: String(data.url || ''),
                createdAt: timestampToIso(data.createdAt, new Date().toISOString()),
                timeAgo: String(data.timeAgo || 'Tersinkron Cloud'),
              };
            })
            .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
          setCloudManualForms(list);
          setHasHydratedManualForms(true);
        },
        () => setHasHydratedManualForms(true)
      );
    } else {
      setCloudManualForms([]);
      setCollectionCounts((prev) => ({ ...prev, manualForms: 0 }));
      setHasHydratedManualForms(true);
    }

    // 6. Violations listener (Admin & Pengawas only)
    if (isAdminOrPengawasRole) {
      subscribeMergedCollection(
        'violations',
        (docs) => {
          setCollectionCounts((prev) => ({ ...prev, violations: docs.length }));
          const list: StudentViolationLog[] = docs
            .map((d) => {
              const data = d.data();
              return {
                id: String(data.id || d.id),
                studentId: String(data.studentId || data.nisn || d.id),
                studentName: String(data.studentName || 'Siswa'),
                nisn: String(data.nisn || '-'),
                kelas: String(data.kelas || '-'),
                token: String(data.token || '-'),
                ...(data.roomTitle ? { roomTitle: String(data.roomTitle) } : {}),
                ...(typeof data.isBlocked === 'boolean' ? { isBlocked: data.isBlocked } : {}),
                timestamp: Number(data.timestamp) || timestampToMillis(data.createdAt, Date.now()),
                type: (data.type || 'Pindah Tab') as StudentViolationLog['type'],
                penaltySeconds: Number(data.penaltySeconds) || 10,
              };
            })
            .sort((a, b) => b.timestamp - a.timestamp);
          setCloudViolations(list);
          setHasHydratedViolations(true);
        },
        () => setHasHydratedViolations(true)
      );
    } else {
      setCloudViolations([]);
      setCollectionCounts((prev) => ({ ...prev, violations: 0 }));
      setHasHydratedViolations(true);
    }

    // 7. RekapMeta listener (Admin & Guru only)
    if (isAdminOrGuruRole) {
      subscribeMergedCollection(
        'rekapMeta',
        (docs) => {
          setCollectionCounts((prev) => ({ ...prev, rekapMeta: docs.length }));
          const nextMap: CloudRekapMetaMap = {};
          for (const d of docs) {
            const data = d.data();
            const key = String(data.metaKey || d.id);
            nextMap[key] = {
              ...(data.formId ? { formId: String(data.formId) } : {}),
              ...(data.editUrl ? { editUrl: String(data.editUrl) } : {}),
              ...(data.title ? { title: String(data.title) } : {}),
              ...(typeof data.lastSyncedAt === 'number' ? { lastSyncedAt: data.lastSyncedAt } : {}),
              ...(typeof data.maxScore === 'number' ? { maxScore: data.maxScore } : {}),
              ...(typeof data.shuffleQuestions === 'boolean'
                ? { shuffleQuestions: data.shuffleQuestions }
                : {}),
              ...(typeof data.shuffleOptions === 'boolean'
                ? { shuffleOptions: data.shuffleOptions }
                : {}),
              ...(Array.isArray(data.items) ? { items: data.items } : {}),
            };
          }
          setCloudRekapMetaMap(nextMap);
          setHasHydratedRekapMeta(true);
        },
        () => setHasHydratedRekapMeta(true)
      );
    } else {
      setCloudRekapMetaMap({});
      setCollectionCounts((prev) => ({ ...prev, rekapMeta: 0 }));
      setHasHydratedRekapMeta(true);
    }

    // 8. TeacherAccounts (Admin only)
    if (isAdminRole) {
      subscribeMergedCollection(
        'teacherAccounts',
        (docs) => {
          setCollectionCounts((prev) => ({ ...prev, teacherAccounts: docs.length }));
          const list: TeacherAccount[] = docs
            .map((d) => {
              const data = d.data();
              const isActive = data.status !== 'Nonaktif' && data.isActive !== false;
              return {
                id: String(data.id || d.id),
                name: String(data.name || ''),
                email: String(data.email || '').toLowerCase(),
                subject: String(data.subject || ''),
                school: String(data.school || ''),
                role:
                  data.role === 'Admin Sekolah' || data.role === 'Pengawas'
                    ? data.role
                    : 'Guru Mapel',
                status: isActive ? ('Aktif' as const) : ('Nonaktif' as const),
                isActive,
                createdAt: timestampToIso(data.createdAt, new Date().toISOString()),
                source: data.source === 'portal_daftar' ? ('portal_daftar' as const) : ('pengaturan' as const),
              };
            })
            .filter((t) => Boolean(t.email && t.name))
            .sort((a, b) => a.name.localeCompare(b.name, 'id'));
          setCloudTeacherAccounts(list);
          setHasHydratedTeacherAccounts(true);
        },
        () => setHasHydratedTeacherAccounts(true)
      );
    } else {
      setCloudTeacherAccounts([]);
      setCollectionCounts((prev) => ({ ...prev, teacherAccounts: 0 }));
      setHasHydratedTeacherAccounts(true);
    }

    // 9. ActivityLogs count & migration audit logs listener (bounded to recent 100 entries)
    subscribeMergedCollection(
      'activityLogs',
      (docs) => {
        setCollectionCounts((prev) => ({ ...prev, activityLogs: docs.length }));
        const migLogs: CloudMigrationActivityEntry[] = docs
          .map((d) => {
            const data = d.data();
            return {
              id: String(data.id || d.id),
              action: String(data.action || ''),
              targetCollection: String(data.targetCollection || ''),
              details: String(data.details || ''),
              createdAt: timestampToIso(data.createdAt, new Date().toISOString()),
            };
          })
          .filter((l) => l.action.startsWith('MIGRAT'))
          .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
          .slice(0, 30);
        setCloudMigrationLogs(migLogs);
      },
      undefined,
      { maxDocs: 100 }
    );

    return () => {
      isDisposed = true;
      unsubscribers.forEach((unsub) => unsub());
    };
  }, [
    isAuthReady,
    user,
    isAllowed,
    isPrimaryAdmin,
    firebaseUserRole,
    markCloudReachable,
    reportNonFatalSyncError,
  ]);

  // Background backfill: Primary Admin keeps role-appropriate sharedEmails & primaryAdminEmail synchronized via batched writes
  useEffect(() => {
    if (!isAuthReady || !user || !user.emailVerified || !isPrimaryAdmin) return;
    const operationalScope = getOperationalSharedFields();
    const teacherAdminScope = getTeacherAdminSharedFields();
    const adminOnlyScope = getAdminOnlySharedFields();
    const sig = `${user.uid}|${operationalScope.primaryAdminEmail}|op:${operationalScope.sharedEmails.join(',')}|ta:${teacherAdminScope.sharedEmails.join(',')}|ad:${adminOnlyScope.sharedEmails.join(',')}`;
    if (backfillDoneSigRef.current === sig) return;
    backfillDoneSigRef.current = sig;

    let cancelled = false;
    (async () => {
      const targetCollections = [
        { colName: 'students', scope: operationalScope },
        { colName: 'exams', scope: operationalScope },
        { colName: 'violations', scope: operationalScope },
        { colName: 'questionBanks', scope: teacherAdminScope },
        { colName: 'examResults', scope: teacherAdminScope },
        { colName: 'manualForms', scope: teacherAdminScope },
        { colName: 'rekapMeta', scope: teacherAdminScope },
        { colName: 'teacherAccounts', scope: adminOnlyScope },
      ] as const;

      const ops: Array<(batch: WriteBatch) => void> = [];

      for (const { colName, scope } of targetCollections) {
        if (cancelled) return;
        try {
          const snap = await getDocs(collection(db, colName));
          for (const d of snap.docs) {
            if (cancelled) return;
            const data = d.data();
            const needsPrimary = data.primaryAdminEmail !== scope.primaryAdminEmail;
            const needsShared = !arraysEqual(data.sharedEmails, scope.sharedEmails);
            if (needsPrimary || needsShared) {
              const updatePayload: Record<string, any> = {
                primaryAdminEmail: scope.primaryAdminEmail,
                sharedEmails: scope.sharedEmails,
              };
              if (colName !== 'examResults') {
                updatePayload.updatedAt = serverTimestamp();
              }
              ops.push((batch) => batch.update(d.ref, updatePayload));
            }

            if (colName === 'questionBanks') {
              try {
                const itemsSnap = await getDocs(collection(db, 'questionBanks', d.id, 'items'));
                for (const itemDoc of itemsSnap.docs) {
                  if (cancelled) return;
                  const iData = itemDoc.data();
                  if (
                    iData.primaryAdminEmail !== scope.primaryAdminEmail ||
                    !arraysEqual(iData.sharedEmails, scope.sharedEmails)
                  ) {
                    ops.push((batch) =>
                      batch.update(itemDoc.ref, {
                        primaryAdminEmail: scope.primaryAdminEmail,
                        sharedEmails: scope.sharedEmails,
                        updatedAt: serverTimestamp(),
                      })
                    );
                  }
                }
              } catch {
                // Ignore items backfill failure
              }
            }
          }
        } catch {
          // Non-bootstrapped primary admin cannot run unscoped list yet — skip silently
        }
      }

      if (!cancelled && ops.length > 0) {
        try {
          await commitBatchChunks(ops);
        } catch {
          // Non-fatal partial backfill skip
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    isAuthReady,
    user,
    isPrimaryAdmin,
    getOperationalSharedFields,
    getTeacherAdminSharedFields,
    getAdminOnlySharedFields,
    commitBatchChunks,
  ]);

  // Sinkronkan allowlist & primaryAdminEmail ke backend Express agar kedua jalur autentikasi konsisten
  useEffect(() => {
    if (!isAuthReady || !user || !user.emailVerified || !isPrimaryAdmin) return;
    if (!systemSettings && allowedAccounts.length === 0) return;
    const primaryEmail = (
      systemSettings?.primaryAdminEmail ||
      user.email ||
      BOOTSTRAPPED_ADMIN_EMAIL
    )
      .trim()
      .toLowerCase();
    const payload = {
      primaryAdminEmail: primaryEmail,
      allowlistEnabled: systemSettings?.allowlistEnabled ?? true,
      accounts: allowedAccounts.map((a) => ({
        id: a.id,
        email: a.email,
        displayName: a.displayName,
        role: a.role,
        isActive: a.isActive,
      })),
    };
    const sig = JSON.stringify(payload);
    if (allowlistSyncSigRef.current === sig) return;
    allowlistSyncSigRef.current = sig;

    let cancelled = false;
    (async () => {
      try {
        const idToken = await user.getIdToken();
        if (cancelled || !idToken) return;
        const res = await fetch('/api/auth/allowlist-sync', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
            'X-Requested-With': 'SoalPintar',
          },
          credentials: 'include',
          body: JSON.stringify(payload),
        });
        if (!res.ok && !cancelled) {
          allowlistSyncSigRef.current = '';
        }
      } catch {
        if (!cancelled) allowlistSyncSigRef.current = '';
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isAuthReady, user, isPrimaryAdmin, systemSettings, allowedAccounts]);

  const signInWithGoogle = useCallback(async (): Promise<User | null> => {
    lastAuthErrorRef.current = null;
    setAuthError(null);
    setSyncError(null);
    setIsSigningIn(true);
    try {
      await ensureFirebaseLocalPersistence();
      const cred = await signInWithPopup(auth, googleProvider);
      return cred.user;
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      if (code === 'auth/popup-blocked') {
        try {
          await signInWithRedirect(auth, googleProvider);
          return null;
        } catch (redirErr) {
          const redirMsg = formatFirebaseAuthError(redirErr);
          lastAuthErrorRef.current = redirMsg;
          setAuthError(redirMsg);
          return null;
        }
      }
      const msg = formatFirebaseAuthError(err);
      lastAuthErrorRef.current = msg;
      setAuthError(msg);
      return null;
    } finally {
      setIsSigningIn(false);
    }
  }, [formatFirebaseAuthError]);

  const getLastAuthError = useCallback(() => lastAuthErrorRef.current, []);

  const signOutFirebase = useCallback(async (): Promise<void> => {
    lastAuthErrorRef.current = null;
    setAuthError(null);
    setSyncError(null);
    await signOut(auth);
  }, []);

  const addAllowedAccount = useCallback(
    async (input: {
      email: string;
      displayName: string;
      role: 'Guru Mapel' | 'Pengawas' | 'Admin Sekolah';
    }): Promise<{ success: boolean; message: string }> => {
      if (!user || !isPrimaryAdmin) {
        return {
          success: false,
          message: 'Hanya Administrator Utama yang dapat menambahkan daftar izin Google.',
        };
      }
      const cleanEmail = String(input.email || '').trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        return { success: false, message: 'Format email Google tidak valid.' };
      }

      const accountId = emailToAllowlistId(cleanEmail);
      const path = `allowedAccounts/${accountId}`;
      const safeUid = sanitizeBlueprintId(user.uid, 'admin');
      const { primaryAdminEmail } = getSharedScopeFields();
      const normalizedRole =
        input.role === 'Pengawas'
          ? 'Pengawas'
          : input.role === 'Admin Sekolah'
            ? 'Admin Sekolah'
            : 'Guru Mapel';

      try {
        await setDoc(doc(db, 'allowedAccounts', accountId), {
          id: accountId,
          email: truncateString(cleanEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH),
          displayName: truncateString(
            input.displayName || cleanEmail.split('@')[0],
            BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LENGTH,
            'Guru'
          ),
          role: normalizedRole,
          isActive: true,
          addedByUid: safeUid,
          primaryAdminEmail,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        for (const prof of cloudUserProfiles) {
          if (prof.email === cleanEmail && prof.uid !== safeUid) {
            await updateDoc(doc(db, 'users', sanitizeBlueprintId(prof.uid, 'user')), {
              role: normalizedRole,
              isActive: true,
              primaryAdminEmail,
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          }
        }

        await writeActivityLog(
          safeUid,
          'ALLOWLIST_ADD',
          'allowedAccounts',
          accountId,
          `Menambahkan ${cleanEmail} (${input.role}) ke daftar izin Google.`
        );

        return {
          success: true,
          message: `Akun ${cleanEmail} berhasil ditambahkan ke daftar izin (allowlist).`,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.CREATE, path);
        return {
          success: false,
          message: err instanceof Error ? err.message : 'Gagal menyimpan akun ke allowlist.',
        };
      }
    },
    [
      user,
      isPrimaryAdmin,
      cloudUserProfiles,
      getSharedScopeFields,
      writeActivityLog,
      reportNonFatalSyncError,
    ]
  );

  const toggleAllowedAccount = useCallback(
    async (accountId: string, isActive: boolean): Promise<{ success: boolean; message: string }> => {
      if (!user || !isPrimaryAdmin) {
        return { success: false, message: 'Hanya Administrator Utama yang dapat mengubah allowlist.' };
      }
      const safeId = sanitizeBlueprintId(accountId, 'acc');
      const path = `allowedAccounts/${safeId}`;
      try {
        await updateDoc(doc(db, 'allowedAccounts', safeId), {
          isActive: Boolean(isActive),
          updatedAt: serverTimestamp(),
        });
        const targetAcc = allowedAccounts.find((a) => sanitizeBlueprintId(a.id, 'acc') === safeId);
        if (targetAcc?.email) {
          const targetEmail = targetAcc.email.trim().toLowerCase();
          for (const prof of cloudUserProfiles) {
            if (prof.email === targetEmail) {
              await updateDoc(doc(db, 'users', sanitizeBlueprintId(prof.uid, 'user')), {
                isActive: Boolean(isActive),
                updatedAt: serverTimestamp(),
              }).catch(() => {});
            }
          }
        }
        await writeActivityLog(
          sanitizeBlueprintId(user.uid, 'admin'),
          'ALLOWLIST_TOGGLE',
          'allowedAccounts',
          safeId,
          `Status izin akun ${safeId} diubah menjadi ${isActive ? 'Aktif' : 'Nonaktif'}.`
        );
        return { success: true, message: 'Status akun allowlist berhasil diperbarui.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.UPDATE, path);
        return { success: false, message: 'Gagal memperbarui status allowlist.' };
      }
    },
    [user, isPrimaryAdmin, allowedAccounts, cloudUserProfiles, writeActivityLog, reportNonFatalSyncError]
  );

  const removeAllowedAccount = useCallback(
    async (accountId: string): Promise<{ success: boolean; message: string }> => {
      if (!user || !isPrimaryAdmin) {
        return { success: false, message: 'Hanya Administrator Utama yang dapat menghapus allowlist.' };
      }
      const safeId = sanitizeBlueprintId(accountId, 'acc');
      const path = `allowedAccounts/${safeId}`;
      try {
        const targetAcc = allowedAccounts.find((a) => sanitizeBlueprintId(a.id, 'acc') === safeId);
        await deleteDoc(doc(db, 'allowedAccounts', safeId));
        if (targetAcc?.email) {
          const targetEmail = targetAcc.email.trim().toLowerCase();
          for (const prof of cloudUserProfiles) {
            if (prof.email === targetEmail) {
              await updateDoc(doc(db, 'users', sanitizeBlueprintId(prof.uid, 'user')), {
                isActive: false,
                updatedAt: serverTimestamp(),
              }).catch(() => {});
            }
          }
        }
        await writeActivityLog(
          sanitizeBlueprintId(user.uid, 'admin'),
          'ALLOWLIST_DELETE',
          'allowedAccounts',
          safeId,
          `Menghapus akun ${safeId} dari daftar izin Google.`
        );
        return { success: true, message: 'Akun berhasil dihapus dari allowlist.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, path);
        return { success: false, message: 'Gagal menghapus akun dari allowlist.' };
      }
    },
    [user, isPrimaryAdmin, allowedAccounts, cloudUserProfiles, writeActivityLog, reportNonFatalSyncError]
  );

  const updateUserProfileAccess = useCallback(
    async (
      targetUid: string,
      updates: { role?: 'Guru Mapel' | 'Pengawas' | 'Admin Sekolah'; isActive?: boolean }
    ): Promise<{ success: boolean; message: string }> => {
      if (!user || !isPrimaryAdmin) {
        return {
          success: false,
          message: 'Hanya Administrator Utama yang berwenang mengatur peran atau status pengguna.',
        };
      }
      const safeTargetUid = sanitizeBlueprintId(targetUid, 'user');
      if (safeTargetUid === sanitizeBlueprintId(user.uid, 'user')) {
        return {
          success: false,
          message: 'Akun Administrator Utama tidak dapat dinonaktifkan atau diubah perannya.',
        };
      }
      const updatePayload: Record<string, any> = { updatedAt: serverTimestamp() };
      if (updates.role) {
        updatePayload.role =
          updates.role === 'Pengawas'
            ? 'Pengawas'
            : updates.role === 'Admin Sekolah'
              ? 'Admin Sekolah'
              : 'Guru Mapel';
      }
      if (typeof updates.isActive === 'boolean') {
        updatePayload.isActive = updates.isActive;
      }
      try {
        await updateDoc(doc(db, 'users', safeTargetUid), updatePayload);
        const prof = cloudUserProfiles.find((p) => sanitizeBlueprintId(p.uid, 'user') === safeTargetUid);
        if (prof?.email) {
          const allowId = emailToAllowlistId(prof.email);
          const allowPatch: Record<string, any> = { updatedAt: serverTimestamp() };
          if (updatePayload.role) allowPatch.role = updatePayload.role;
          if (typeof updatePayload.isActive === 'boolean') allowPatch.isActive = updatePayload.isActive;
          await updateDoc(doc(db, 'allowedAccounts', allowId), allowPatch).catch(() => {});
        }
        await writeActivityLog(
          sanitizeBlueprintId(user.uid, 'admin'),
          'USER_RBAC_UPDATE',
          'users',
          safeTargetUid,
          `Akses pengguna ${safeTargetUid} diperbarui (${JSON.stringify(updates)}).`
        );
        return { success: true, message: 'Peran & status pengguna berhasil diperbarui di Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.UPDATE, `users/${safeTargetUid}`);
        return { success: false, message: 'Gagal memperbarui peran pengguna di Cloud Firestore.' };
      }
    },
    [user, isPrimaryAdmin, cloudUserProfiles, writeActivityLog, reportNonFatalSyncError]
  );

  const updatePrimaryAdminSettings = useCallback(
    async (input: {
      primaryAdminEmail: string;
      schoolName: string;
      allowlistEnabled: boolean;
    }): Promise<{ success: boolean; message: string }> => {
      if (!user || !isPrimaryAdmin) {
        return {
          success: false,
          message: 'Hanya Administrator Utama yang dapat mengubah pengaturan sistem.',
        };
      }
      const cleanAdminEmail = String(input.primaryAdminEmail || '').trim().toLowerCase();
      if (!cleanAdminEmail || !cleanAdminEmail.includes('@')) {
        return { success: false, message: 'Email Administrator Utama tidak valid.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'admin');
      const path = 'systemSettings/primary';
      const currentMigrationApproved = Boolean(systemSettings?.migrationApproved);
      try {
        await updateDoc(doc(db, 'systemSettings', 'primary'), {
          primaryAdminEmail: truncateString(cleanAdminEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH),
          schoolName: truncateString(
            input.schoolName,
            BLUEPRINT_LIMITS.MAX_SCHOOL_NAME_LENGTH,
            'SoalPintar.ai School'
          ),
          allowlistEnabled: Boolean(input.allowlistEnabled),
          migrationApproved: currentMigrationApproved,
          updatedByUid: safeUid,
          updatedAt: serverTimestamp(),
        });
        setSystemSettings({
          primaryAdminEmail: cleanAdminEmail,
          schoolName: input.schoolName.trim(),
          allowlistEnabled: Boolean(input.allowlistEnabled),
          migrationApproved: currentMigrationApproved,
          updatedByUid: safeUid,
        });
        await writeActivityLog(
          safeUid,
          'UPDATE_SYSTEM_SETTINGS',
          'systemSettings',
          'primary',
          `Pengaturan Administrator Utama diperbarui (${cleanAdminEmail}).`
        );
        return {
          success: true,
          message: 'Pengaturan Administrator Utama & Allowlist berhasil disimpan di Firestore.',
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.UPDATE, path);
        return { success: false, message: 'Gagal menyimpan pengaturan sistem.' };
      }
    },
    [user, isPrimaryAdmin, systemSettings?.migrationApproved, writeActivityLog, reportNonFatalSyncError]
  );

  const syncWebAppSettingsToCloud = useCallback(
    async (
      input: CloudWebAppSettings
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isPrimaryAdmin) {
        return {
          success: false,
          skipped: true,
          message: 'Hanya Administrator Utama Firebase yang dapat menyinkronkan Setting Web App ke cloud.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'admin');
      const path = 'webAppSettings/primary';
      const coreFields = {
        webAppUrl: truncateString(input.webAppUrl || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
        guruName: truncateString(
          input.guruName || 'Guru',
          BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LENGTH,
          'Guru'
        ),
        shuffleQuestions: Boolean(input.shuffleQuestions),
        shuffleOptions: Boolean(input.shuffleOptions),
        customCodeGs: String(input.customCodeGs || '').slice(0, BLUEPRINT_LIMITS.MAX_CODE_GS_LENGTH),
        updatedByUid: safeUid,
      };
      beginSync();
      try {
        const ref = doc(db, 'webAppSettings', 'primary');
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...coreFields,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: 'primary',
            ownerId: safeUid,
            ...coreFields,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        setWebAppSettings({
          webAppUrl: coreFields.webAppUrl,
          guruName: coreFields.guruName,
          shuffleQuestions: coreFields.shuffleQuestions,
          shuffleOptions: coreFields.shuffleOptions,
          customCodeGs: coreFields.customCodeGs,
        });
        return {
          success: true,
          message: 'Setting Web App (Code.gs) tersimpan permanen di Cloud Firestore.',
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, path);
        return { success: false, message: 'Gagal menyimpan Setting Web App ke Cloud Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isPrimaryAdmin, beginSync, endSync, reportNonFatalSyncError]
  );

  const ensureExamDocForToken = useCallback(
    async (
      rawToken: string,
      safeUid: string,
      fallbackExam?: ManagedTokenEntry | ExamTokenConfig
    ): Promise<string> => {
      const safeToken = sanitizeBlueprintToken(rawToken || 'CBT');
      const examRef = doc(db, 'exams', safeToken);
      const existingSnap = await getDoc(examRef);
      if (existingSnap.exists()) {
        return safeToken;
      }

      const isManaged = Boolean(fallbackExam && 'quizTitle' in fallbackExam);
      const quizTitle = isManaged
        ? (fallbackExam as ManagedTokenEntry).quizTitle
        : (fallbackExam as ExamTokenConfig | undefined)?.title || `Ujian ${safeToken}`;
      const isActive = fallbackExam ? fallbackExam.isActive !== false : true;
      const isExamStarted = fallbackExam ? fallbackExam.isExamStarted !== false : true;
      const status: 'scheduled' | 'active' = isActive && isExamStarted ? 'active' : 'scheduled';
      const scope = getSharedScopeFields();

      await setDoc(examRef, {
        token: safeToken,
        ownerId: safeUid,
        ...scope,
        quizTitle: truncateString(quizTitle, BLUEPRINT_LIMITS.MAX_TITLE_LENGTH, `Ujian ${safeToken}`),
        subject: truncateString(fallbackExam?.subject || 'Umum', BLUEPRINT_LIMITS.MAX_SUBJECT_LENGTH, 'Umum'),
        grade: truncateString(fallbackExam?.grade || 'SMP', BLUEPRINT_LIMITS.MAX_GRADE_LENGTH, 'SMP'),
        totalQuestions: Math.min(500, Math.max(0, Math.round(Number(fallbackExam?.totalQuestions) || 0))),
        durationMinutes: Math.min(
          600,
          Math.max(0, Math.round(Number(fallbackExam?.durationMinutes ?? 90) || 0))
        ),
        maxViolations: Math.min(50, Math.max(1, Math.round(Number(fallbackExam?.maxViolations) || 3))),
        waitingRoomEnabled: Boolean(fallbackExam?.waitingRoomEnabled),
        isExamStarted,
        isActive,
        status,
        expiryDateTime: truncateString(
          fallbackExam?.expiryDateTime || '',
          BLUEPRINT_LIMITS.MAX_TIMESTAMP_TEXT_LENGTH,
          ''
        ),
        label: truncateString(
          isManaged ? (fallbackExam as ManagedTokenEntry).label : 'ASAS',
          60,
          'ASAS'
        ),
        googleFormUrl: truncateString(
          fallbackExam?.googleFormUrl || '',
          BLUEPRINT_LIMITS.MAX_URL_LENGTH,
          ''
        ),
        googleFormEditUrl: truncateString(
          fallbackExam?.googleFormEditUrl || '',
          BLUEPRINT_LIMITS.MAX_URL_LENGTH,
          ''
        ),
        driveFolderUrl: truncateString(
          fallbackExam?.driveFolderUrl || '',
          BLUEPRINT_LIMITS.MAX_URL_LENGTH,
          ''
        ),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return safeToken;
    },
    [getSharedScopeFields]
  );

  // ---------------- STUDENTS ----------------

  const hasAdminWriteAccess =
    isPrimaryAdmin || firebaseUserRole === 'Admin Utama' || firebaseUserRole === 'Admin Sekolah';
  const hasGuruOrAdminAccess = hasAdminWriteAccess || firebaseUserRole === 'Guru Mapel';
  const hasPengawasOrAdminAccess = hasAdminWriteAccess || firebaseUserRole === 'Pengawas';

  const syncStudentToCloud = useCallback(
    async (
      student: ExamParticipantRecord
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || !hasAdminWriteAccess) {
        return {
          success: false,
          skipped: true,
          message: !hasAdminWriteAccess
            ? 'Hanya Admin yang berwenang mengubah data peserta didik.'
            : 'Firebase belum login; menunggu sinkronisasi cloud.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(student.id, 'stu');
      const path = `students/${safeId}`;
      const payloadCore = buildStudentPayloadCore(student);
      const scope = getSharedScopeFields();

      beginSync();
      try {
        const ref = doc(db, 'students', safeId);
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...payloadCore,
            ...(isPrimaryAdmin ? scope : {}),
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: safeId,
            ownerId: safeUid,
            ...scope,
            ...payloadCore,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await writeActivityLog(
          safeUid,
          existing.exists() ? 'STUDENT_UPDATE' : 'STUDENT_CREATE',
          'students',
          safeId,
          `Data peserta "${payloadCore.name}" (${payloadCore.kelas}) disimpan ke Firestore.`
        );
        const msg = `Peserta "${payloadCore.name}" tersimpan ke Cloud Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return { success: true, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, path);
        return { success: false, message: 'Gagal menyimpan data siswa ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, hasAdminWriteAccess, isPrimaryAdmin, getSharedScopeFields, writeActivityLog, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  const syncStudentsBatchToCloud = useCallback(
    async (
      students: ExamParticipantRecord[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || !hasAdminWriteAccess || students.length === 0) {
        return {
          success: false,
          skipped: true,
          count: 0,
          message: !hasAdminWriteAccess
            ? 'Hanya Admin yang berwenang mengubah data peserta didik.'
            : 'Firebase belum login atau daftar siswa kosong.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const scope = getSharedScopeFields();
      let savedCount = 0;
      beginSync();
      try {
        for (const student of students) {
          const safeId = sanitizeBlueprintId(student.id, 'stu');
          const ref = doc(db, 'students', safeId);
          const payloadCore = buildStudentPayloadCore(student);
          const existing = await getDoc(ref);
          if (existing.exists()) {
            await updateDoc(ref, {
              ...payloadCore,
              ...(isPrimaryAdmin ? scope : {}),
              updatedAt: serverTimestamp(),
            });
          } else {
            await setDoc(ref, {
              id: safeId,
              ownerId: safeUid,
              ...scope,
              ...payloadCore,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          savedCount++;
        }

        await writeActivityLog(
          safeUid,
          'STUDENT_IMPORT',
          'students',
          `batch_${Date.now()}`,
          `Sinkronisasi ${savedCount} peserta ke Cloud Firestore.`
        );
        const msg = `${savedCount} peserta tersimpan ke Cloud Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return { success: true, count: savedCount, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'students');
        return {
          success: false,
          count: savedCount,
          message: 'Gagal menyimpan batch siswa ke Firestore.',
        };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, isPrimaryAdmin, getSharedScopeFields, writeActivityLog, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  const deleteStudentFromCloud = useCallback(
    async (
      studentId: string
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || !hasAdminWriteAccess) {
        return { success: false, skipped: true, message: 'Hanya Admin yang dapat menghapus data peserta.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(studentId, 'stu');
      const path = `students/${safeId}`;
      beginSync();
      try {
        await deleteDoc(doc(db, 'students', safeId));
        await writeActivityLog(
          safeUid,
          'STUDENT_DELETE',
          'students',
          safeId,
          `Peserta ${safeId} dihapus dari Cloud Firestore.`
        );
        return { success: true, message: 'Peserta dihapus dari Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, path);
        return { success: false, message: 'Gagal menghapus data siswa dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, hasAdminWriteAccess, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const clearStudentsInCloud = useCallback(
    async (
      ids?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || !hasAdminWriteAccess) {
        return { success: false, skipped: true, count: 0, message: 'Hanya Admin yang dapat mengosongkan peserta.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const targetIds =
        ids && ids.length > 0
          ? ids.map((id) => sanitizeBlueprintId(id, 'stu'))
          : cloudStudents.map((s) => sanitizeBlueprintId(s.id, 'stu'));
      if (targetIds.length === 0) {
        return { success: true, count: 0, message: 'Data siswa di Firestore sudah kosong.' };
      }
      beginSync();
      try {
        await commitBatchChunks(
          targetIds.map((id) => (batch) => {
            batch.delete(doc(db, 'students', id));
          })
        );
        const deleted = targetIds.length;
        await writeActivityLog(
          safeUid,
          'STUDENT_CLEAR',
          'students',
          'bulk_clear',
          `Menghapus ${deleted} data peserta dari Cloud Firestore.`
        );
        const msg = `${deleted} data peserta dihapus dari Cloud Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return {
          success: true,
          count: deleted,
          message: msg,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'students');
        return { success: false, count: 0, message: 'Gagal mengosongkan data siswa di Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudStudents, commitBatchChunks, writeActivityLog, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  // ---------------- QUESTION BANKS ----------------

  const upsertQuestionBankInternal = useCallback(
    async (pkg: QuestionPackage, safeUid: string) => {
      const safeId = sanitizeBlueprintId(pkg.id, 'bank');
      const { contentFields } = buildQuestionBankPayload(pkg);
      const desiredStatus: 'draft' | 'published' =
        pkg.status === 'published' || Boolean(contentFields.googleFormUrl) ? 'published' : 'draft';
      const scope = getTeacherAdminSharedFields();

      const ref = doc(db, 'questionBanks', safeId);
      const existing = await getDoc(ref);

      // Ensure parent document exists first (required by Firestore security rules on /items creation)
      if (!existing.exists()) {
        await setDoc(ref, {
          id: safeId,
          ownerId: safeUid,
          ...scope,
          ...contentFields,
          status: desiredStatus,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      // Sync full native items subcollection (/questionBanks/{safeId}/items/{itemId}) before finalizing parent updatedAt
      const itemsList = Array.isArray(pkg.questions) ? pkg.questions : [];
      const nextItemIds = new Set<string>();
      for (let idx = 0; idx < itemsList.length; idx++) {
        const { safeItemId, payloadCore } = buildQuestionItemPayload(
          itemsList[idx],
          idx,
          safeUid
        );
        nextItemIds.add(safeItemId);
        const itemRef = doc(db, 'questionBanks', safeId, 'items', safeItemId);
        const existingItem = await getDoc(itemRef);
        if (existingItem.exists()) {
          await updateDoc(itemRef, {
            ...payloadCore,
            ...(isPrimaryAdmin ? scope : {}),
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(itemRef, {
            id: safeItemId,
            ownerId: safeUid,
            ...scope,
            ...payloadCore,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      // Delete removed question items inside subcollection
      try {
        const cleanEmail = (user?.email || '').trim().toLowerCase();
        const itemsCol = collection(db, 'questionBanks', safeId, 'items');
        let itemDocsToCheck: QueryDocumentSnapshot[] = [];
        if (isPrimaryAdmin && cleanEmail === BOOTSTRAPPED_ADMIN_EMAIL) {
          itemDocsToCheck = (await getDocs(query(itemsCol))).docs;
        } else {
          const [ownedSnap, sharedSnap] = await Promise.allSettled([
            getDocs(query(itemsCol, where('ownerId', '==', safeUid))),
            getDocs(query(itemsCol, where('sharedEmails', 'array-contains', cleanEmail))),
          ]);
          const seen = new Map<string, QueryDocumentSnapshot>();
          if (ownedSnap.status === 'fulfilled') ownedSnap.value.docs.forEach((d) => seen.set(d.id, d));
          if (sharedSnap.status === 'fulfilled') sharedSnap.value.docs.forEach((d) => seen.set(d.id, d));
          itemDocsToCheck = Array.from(seen.values());
        }
        for (const itemDoc of itemDocsToCheck) {
          if (!nextItemIds.has(itemDoc.id)) {
            await deleteDoc(itemDoc.ref);
          }
        }
      } catch {
        // Non-fatal if cleanup list fails
      }

      // Commit parent update LAST so subscribing devices only re-fetch /items after all items are committed
      await updateDoc(ref, {
        ...contentFields,
        ...(existing.data()?.status !== desiredStatus ? { status: desiredStatus } : {}),
        ...(isPrimaryAdmin ? scope : {}),
        updatedAt: serverTimestamp(),
      });

      return { safeId, contentFields, existed: existing.exists() };
    },
    [user?.email, isPrimaryAdmin, getTeacherAdminSharedFields]
  );

  const syncQuestionBankToCloud = useCallback(
    async (
      pkg: QuestionPackage
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || !hasGuruOrAdminAccess) {
        return {
          success: false,
          skipped: true,
          message: !hasGuruOrAdminAccess
            ? 'Hanya Admin atau Guru Mapel yang dapat mengelola bank soal.'
            : 'Firebase belum login; menunggu sinkronisasi cloud.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(pkg.id, 'bank');
      const path = `questionBanks/${safeId}`;

      beginSync();
      try {
        const res = await upsertQuestionBankInternal(pkg, safeUid);
        await writeActivityLog(
          safeUid,
          res.existed ? 'BANK_UPDATE' : 'BANK_CREATE',
          'questionBanks',
          safeId,
          `Bank soal "${res.contentFields.title}" (${res.contentFields.questionCount} soal) disimpan ke Firestore.`
        );
        const msg = `Bank soal "${res.contentFields.title}" tersimpan ke Cloud Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return { success: true, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, path);
        return { success: false, message: 'Gagal menyimpan bank soal ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, upsertQuestionBankInternal, writeActivityLog, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  const syncQuestionBanksBatchToCloud = useCallback(
    async (
      pkgs: QuestionPackage[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || pkgs.length === 0) {
        return {
          success: false,
          skipped: true,
          count: 0,
          message: 'Firebase belum login atau daftar bank soal kosong.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      let savedCount = 0;
      beginSync();
      try {
        for (const pkg of pkgs) {
          await upsertQuestionBankInternal(pkg, safeUid);
          savedCount++;
        }
        await writeActivityLog(
          safeUid,
          'BANK_BATCH_SYNC',
          'questionBanks',
          `batch_${Date.now()}`,
          `Sinkronisasi ${savedCount} paket bank soal ke Cloud Firestore.`
        );
        const msg = `${savedCount} paket bank soal tersimpan ke Cloud Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return { success: true, count: savedCount, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'questionBanks');
        return {
          success: false,
          count: savedCount,
          message: 'Gagal menyimpan batch bank soal ke Firestore.',
        };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, upsertQuestionBankInternal, writeActivityLog, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  const deleteQuestionBankInternal = useCallback(
    async (safeBankId: string, safeUid: string) => {
      try {
        const cleanEmail = (user?.email || '').trim().toLowerCase();
        const itemsCol = collection(db, 'questionBanks', safeBankId, 'items');
        let itemDocs: QueryDocumentSnapshot[] = [];
        if (isPrimaryAdmin && cleanEmail === BOOTSTRAPPED_ADMIN_EMAIL) {
          itemDocs = (await getDocs(query(itemsCol))).docs;
        } else {
          const [ownedSnap, sharedSnap] = await Promise.allSettled([
            getDocs(query(itemsCol, where('ownerId', '==', safeUid))),
            getDocs(query(itemsCol, where('sharedEmails', 'array-contains', cleanEmail))),
          ]);
          const seen = new Map<string, QueryDocumentSnapshot>();
          if (ownedSnap.status === 'fulfilled') ownedSnap.value.docs.forEach((d) => seen.set(d.id, d));
          if (sharedSnap.status === 'fulfilled') sharedSnap.value.docs.forEach((d) => seen.set(d.id, d));
          itemDocs = Array.from(seen.values());
        }
        for (const itemDoc of itemDocs) {
          await deleteDoc(itemDoc.ref);
        }
      } catch {
        // Proceed to delete parent doc cleanly
      }
      await deleteDoc(doc(db, 'questionBanks', safeBankId));
    },
    [user?.email, isPrimaryAdmin]
  );

  const deleteQuestionBankFromCloud = useCallback(
    async (
      bankId: string
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(bankId, 'bank');
      const path = `questionBanks/${safeId}`;
      beginSync();
      try {
        await deleteQuestionBankInternal(safeId, safeUid);
        await writeActivityLog(
          safeUid,
          'BANK_DELETE',
          'questionBanks',
          safeId,
          `Bank soal ${safeId} dihapus dari Cloud Firestore.`
        );
        return { success: true, message: 'Bank soal dihapus dari Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, path);
        return { success: false, message: 'Gagal menghapus bank soal dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, deleteQuestionBankInternal, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const clearQuestionBanksInCloud = useCallback(
    async (
      ids?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, count: 0, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const targetIds =
        ids && ids.length > 0
          ? ids.map((id) => sanitizeBlueprintId(id, 'bank'))
          : cloudQuestionBanks.map((b) => sanitizeBlueprintId(b.id, 'bank'));
      if (targetIds.length === 0) {
        return { success: true, count: 0, message: 'Bank soal di Firestore sudah kosong.' };
      }
      beginSync();
      let deleted = 0;
      try {
        for (const id of targetIds) {
          await deleteQuestionBankInternal(id, safeUid);
          deleted++;
        }
        await writeActivityLog(
          safeUid,
          'BANK_CLEAR',
          'questionBanks',
          'bulk_clear',
          `Menghapus ${deleted} paket bank soal dari Cloud Firestore.`
        );
        return {
          success: true,
          count: deleted,
          message: `${deleted} paket bank soal dihapus dari Cloud Firestore.`,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'questionBanks');
        return { success: false, count: deleted, message: 'Gagal mengosongkan bank soal di Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudQuestionBanks, deleteQuestionBankInternal, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  // ---------------- EXAMS ----------------

  const upsertExamInternal = useCallback(
    async (entry: ManagedTokenEntry, safeUid: string) => {
      const safeToken = sanitizeBlueprintToken(entry.token);
      const isActive = entry.isActive !== false;
      const isExamStarted = entry.isExamStarted !== false;
      const status: 'scheduled' | 'active' = isActive && isExamStarted ? 'active' : 'scheduled';
      const scope = getSharedScopeFields();

      const metadataFields = {
        quizTitle: truncateString(
          entry.quizTitle,
          BLUEPRINT_LIMITS.MAX_TITLE_LENGTH,
          `Ujian ${safeToken}`
        ),
        subject: truncateString(entry.subject, BLUEPRINT_LIMITS.MAX_SUBJECT_LENGTH, 'Umum'),
        grade: truncateString(entry.grade, BLUEPRINT_LIMITS.MAX_GRADE_LENGTH, 'SMP'),
        totalQuestions: Math.min(500, Math.max(0, Math.round(Number(entry.totalQuestions) || 0))),
        durationMinutes: Math.min(
          600,
          Math.max(0, Math.round(Number(entry.durationMinutes ?? 90) || 0))
        ),
        maxViolations: Math.min(50, Math.max(1, Math.round(Number(entry.maxViolations) || 3))),
        expiryDateTime: truncateString(
          entry.expiryDateTime || '',
          BLUEPRINT_LIMITS.MAX_TIMESTAMP_TEXT_LENGTH,
          ''
        ),
        label: truncateString(entry.label || 'ASAS', 60, 'ASAS'),
        googleFormUrl: truncateString(entry.googleFormUrl || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
        googleFormEditUrl: truncateString(
          entry.googleFormEditUrl || '',
          BLUEPRINT_LIMITS.MAX_URL_LENGTH,
          ''
        ),
        driveFolderUrl: truncateString(
          entry.driveFolderUrl || 'https://drive.google.com',
          BLUEPRINT_LIMITS.MAX_URL_LENGTH,
          ''
        ),
      };

      const stateFields = {
        waitingRoomEnabled: Boolean(entry.waitingRoomEnabled),
        isExamStarted,
        isActive,
        status,
      };

      const ref = doc(db, 'exams', safeToken);
      const existing = await getDoc(ref);
      if (existing.exists()) {
        if (hasGuruOrAdminAccess) {
          await updateDoc(ref, {
            ...metadataFields,
            ...(isPrimaryAdmin ? scope : {}),
            updatedAt: serverTimestamp(),
          });
        }
        await updateDoc(ref, {
          ...stateFields,
          updatedAt: serverTimestamp(),
        });
      } else {
        if (!hasGuruOrAdminAccess) {
          throw new Error('Pengawas tidak berwenang membuat ujian baru.');
        }
        await setDoc(ref, {
          token: safeToken,
          ownerId: safeUid,
          ...scope,
          ...metadataFields,
          ...stateFields,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      return { safeToken, metadataFields, existed: existing.exists() };
    },
    [isPrimaryAdmin, hasGuruOrAdminAccess, getSharedScopeFields]
  );

  const syncExamToCloud = useCallback(
    async (
      entry: ManagedTokenEntry
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return {
          success: false,
          skipped: true,
          message: 'Firebase belum login; menunggu sinkronisasi cloud.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeToken = sanitizeBlueprintToken(entry.token);
      const path = `exams/${safeToken}`;

      beginSync();
      try {
        const res = await upsertExamInternal(entry, safeUid);
        await writeActivityLog(
          safeUid,
          res.existed ? 'EXAM_UPDATE' : 'EXAM_CREATE',
          'exams',
          safeToken,
          `Token ujian "${safeToken}" (${res.metadataFields.quizTitle}) disimpan ke Firestore.`
        );
        const msg = `Token ujian "${safeToken}" tersimpan ke Cloud Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return { success: true, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, path);
        return { success: false, message: 'Gagal menyimpan data ujian ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, upsertExamInternal, writeActivityLog, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  const syncExamsBatchToCloud = useCallback(
    async (
      entries: ManagedTokenEntry[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || entries.length === 0) {
        return {
          success: false,
          skipped: true,
          count: 0,
          message: 'Firebase belum login atau daftar token kosong.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      let savedCount = 0;
      beginSync();
      try {
        for (const entry of entries) {
          await upsertExamInternal(entry, safeUid);
          savedCount++;
        }
        await writeActivityLog(
          safeUid,
          'EXAM_BATCH_SYNC',
          'exams',
          `batch_${Date.now()}`,
          `Sinkronisasi ${savedCount} token ujian ke Cloud Firestore.`
        );
        const msg = `${savedCount} token ujian tersimpan ke Cloud Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return {
          success: true,
          count: savedCount,
          message: msg,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'exams');
        return {
          success: false,
          count: savedCount,
          message: 'Gagal menyimpan batch token ujian ke Firestore.',
        };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, upsertExamInternal, writeActivityLog, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  const deleteExamFromCloud = useCallback(
    async (token: string): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || !hasGuruOrAdminAccess) {
        return { success: false, skipped: true, message: 'Tidak berwenang menghapus ujian.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeToken = sanitizeBlueprintToken(token);
      const path = `exams/${safeToken}`;
      beginSync();
      try {
        await deleteDoc(doc(db, 'exams', safeToken));
        await writeActivityLog(
          safeUid,
          'EXAM_DELETE',
          'exams',
          safeToken,
          `Token ujian "${safeToken}" dihapus dari Cloud Firestore.`
        );
        const msg = `Token ujian "${safeToken}" dihapus dari Cloud Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return { success: true, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, path);
        return { success: false, message: 'Gagal menghapus token ujian dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, hasGuruOrAdminAccess, writeActivityLog, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  const clearExamsInCloud = useCallback(
    async (
      tokens?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || !hasGuruOrAdminAccess) {
        return { success: false, skipped: true, count: 0, message: 'Tidak berwenang mengosongkan ujian.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const targetTokens =
        tokens && tokens.length > 0
          ? tokens.map((t) => sanitizeBlueprintToken(t))
          : cloudExams.map((e) => sanitizeBlueprintToken(e.token));
      if (targetTokens.length === 0) {
        return { success: true, count: 0, message: 'Daftar token ujian di Firestore sudah kosong.' };
      }
      beginSync();
      try {
        await commitBatchChunks(
          targetTokens.map((tok) => (batch) => {
            batch.delete(doc(db, 'exams', tok));
          })
        );
        const deleted = targetTokens.length;
        await writeActivityLog(
          safeUid,
          'EXAM_CLEAR',
          'exams',
          'bulk_clear',
          `Menghapus ${deleted} token ujian dari Cloud Firestore.`
        );
        const msg = `${deleted} token ujian dihapus dari Cloud Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return {
          success: true,
          count: deleted,
          message: msg,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'exams');
        return { success: false, count: 0, message: 'Gagal mengosongkan token ujian di Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudExams, commitBatchChunks, writeActivityLog, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  // ---------------- EXAM RESULTS ----------------

  const upsertExamResultInternal = useCallback(
    async (
      record: StudentScoreRecord,
      safeUid: string,
      fallbackExam?: ManagedTokenEntry | ExamTokenConfig
    ) => {
      const safeId = sanitizeBlueprintId(record.id, 'res');
      const safeToken = await ensureExamDocForToken(record.token || 'CBT', safeUid, fallbackExam);
      const maxScore = Math.min(10000, Math.max(1, Number(record.maxScore) || 100));
      const score = Math.min(10000, Math.max(0, Number(record.score) || 0));
      const percentage = Math.min(
        100,
        Math.max(
          0,
          Number.isFinite(Number(record.percentage))
            ? Number(record.percentage)
            : Math.round((score / maxScore) * 100)
        )
      );
      const statusKetuntasan = record.statusKetuntasan === 'Tuntas' ? 'Tuntas' : 'Belum Tuntas';
      const violations = Math.min(1000, Math.max(0, Math.round(Number(record.violations) || 0)));
      const submittedAt = truncateString(
        record.submittedAt || new Date().toISOString(),
        BLUEPRINT_LIMITS.MAX_TIMESTAMP_TEXT_LENGTH,
        '-'
      );
      const optionalMeta: Record<string, any> = {
        absen: truncateString(record.absen || '', 30, ''),
        email: truncateString(record.email || '', 160, ''),
        formId: truncateString(record.formId || '', 160, ''),
        formTitle: truncateString(record.formTitle || '', 180, ''),
        submittedTimestamp: Number.isFinite(Number(record.submittedTimestamp))
          ? Math.max(0, Math.round(Number(record.submittedTimestamp)))
          : Date.now(),
      };
      const scope = getTeacherAdminSharedFields();

      const ref = doc(db, 'examResults', safeId);
      const existing = await getDoc(ref);
      if (existing.exists()) {
        await updateDoc(ref, {
          score,
          maxScore,
          percentage,
          statusKetuntasan,
          violations,
          submittedAt,
          ...optionalMeta,
          ...(isPrimaryAdmin ? scope : {}),
        });
      } else {
        await setDoc(ref, {
          id: safeId,
          examId: safeToken,
          ownerId: safeUid,
          ...scope,
          studentName: truncateString(
            record.studentName,
            BLUEPRINT_LIMITS.MAX_STUDENT_NAME_LENGTH,
            'Siswa'
          ),
          nisn: truncateString(record.nisn, BLUEPRINT_LIMITS.MAX_NISN_LENGTH, '-'),
          kelas: truncateString(record.kelas, BLUEPRINT_LIMITS.MAX_KELAS_LENGTH, '-'),
          token: safeToken,
          score,
          maxScore,
          percentage,
          statusKetuntasan,
          violations,
          submittedAt,
          ...optionalMeta,
          createdAt: serverTimestamp(),
        });
      }
      return { safeId, safeToken, score, maxScore, existed: existing.exists() };
    },
    [ensureExamDocForToken, isPrimaryAdmin, getTeacherAdminSharedFields]
  );

  const syncExamResultToCloud = useCallback(
    async (
      record: StudentScoreRecord,
      fallbackExam?: ManagedTokenEntry | ExamTokenConfig
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || !hasGuruOrAdminAccess) {
        return {
          success: false,
          skipped: true,
          message: !hasGuruOrAdminAccess
            ? 'Pengawas tidak berwenang mengubah rekap nilai.'
            : 'Firebase belum login; menunggu sinkronisasi cloud.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(record.id, 'res');
      const path = `examResults/${safeId}`;

      beginSync();
      try {
        const res = await upsertExamResultInternal(record, safeUid, fallbackExam);
        await writeActivityLog(
          safeUid,
          res.existed ? 'RESULT_UPDATE' : 'RESULT_CREATE',
          'examResults',
          safeId,
          `Nilai "${record.studentName}" (${res.score}/${res.maxScore}) untuk token ${res.safeToken} disimpan ke Firestore.`
        );
        const msg = `Nilai "${record.studentName}" (${res.safeToken}) tersimpan ke Cloud Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return { success: true, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, path);
        return { success: false, message: 'Gagal menyimpan nilai siswa ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, upsertExamResultInternal, writeActivityLog, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  const syncExamResultsBatchToCloud = useCallback(
    async (
      records: StudentScoreRecord[],
      fallbackExam?: ManagedTokenEntry | ExamTokenConfig
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || records.length === 0) {
        return {
          success: false,
          skipped: true,
          count: 0,
          message: 'Firebase belum login atau daftar nilai kosong.',
        };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      let savedCount = 0;
      beginSync();
      try {
        for (const rec of records) {
          await upsertExamResultInternal(rec, safeUid, fallbackExam);
          savedCount++;
        }
        await writeActivityLog(
          safeUid,
          'RESULT_BATCH_SYNC',
          'examResults',
          `batch_${Date.now()}`,
          `Sinkronisasi ${savedCount} rekap nilai siswa ke Cloud Firestore.`
        );
        const msg = `${savedCount} nilai siswa tersimpan ke Cloud Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return { success: true, count: savedCount, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'examResults');
        return {
          success: false,
          count: savedCount,
          message: 'Gagal menyimpan batch nilai siswa ke Firestore.',
        };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, upsertExamResultInternal, writeActivityLog, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  const deleteExamResultFromCloud = useCallback(
    async (resultId: string): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(resultId, 'res');
      const path = `examResults/${safeId}`;
      beginSync();
      try {
        await deleteDoc(doc(db, 'examResults', safeId));
        await writeActivityLog(
          safeUid,
          'RESULT_DELETE',
          'examResults',
          safeId,
          `Nilai ${safeId} dihapus dari Cloud Firestore.`
        );
        return { success: true, message: 'Nilai dihapus dari Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, path);
        return { success: false, message: 'Gagal menghapus nilai dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, writeActivityLog, beginSync, endSync, reportNonFatalSyncError]
  );

  const clearExamResultsInCloud = useCallback(
    async (
      ids?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, count: 0, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const targetIds =
        ids && ids.length > 0
          ? ids.map((id) => sanitizeBlueprintId(id, 'res'))
          : cloudExamResults.map((r) => sanitizeBlueprintId(r.id, 'res'));
      if (targetIds.length === 0) {
        return { success: true, count: 0, message: 'Rekap nilai di Firestore sudah kosong.' };
      }
      beginSync();
      try {
        await commitBatchChunks(
          targetIds.map((id) => (batch) => {
            batch.delete(doc(db, 'examResults', id));
          })
        );
        const deleted = targetIds.length;
        await writeActivityLog(
          safeUid,
          'RESULT_CLEAR',
          'examResults',
          'bulk_clear',
          `Menghapus ${deleted} rekap nilai siswa dari Cloud Firestore.`
        );
        const msg = `${deleted} nilai siswa dihapus dari Cloud Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return {
          success: true,
          count: deleted,
          message: msg,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'examResults');
        return { success: false, count: 0, message: 'Gagal mengosongkan nilai siswa di Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudExamResults, commitBatchChunks, writeActivityLog, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  // ---------------- MANUAL GOOGLE FORMS ----------------

  const syncManualFormToCloud = useCallback(
    async (
      form: OutboxManualFormEntry
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || !hasGuruOrAdminAccess) {
        return { success: false, skipped: true, message: 'Tidak berwenang mengelola tautan Google Form.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(form.id, 'gform');
      const scope = getTeacherAdminSharedFields();
      const core = {
        label: truncateString(form.label || 'Google Form Kuis', BLUEPRINT_LIMITS.MAX_TITLE_LENGTH, 'Google Form Kuis'),
        url: truncateString(form.url || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
        timeAgo: truncateString(form.timeAgo || 'Tersinkron Cloud', 64, 'Tersinkron Cloud'),
      };
      if (!core.url) {
        return { success: false, message: 'URL Google Form kosong.' };
      }
      beginSync();
      try {
        const ref = doc(db, 'manualForms', safeId);
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...core,
            ...(isPrimaryAdmin ? scope : {}),
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: safeId,
            ownerId: safeUid,
            ...scope,
            ...core,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        return { success: true, message: 'Tautan Google Form tersimpan di Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, `manualForms/${safeId}`);
        return { success: false, message: 'Gagal menyimpan Google Form manual ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, isPrimaryAdmin, hasGuruOrAdminAccess, getTeacherAdminSharedFields, beginSync, endSync, reportNonFatalSyncError]
  );

  const syncManualFormsBatchToCloud = useCallback(
    async (
      forms: OutboxManualFormEntry[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || forms.length === 0) {
        return { success: false, skipped: true, count: 0, message: 'Tidak ada data manual form.' };
      }
      let saved = 0;
      for (const f of forms) {
        const r = await syncManualFormToCloud(f);
        if (r.success) saved++;
      }
      return {
        success: saved > 0 || forms.length === 0,
        count: saved,
        message: `${saved} Google Form manual tersinkron ke Cloud Firestore.`,
      };
    },
    [user, isAllowed, syncManualFormToCloud]
  );

  const deleteManualFormFromCloud = useCallback(
    async (formId: string): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeId = sanitizeBlueprintId(formId, 'gform');
      beginSync();
      try {
        await deleteDoc(doc(db, 'manualForms', safeId));
        return { success: true, message: 'Tautan Google Form dihapus dari Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, `manualForms/${safeId}`);
        return { success: false, message: 'Gagal menghapus Google Form manual dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, beginSync, endSync, reportNonFatalSyncError]
  );

  const clearManualFormsInCloud = useCallback(
    async (
      ids?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, count: 0, message: 'Firebase belum login.' };
      }
      const targetIds =
        ids && ids.length > 0
          ? ids.map((id) => sanitizeBlueprintId(id, 'gform'))
          : cloudManualForms.map((f) => sanitizeBlueprintId(f.id, 'gform'));
      if (targetIds.length === 0) {
        return { success: true, count: 0, message: 'Daftar Google Form manual di Firestore sudah kosong.' };
      }
      beginSync();
      try {
        await commitBatchChunks(
          targetIds.map((id) => (batch) => {
            batch.delete(doc(db, 'manualForms', id));
          })
        );
        const deleted = targetIds.length;
        const msg = `${deleted} Google Form dihapus dari Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return { success: true, count: deleted, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'manualForms');
        return { success: false, count: 0, message: 'Gagal membersihkan Google Form dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudManualForms, commitBatchChunks, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  // ---------------- VIOLATIONS ----------------

  const syncViolationToCloud = useCallback(
    async (
      log: StudentViolationLog
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || !hasPengawasOrAdminAccess) {
        return { success: false, skipped: true, message: 'Tidak berwenang mencatat log pelanggaran.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(log.id, 'viol');
      const scope = getSharedScopeFields();
      const core = {
        studentId: truncateString(log.studentId || log.nisn || safeId, BLUEPRINT_LIMITS.MAX_ID_LENGTH, safeId),
        studentName: truncateString(log.studentName || 'Siswa', BLUEPRINT_LIMITS.MAX_STUDENT_NAME_LENGTH, 'Siswa'),
        nisn: truncateString(log.nisn || '-', BLUEPRINT_LIMITS.MAX_NISN_LENGTH, '-'),
        kelas: truncateString(log.kelas || '-', BLUEPRINT_LIMITS.MAX_KELAS_LENGTH, '-'),
        token: truncateString(log.token || '-', BLUEPRINT_LIMITS.MAX_TOKEN_LENGTH, '-'),
        roomTitle: truncateString(log.roomTitle || '', BLUEPRINT_LIMITS.MAX_TITLE_LENGTH, ''),
        isBlocked: Boolean(log.isBlocked),
        timestamp: Number.isFinite(Number(log.timestamp)) ? Math.max(0, Math.round(Number(log.timestamp))) : Date.now(),
        type: truncateString(log.type || 'Pindah Tab', 80, 'Pindah Tab'),
        penaltySeconds: Math.min(86400, Math.max(0, Math.round(Number(log.penaltySeconds) || 0))),
      };
      beginSync();
      try {
        const ref = doc(db, 'violations', safeId);
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...core,
            ...(isPrimaryAdmin ? scope : {}),
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: safeId,
            ownerId: safeUid,
            ...scope,
            ...core,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        const msg = 'Pelanggaran siswa tersimpan ke Firestore.';
        recordConfirmedSyncSuccess(msg);
        return { success: true, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, `violations/${safeId}`);
        return { success: false, message: 'Gagal menyimpan log pelanggaran ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, isPrimaryAdmin, getSharedScopeFields, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  const syncViolationsBatchToCloud = useCallback(
    async (
      logs: StudentViolationLog[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || logs.length === 0) {
        return { success: false, skipped: true, count: 0, message: 'Tidak ada log pelanggaran.' };
      }
      let saved = 0;
      for (const l of logs) {
        const r = await syncViolationToCloud(l);
        if (r.success) saved++;
      }
      return {
        success: saved > 0 || logs.length === 0,
        count: saved,
        message: `${saved} log pelanggaran tersinkron ke Firestore.`,
      };
    },
    [user, isAllowed, syncViolationToCloud]
  );

  const deleteViolationFromCloud = useCallback(
    async (violationId: string): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeId = sanitizeBlueprintId(violationId, 'viol');
      beginSync();
      try {
        await deleteDoc(doc(db, 'violations', safeId));
        const msg = 'Pelanggaran dihapus dari Cloud Firestore.';
        recordConfirmedSyncSuccess(msg);
        return { success: true, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, `violations/${safeId}`);
        return { success: false, message: 'Gagal menghapus pelanggaran dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  const clearViolationsInCloud = useCallback(
    async (
      ids?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, count: 0, message: 'Firebase belum login.' };
      }
      const targetIds =
        ids && ids.length > 0
          ? ids.map((id) => sanitizeBlueprintId(id, 'viol'))
          : cloudViolations.map((v) => sanitizeBlueprintId(v.id, 'viol'));
      if (targetIds.length === 0) {
        return { success: true, count: 0, message: 'Riwayat pelanggaran di Firestore sudah kosong.' };
      }
      beginSync();
      try {
        await commitBatchChunks(
          targetIds.map((id) => (batch) => {
            batch.delete(doc(db, 'violations', id));
          })
        );
        const deleted = targetIds.length;
        const msg = `${deleted} log pelanggaran dihapus dari Firestore.`;
        recordConfirmedSyncSuccess(msg);
        return {
          success: true,
          count: deleted,
          message: msg,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'violations');
        return { success: false, count: 0, message: 'Gagal mengosongkan pelanggaran di Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudViolations, commitBatchChunks, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  // ---------------- REKAP FORM META ----------------

  const upsertRekapMetaToCloud = useCallback(
    async (
      metaKey: string,
      meta: CloudRekapFormMetaEntry
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed || !metaKey.trim()) {
        return { success: false, skipped: true, message: 'Firebase belum login atau key kosong.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const safeId = sanitizeBlueprintId(metaKey, 'meta');
      const scope = getTeacherAdminSharedFields();
      const sanitizedItems = Array.isArray(meta.items)
        ? meta.items.slice(0, 500).map((it, idx) => ({
            id: sanitizeBlueprintId(it?.id || `item_${idx + 1}`, `item_${idx + 1}`),
            title: truncateString(it?.title || `Soal ${idx + 1}`, 1000, `Soal ${idx + 1}`),
            type: truncateString(it?.type || 'MULTIPLE_CHOICE', 60, 'MULTIPLE_CHOICE'),
            points: Math.min(1000, Math.max(0, Number(it?.points) || 0)),
            ...(Array.isArray(it?.choices) ? { choices: it.choices.slice(0, 20) } : {}),
          }))
        : undefined;

      const core: Record<string, any> = {
        metaKey: truncateString(metaKey, 160, safeId),
        ...(meta.formId !== undefined ? { formId: truncateString(meta.formId, 160, '') } : {}),
        ...(meta.editUrl !== undefined
          ? { editUrl: truncateString(meta.editUrl, BLUEPRINT_LIMITS.MAX_URL_LENGTH, '') }
          : {}),
        ...(meta.title !== undefined
          ? { title: truncateString(meta.title, BLUEPRINT_LIMITS.MAX_TITLE_LENGTH, '') }
          : {}),
        ...(typeof meta.lastSyncedAt === 'number' && Number.isFinite(meta.lastSyncedAt)
          ? { lastSyncedAt: Math.max(0, Math.round(meta.lastSyncedAt)) }
          : {}),
        ...(typeof meta.maxScore === 'number' && Number.isFinite(meta.maxScore)
          ? { maxScore: Math.max(0, Number(meta.maxScore)) }
          : {}),
        ...(typeof meta.shuffleQuestions === 'boolean'
          ? { shuffleQuestions: meta.shuffleQuestions }
          : {}),
        ...(typeof meta.shuffleOptions === 'boolean' ? { shuffleOptions: meta.shuffleOptions } : {}),
        ...(sanitizedItems ? { items: sanitizedItems } : {}),
      };

      beginSync();
      try {
        const ref = doc(db, 'rekapMeta', safeId);
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...core,
            ...(isPrimaryAdmin ? scope : {}),
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: safeId,
            ownerId: safeUid,
            ...scope,
            ...core,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        const msg = 'Metadata form tersimpan di Firestore.';
        recordConfirmedSyncSuccess(msg);
        return { success: true, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, `rekapMeta/${safeId}`);
        return { success: false, message: 'Gagal menyimpan metadata form ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, isPrimaryAdmin, getTeacherAdminSharedFields, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  const deleteRekapMetaFromCloud = useCallback(
    async (metaKey: string): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeId = sanitizeBlueprintId(metaKey, 'meta');
      beginSync();
      try {
        await deleteDoc(doc(db, 'rekapMeta', safeId));
        return { success: true, message: 'Metadata form dihapus dari Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, `rekapMeta/${safeId}`);
        return { success: false, message: 'Gagal menghapus metadata form dari Firestore.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, beginSync, endSync, reportNonFatalSyncError]
  );

  const clearRekapMetaInCloud = useCallback(
    async (
      keys?: string[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, count: 0, message: 'Firebase belum login.' };
      }
      const targetKeys =
        keys && keys.length > 0 ? keys : Object.keys(cloudRekapMetaMap);
      if (targetKeys.length === 0) {
        return { success: true, count: 0, message: 'Metadata rekap di Firestore sudah kosong.' };
      }
      beginSync();
      try {
        await commitBatchChunks(
          targetKeys.map((k) => (batch) => {
            batch.delete(doc(db, 'rekapMeta', sanitizeBlueprintId(k, 'meta')));
          })
        );
        const deleted = targetKeys.length;
        const msg = `${deleted} metadata rekap dihapus.`;
        recordConfirmedSyncSuccess(msg);
        return { success: true, count: deleted, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, 'rekapMeta');
        return { success: false, count: 0, message: 'Gagal membersihkan metadata rekap.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, cloudRekapMetaMap, commitBatchChunks, beginSync, endSync, recordConfirmedSyncSuccess, reportNonFatalSyncError]
  );

  // ---------------- TEACHER DIRECTORY (NON-SECRET METADATA ONLY) ----------------

  const syncTeacherAccountToCloud = useCallback(
    async (
      teacher: TeacherAccount
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isPrimaryAdmin) {
        return { success: false, skipped: true, message: 'Hanya Administrator Utama.' };
      }
      const cleanEmail = String(teacher.email || '').trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        return { success: false, message: 'Email guru tidak valid.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'admin');
      const safeId = sanitizeBlueprintId(teacher.id || emailToAllowlistId(cleanEmail), 'teacher');
      const scope = getAdminOnlySharedFields();
      const isActive = teacher.status !== 'Nonaktif' && teacher.isActive !== false;
      const core = {
        name: truncateString(teacher.name, BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LENGTH, 'Guru'),
        email: truncateString(cleanEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH),
        subject: truncateString(teacher.subject || '', 120, ''),
        school: truncateString(teacher.school || '', 160, ''),
        role:
          teacher.role === 'Admin Sekolah' || teacher.role === 'Pengawas'
            ? teacher.role
            : 'Guru Mapel',
        status: isActive ? ('Aktif' as const) : ('Nonaktif' as const),
        isActive,
        source: teacher.source === 'portal_daftar' ? ('portal_daftar' as const) : ('pengaturan' as const),
      };
      beginSync();
      try {
        const ref = doc(db, 'teacherAccounts', safeId);
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...core,
            ...scope,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            id: safeId,
            ownerId: safeUid,
            ...scope,
            ...core,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        // Keep allowlist & users/{uid} synchronized when admin updates teacher role/status
        if (cleanEmail !== (systemSettings?.primaryAdminEmail || BOOTSTRAPPED_ADMIN_EMAIL).toLowerCase()) {
          const allowId = emailToAllowlistId(cleanEmail);
          const allowRef = doc(db, 'allowedAccounts', allowId);
          const existingAllow = await getDoc(allowRef).catch(() => null);
          if (existingAllow && existingAllow.exists()) {
            await updateDoc(allowRef, {
              displayName: core.name,
              role: core.role,
              isActive: core.isActive,
              primaryAdminEmail: scope.primaryAdminEmail,
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          } else {
            await setDoc(allowRef, {
              id: allowId,
              email: truncateString(cleanEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH),
              displayName: core.name,
              role: core.role,
              isActive: core.isActive,
              addedByUid: safeUid,
              primaryAdminEmail: scope.primaryAdminEmail,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          }

          for (const prof of cloudUserProfiles) {
            if (prof.email === cleanEmail) {
              await updateDoc(doc(db, 'users', sanitizeBlueprintId(prof.uid, 'user')), {
                role: core.role,
                isActive: core.isActive,
                updatedAt: serverTimestamp(),
              }).catch(() => {});
            }
          }
        }
        return { success: true, message: 'Direktori guru tersinkron ke Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, `teacherAccounts/${safeId}`);
        return { success: false, message: 'Gagal menyinkronkan direktori guru ke Firestore.' };
      } finally {
        endSync();
      }
    },
    [
      user,
      isPrimaryAdmin,
      systemSettings?.primaryAdminEmail,
      cloudUserProfiles,
      getAdminOnlySharedFields,
      beginSync,
      endSync,
      reportNonFatalSyncError,
    ]
  );

  const syncTeacherAccountsBatchToCloud = useCallback(
    async (
      teachers: TeacherAccount[]
    ): Promise<{ success: boolean; skipped?: boolean; count: number; message: string }> => {
      if (!user || !user.emailVerified || !isPrimaryAdmin || teachers.length === 0) {
        return { success: false, skipped: true, count: 0, message: 'Tidak ada data guru.' };
      }
      let saved = 0;
      for (const t of teachers) {
        const r = await syncTeacherAccountToCloud(t);
        if (r.success) saved++;
      }
      return {
        success: saved > 0,
        count: saved,
        message: `${saved} akun guru tersimpan di direktori Firestore.`,
      };
    },
    [user, isPrimaryAdmin, syncTeacherAccountToCloud]
  );

  const deleteTeacherAccountFromCloud = useCallback(
    async (teacherId: string): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isPrimaryAdmin) {
        return { success: false, skipped: true, message: 'Hanya Administrator Utama.' };
      }
      const safeId = sanitizeBlueprintId(teacherId, 'teacher');
      beginSync();
      try {
        await deleteDoc(doc(db, 'teacherAccounts', safeId));
        return { success: true, message: 'Akun direktori guru dihapus dari Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.DELETE, `teacherAccounts/${safeId}`);
        return { success: false, message: 'Gagal menghapus akun direktori guru.' };
      } finally {
        endSync();
      }
    },
    [user, isPrimaryAdmin, beginSync, endSync, reportNonFatalSyncError]
  );

  // ---------------- SCHOOL OPERATIONAL PREFERENCES ----------------

  const syncSchoolPreferencesToCloud = useCallback(
    async (
      updates: Partial<CloudSchoolPreferences>
    ): Promise<{ success: boolean; skipped?: boolean; message: string }> => {
      if (!user || !user.emailVerified || !isAllowed) {
        return { success: false, skipped: true, message: 'Firebase belum login.' };
      }
      const safeUid = sanitizeBlueprintId(user.uid, 'user');
      const ref = doc(db, 'schoolPreferences', 'primary');
      const nextPayload: Record<string, any> = {
        updatedByUid: safeUid,
      };
      if (updates.dismissedLiveTokens !== undefined) {
        nextPayload.dismissedLiveTokens = updates.dismissedLiveTokens
          .slice(0, 200)
          .map((t) => truncateString(String(t || '').toUpperCase(), 32, ''))
          .filter(Boolean);
      }
      if (hasGuruOrAdminAccess && updates.hiddenFormKeys !== undefined) {
        nextPayload.hiddenFormKeys = updates.hiddenFormKeys
          .slice(0, 200)
          .map((k) => truncateString(k, 160, ''))
          .filter(Boolean);
      }
      if (hasGuruOrAdminAccess && updates.utsSchedule !== undefined) {
        nextPayload.utsSchedule = {
          utsScheduled: Boolean(updates.utsSchedule.utsScheduled),
          utsDate: truncateString(updates.utsSchedule.utsDate || '', 40, ''),
          utsStudentCount: truncateString(updates.utsSchedule.utsStudentCount || '', 20, ''),
          utsNotes: truncateString(updates.utsSchedule.utsNotes || '', 300, ''),
        };
      }
      if (hasGuruOrAdminAccess && updates.printMeta !== undefined) {
        nextPayload.printMeta = {
          schoolName: truncateString(updates.printMeta.schoolName || '', 160, ''),
          academicYear: truncateString(updates.printMeta.academicYear || '', 60, ''),
          city: truncateString(updates.printMeta.city || '', 100, ''),
          printDate: truncateString(updates.printMeta.printDate || '', 60, ''),
          principalName: truncateString(updates.printMeta.principalName || '', 120, ''),
          principalNip: truncateString(updates.printMeta.principalNip || '', 60, ''),
          subjectTeacherName: truncateString(updates.printMeta.subjectTeacherName || '', 120, ''),
          subjectTeacherNip: truncateString(updates.printMeta.subjectTeacherNip || '', 60, ''),
        };
      }
      if (hasGuruOrAdminAccess && updates.autoArchiveConfig !== undefined) {
        nextPayload.autoArchiveConfig = {
          enabled: Boolean(updates.autoArchiveConfig.enabled),
          frequency: updates.autoArchiveConfig.frequency || 'daily',
          retentionDays: Number(updates.autoArchiveConfig.retentionDays) || 30,
          includePackages: Boolean(updates.autoArchiveConfig.includePackages),
          includeParticipants: Boolean(updates.autoArchiveConfig.includeParticipants),
          includeTokens: Boolean(updates.autoArchiveConfig.includeTokens),
          includeScores: Boolean(updates.autoArchiveConfig.includeScores),
          includeViolations: Boolean(updates.autoArchiveConfig.includeViolations),
          ...(updates.autoArchiveConfig.lastArchivedAt
            ? {
                lastArchivedAt: truncateString(updates.autoArchiveConfig.lastArchivedAt, 64, ''),
              }
            : {}),
        };
      }
      if (hasGuruOrAdminAccess && updates.driveBackupFolderUrl !== undefined) {
        nextPayload.driveBackupFolderUrl = truncateString(
          updates.driveBackupFolderUrl || '',
          BLUEPRINT_LIMITS.MAX_URL_LENGTH,
          ''
        );
      }

      if (Object.keys(nextPayload).length <= 1) {
        return { success: false, skipped: true, message: 'Tidak ada perubahan preferensi yang diizinkan untuk peran ini.' };
      }

      beginSync();
      try {
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, {
            ...nextPayload,
            updatedAt: serverTimestamp(),
          });
        } else {
          if (!hasGuruOrAdminAccess) {
            return { success: false, skipped: true, message: 'Dokumen preferensi sekolah belum dibuat oleh Admin/Guru.' };
          }
          await setDoc(ref, {
            id: 'primary',
            ownerId: safeUid,
            dismissedLiveTokens: nextPayload.dismissedLiveTokens ?? [],
            hiddenFormKeys: nextPayload.hiddenFormKeys ?? [],
            ...nextPayload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        return { success: true, message: 'Preferensi sekolah tersinkron ke Cloud Firestore.' };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'schoolPreferences/primary');
        return { success: false, message: 'Gagal menyinkronkan preferensi sekolah.' };
      } finally {
        endSync();
      }
    },
    [user, isAllowed, hasGuruOrAdminAccess, beginSync, endSync, reportNonFatalSyncError]
  );

  // ---------------- LEGACY MIGRATION HELPER ----------------

  const migrateLegacyDataToCloud = useCallback(
    async (payload: {
      participants: ExamParticipantRecord[];
      packages: QuestionPackage[];
      tokens: ManagedTokenEntry[];
      scores: StudentScoreRecord[];
      manualForms?: OutboxManualFormEntry[];
      violations?: StudentViolationLog[];
      fallbackExamConfig?: ExamTokenConfig;
    }): Promise<{
      success: boolean;
      verified?: boolean;
      summary: { students: number; questionBanks: number; exams: number; examResults: number };
      message: string;
    }> => {
      const emptySummary = { students: 0, questionBanks: 0, exams: 0, examResults: 0 };
      if (!user || !user.emailVerified || !isPrimaryAdmin) {
        return {
          success: false,
          verified: false,
          summary: emptySummary,
          message: 'Hanya Administrator Utama yang dapat menyalin data lama ke Firestore.',
        };
      }

      const safeUid = sanitizeBlueprintId(user.uid, 'admin');
      const scope = getSharedScopeFields();
      const summary = { ...emptySummary };

      beginSync();
      try {
        for (const student of payload.participants || []) {
          const safeId = sanitizeBlueprintId(student.id, 'stu');
          const ref = doc(db, 'students', safeId);
          const core = buildStudentPayloadCore(student);
          const existing = await getDoc(ref);
          if (existing.exists()) {
            await updateDoc(ref, { ...core, ...scope, updatedAt: serverTimestamp() });
          } else {
            await setDoc(ref, {
              id: safeId,
              ownerId: safeUid,
              ...scope,
              ...core,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          summary.students++;
        }

        for (const pkg of payload.packages || []) {
          await upsertQuestionBankInternal(pkg, safeUid);
          summary.questionBanks++;
        }

        for (const entry of payload.tokens || []) {
          await upsertExamInternal(entry, safeUid);
          summary.exams++;
        }

        for (const record of payload.scores || []) {
          const matchedToken =
            (payload.tokens || []).find(
              (t) => t.token.toUpperCase() === String(record.token || '').toUpperCase()
            ) || payload.fallbackExamConfig;
          await upsertExamResultInternal(record, safeUid, matchedToken);
          summary.examResults++;
        }

        if (Array.isArray(payload.manualForms) && payload.manualForms.length > 0) {
          for (const mf of payload.manualForms) {
            const mfRes = await syncManualFormToCloud(mf);
            if (!mfRes.success) {
              throw new Error(mfRes.message || 'Gagal memigrasikan Google Form manual.');
            }
          }
        }
        if (Array.isArray(payload.violations) && payload.violations.length > 0) {
          for (const v of payload.violations) {
            const vRes = await syncViolationToCloud(v);
            if (!vRes.success) {
              throw new Error(vRes.message || 'Gagal memigrasikan log pelanggaran.');
            }
          }
        }

        const settingsRef = doc(db, 'systemSettings', 'primary');
        await updateDoc(settingsRef, {
          migrationApproved: true,
          updatedByUid: safeUid,
          updatedAt: serverTimestamp(),
        });

        // Server readback verification before declaring migration verified
        const verifiedSnap = await getDocFromServer(settingsRef);
        const isVerified = verifiedSnap.exists() && verifiedSnap.data()?.migrationApproved === true;

        setSystemSettings((prev) =>
          prev ? { ...prev, migrationApproved: isVerified, updatedByUid: safeUid } : prev
        );

        const detailMsg = `Salin data lama ke Firestore: ${summary.students} siswa, ${summary.questionBanks} bank soal, ${summary.exams} ujian, ${summary.examResults} nilai.`;
        await writeActivityLog(safeUid, 'MIGRATE_LEGACY_COPY', 'systemSettings', 'primary', detailMsg);

        const msg = isVerified
          ? `Berhasil menyalin & memverifikasi di Firestore (${summary.students} siswa, ${summary.questionBanks} bank soal, ${summary.exams} ujian, ${summary.examResults} nilai).`
          : 'Data ditulis ke antrean lokal; menunggu verifikasi server Cloud Firestore.';
        if (isVerified) {
          recordConfirmedSyncSuccess(msg);
        }
        return { success: isVerified, verified: isVerified, summary, message: msg };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'migration_copy');
        return {
          success: false,
          verified: false,
          summary,
          message: 'Gagal menyalin dan memverifikasi data lama ke Cloud Firestore.',
        };
      } finally {
        endSync();
      }
    },
    [
      user,
      isPrimaryAdmin,
      getSharedScopeFields,
      upsertQuestionBankInternal,
      upsertExamInternal,
      upsertExamResultInternal,
      syncManualFormToCloud,
      syncViolationToCloud,
      writeActivityLog,
      beginSync,
      endSync,
      recordConfirmedSyncSuccess,
      reportNonFatalSyncError,
    ]
  );

  // ---------------- SAFE ADMIN-APPROVED LEGACY MIGRATION & SERVER VERIFICATION ----------------

  const runSafeLegacyMigration = useCallback(
    async (
      inspection: FullLegacyStorageInspection,
      options: {
        adminApproved: boolean;
        backupConfirmed: boolean;
        backupFileName?: string;
        fallbackExamConfig?: ExamTokenConfig;
      }
    ): Promise<SafeMigrationRunReport> => {
      const executedAt = new Date().toISOString();
      const actorEmail = (user?.email || BOOTSTRAPPED_ADMIN_EMAIL).toLowerCase();
      const makeEmptyReport = (message: string): SafeMigrationRunReport => ({
        id: `mig_${Date.now()}`,
        executedAt,
        actorEmail,
        success: false,
        message,
        backupFileName: options.backupFileName,
        stats: [],
        totalSource: inspection.totalPrimaryRecords,
        totalCreated: 0,
        totalUpdated: 0,
        totalSkippedNewer: 0,
        totalFailed: 0,
      });

      if (!user || !user.emailVerified || !isPrimaryAdmin) {
        return makeEmptyReport(
          'Hanya Administrator Utama terverifikasi Google Firebase yang diizinkan menjalankan migrasi.'
        );
      }
      if (!options.adminApproved) {
        return makeEmptyReport(
          'Persetujuan administrator wajib dicentang sebelum migrasi dimulai.'
        );
      }
      if (!options.backupConfirmed) {
        return makeEmptyReport(
          'Silakan klik CADANGKAN DATA LAMA terlebih dahulu sebelum memulai migrasi.'
        );
      }

      const online = await verifyCloudPersistence();
      if (!online) {
        return makeEmptyReport(
          'Perangkat sedang offline atau Cloud Firestore belum dapat dijangkau. Data lama lokal tetap aman dan migrasi dibatalkan.'
        );
      }

      const safeUid = sanitizeBlueprintId(user.uid, 'admin');
      const scope = getOperationalSharedFields();
      const teacherAdminScope = getTeacherAdminSharedFields();
      const adminOnlyScope = getAdminOnlySharedFields();
      const stats: SafeMigrationCollectionStats[] = [];

      beginSync();
      try {
        const readServerMap = async (colName: string) => {
          const snap = await getDocsFromServer(collection(db, colName));
          const map = new Map<string, Record<string, any>>();
          snap.docs.forEach((d) => map.set(d.id, d.data()));
          return map;
        };

        // 1. Students
        {
          const stat: SafeMigrationCollectionStats = {
            collection: 'students',
            label: 'Peserta Didik',
            sourceCount: inspection.students.length,
            created: 0,
            updated: 0,
            skippedNewer: 0,
            failed: 0,
            errorSamples: [],
          };
          if (inspection.students.length > 0) {
            const serverMap = await readServerMap('students');
            const ops: Array<(batch: WriteBatch) => void> = [];
            for (const student of inspection.students) {
              const safeId = sanitizeBlueprintId(student.id, 'stu');
              const existing = serverMap.get(safeId);
              const localTs = getLocalRecordTimestampMs(student);
              const cloudTs = getCloudDocTimestampMs(existing);
              if (existing && (cloudTs === 0 || localTs <= cloudTs)) {
                stat.skippedNewer++;
                continue;
              }
              const core = buildStudentPayloadCore(student);
              const ref = doc(db, 'students', safeId);
              if (existing) {
                stat.updated++;
                ops.push((batch) =>
                  batch.update(ref, { ...core, ...scope, updatedAt: serverTimestamp() })
                );
              } else {
                stat.created++;
                ops.push((batch) =>
                  batch.set(ref, {
                    id: safeId,
                    ownerId: safeUid,
                    ...scope,
                    ...core,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                  })
                );
              }
            }
            if (ops.length > 0) await commitBatchChunks(ops);
          }
          stats.push(stat);
        }

        // 2. QuestionBanks (parents MUST be committed BEFORE /items subcollections)
        const bankStat: SafeMigrationCollectionStats = {
          collection: 'questionBanks',
          label: 'Bank Soal & Butir Soal',
          sourceCount: inspection.questionBanks.length,
          created: 0,
          updated: 0,
          skippedNewer: 0,
          failed: 0,
          errorSamples: [],
        };
        const banksNeedingItemsSync: Array<{ safeId: string; pkg: QuestionPackage }> = [];
        if (inspection.questionBanks.length > 0) {
          const serverMap = await readServerMap('questionBanks');
          const bankOps: Array<(batch: WriteBatch) => void> = [];
          for (const pkg of inspection.questionBanks) {
            const safeId = sanitizeBlueprintId(pkg.id, 'bank');
            const existing = serverMap.get(safeId);
            const localTs = getLocalRecordTimestampMs(pkg);
            const cloudTs = getCloudDocTimestampMs(existing);
            if (existing && (cloudTs === 0 || localTs <= cloudTs)) {
              bankStat.skippedNewer++;
              continue;
            }
            const { contentFields } = buildQuestionBankPayload(pkg);
            const desiredStatus: 'draft' | 'published' =
              pkg.status === 'published' || Boolean(contentFields.googleFormUrl)
                ? 'published'
                : 'draft';
            const ref = doc(db, 'questionBanks', safeId);
            if (existing) {
              bankStat.updated++;
              bankOps.push((batch) =>
                batch.update(ref, {
                  ...contentFields,
                  status: desiredStatus,
                  ...teacherAdminScope,
                  updatedAt: serverTimestamp(),
                })
              );
            } else {
              bankStat.created++;
              bankOps.push((batch) =>
                batch.set(ref, {
                  id: safeId,
                  ownerId: safeUid,
                  ...teacherAdminScope,
                  ...contentFields,
                  status: desiredStatus,
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                })
              );
            }
            banksNeedingItemsSync.push({ safeId, pkg });
          }
          if (bankOps.length > 0) {
            await commitBatchChunks(bankOps);
          }

          // Commit /questionBanks/{bankId}/items after parent bank docs exist on server
          const itemOps: Array<(batch: WriteBatch) => void> = [];
          for (const { safeId, pkg } of banksNeedingItemsSync) {
            const existingItemsSnap = await getDocsFromServer(
              collection(db, 'questionBanks', safeId, 'items')
            );
            const existingItemMap = new Map<string, Record<string, any>>();
            existingItemsSnap.docs.forEach((d) => existingItemMap.set(d.id, d.data()));
            const itemsList = Array.isArray(pkg.questions) ? pkg.questions : [];
            for (let idx = 0; idx < itemsList.length; idx++) {
              const { safeItemId, payloadCore } = buildQuestionItemPayload(
                itemsList[idx],
                idx,
                safeUid
              );
              const existingItem = existingItemMap.get(safeItemId);
              const itemRef = doc(db, 'questionBanks', safeId, 'items', safeItemId);
              if (existingItem) {
                itemOps.push((batch) =>
                  batch.update(itemRef, {
                    ...payloadCore,
                    ...teacherAdminScope,
                    updatedAt: serverTimestamp(),
                  })
                );
              } else {
                itemOps.push((batch) =>
                  batch.set(itemRef, {
                    id: safeItemId,
                    ownerId: safeUid,
                    ...teacherAdminScope,
                    ...payloadCore,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                  })
                );
              }
            }
          }
          if (itemOps.length > 0) {
            await commitBatchChunks(itemOps);
          }
        }
        stats.push(bankStat);

        // 3. Exams (committed BEFORE examResults because examResults rule calls exists(/exams/$(examId)))
        const examStat: SafeMigrationCollectionStats = {
          collection: 'exams',
          label: 'Ujian & Token Ujian',
          sourceCount: inspection.exams.length,
          created: 0,
          updated: 0,
          skippedNewer: 0,
          failed: 0,
          errorSamples: [],
        };
        {
          const serverExamMap = await readServerMap('exams');
          const examOps: Array<(batch: WriteBatch) => void> = [];
          const queuedTokens = new Set<string>();

          for (const entry of inspection.exams) {
            const safeToken = sanitizeBlueprintToken(entry.token);
            queuedTokens.add(safeToken);
            const existing = serverExamMap.get(safeToken);
            const localTs = getLocalRecordTimestampMs(entry);
            const cloudTs = getCloudDocTimestampMs(existing);
            if (existing && (cloudTs === 0 || localTs <= cloudTs)) {
              examStat.skippedNewer++;
              continue;
            }
            const isActive = entry.isActive !== false;
            const isExamStarted = entry.isExamStarted !== false;
            const status: 'scheduled' | 'active' = isActive && isExamStarted ? 'active' : 'scheduled';
            const fields = {
              quizTitle: truncateString(
                entry.quizTitle,
                BLUEPRINT_LIMITS.MAX_TITLE_LENGTH,
                `Ujian ${safeToken}`
              ),
              subject: truncateString(entry.subject, BLUEPRINT_LIMITS.MAX_SUBJECT_LENGTH, 'Umum'),
              grade: truncateString(entry.grade, BLUEPRINT_LIMITS.MAX_GRADE_LENGTH, 'SMP'),
              totalQuestions: Math.min(500, Math.max(0, Math.round(Number(entry.totalQuestions) || 0))),
              durationMinutes: Math.min(
                600,
                Math.max(0, Math.round(Number(entry.durationMinutes ?? 90) || 0))
              ),
              maxViolations: Math.min(50, Math.max(1, Math.round(Number(entry.maxViolations) || 3))),
              expiryDateTime: truncateString(
                entry.expiryDateTime || '',
                BLUEPRINT_LIMITS.MAX_TIMESTAMP_TEXT_LENGTH,
                ''
              ),
              label: truncateString(entry.label || 'ASAS', 60, 'ASAS'),
              googleFormUrl: truncateString(entry.googleFormUrl || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
              googleFormEditUrl: truncateString(
                entry.googleFormEditUrl || '',
                BLUEPRINT_LIMITS.MAX_URL_LENGTH,
                ''
              ),
              driveFolderUrl: truncateString(
                entry.driveFolderUrl || 'https://drive.google.com',
                BLUEPRINT_LIMITS.MAX_URL_LENGTH,
                ''
              ),
              waitingRoomEnabled: Boolean(entry.waitingRoomEnabled),
              isExamStarted,
              isActive,
              status,
            };
            const ref = doc(db, 'exams', safeToken);
            if (existing) {
              examStat.updated++;
              examOps.push((batch) =>
                batch.update(ref, { ...fields, ...scope, updatedAt: serverTimestamp() })
              );
            } else {
              examStat.created++;
              examOps.push((batch) =>
                batch.set(ref, {
                  token: safeToken,
                  ownerId: safeUid,
                  ...scope,
                  ...fields,
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                })
              );
            }
          }

          // Auto-create placeholder parent /exams/{token} for orphan examResults if needed by rules
          for (const rec of inspection.examResults) {
            const safeToken = sanitizeBlueprintToken(rec.token || 'CBT');
            if (!serverExamMap.has(safeToken) && !queuedTokens.has(safeToken)) {
              queuedTokens.add(safeToken);
              const fallback = options.fallbackExamConfig;
              const ref = doc(db, 'exams', safeToken);
              examOps.push((batch) =>
                batch.set(ref, {
                  token: safeToken,
                  ownerId: safeUid,
                  ...scope,
                  quizTitle: truncateString(
                    rec.formTitle || fallback?.title || `Ujian ${safeToken}`,
                    BLUEPRINT_LIMITS.MAX_TITLE_LENGTH,
                    `Ujian ${safeToken}`
                  ),
                  subject: truncateString(fallback?.subject || 'Umum', BLUEPRINT_LIMITS.MAX_SUBJECT_LENGTH, 'Umum'),
                  grade: truncateString(fallback?.grade || 'SMP', BLUEPRINT_LIMITS.MAX_GRADE_LENGTH, 'SMP'),
                  totalQuestions: Math.min(500, Math.max(0, Math.round(Number(fallback?.totalQuestions) || 0))),
                  durationMinutes: 90,
                  maxViolations: 3,
                  waitingRoomEnabled: false,
                  isExamStarted: true,
                  isActive: true,
                  status: 'active',
                  expiryDateTime: '',
                  label: 'ASAS',
                  googleFormUrl: '',
                  googleFormEditUrl: '',
                  driveFolderUrl: '',
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                })
              );
            }
          }

          if (examOps.length > 0) {
            await commitBatchChunks(examOps);
          }
        }
        stats.push(examStat);

        // 4. ExamResults
        {
          const stat: SafeMigrationCollectionStats = {
            collection: 'examResults',
            label: 'Hasil Ujian & Nilai',
            sourceCount: inspection.examResults.length,
            created: 0,
            updated: 0,
            skippedNewer: 0,
            failed: 0,
            errorSamples: [],
          };
          if (inspection.examResults.length > 0) {
            const serverMap = await readServerMap('examResults');
            const ops: Array<(batch: WriteBatch) => void> = [];
            for (const record of inspection.examResults) {
              const safeId = sanitizeBlueprintId(record.id, 'res');
              const safeToken = sanitizeBlueprintToken(record.token || 'CBT');
              const existing = serverMap.get(safeId);
              const localTs = getLocalRecordTimestampMs(record);
              const cloudTs = getCloudDocTimestampMs(existing);
              if (existing && (cloudTs === 0 || localTs <= cloudTs)) {
                stat.skippedNewer++;
                continue;
              }
              const maxScore = Math.min(10000, Math.max(1, Number(record.maxScore) || 100));
              const score = Math.min(10000, Math.max(0, Number(record.score) || 0));
              const percentage = Math.min(
                100,
                Math.max(
                  0,
                  Number.isFinite(Number(record.percentage))
                    ? Number(record.percentage)
                    : Math.round((score / maxScore) * 100)
                )
              );
              const statusKetuntasan = record.statusKetuntasan === 'Tuntas' ? 'Tuntas' : 'Belum Tuntas';
              const violations = Math.min(1000, Math.max(0, Math.round(Number(record.violations) || 0)));
              const submittedAt = truncateString(
                record.submittedAt || new Date().toISOString(),
                BLUEPRINT_LIMITS.MAX_TIMESTAMP_TEXT_LENGTH,
                '-'
              );
              const optionalMeta = {
                absen: truncateString(record.absen || '', 30, ''),
                email: truncateString(record.email || '', 160, ''),
                formId: truncateString(record.formId || '', 160, ''),
                formTitle: truncateString(record.formTitle || '', 180, ''),
                submittedTimestamp: Number.isFinite(Number(record.submittedTimestamp))
                  ? Math.max(0, Math.round(Number(record.submittedTimestamp)))
                  : Date.now(),
              };
              const ref = doc(db, 'examResults', safeId);
              if (existing) {
                stat.updated++;
                ops.push((batch) =>
                  batch.update(ref, {
                    score,
                    maxScore,
                    percentage,
                    statusKetuntasan,
                    violations,
                    submittedAt,
                    ...optionalMeta,
                    ...teacherAdminScope,
                  })
                );
              } else {
                stat.created++;
                ops.push((batch) =>
                  batch.set(ref, {
                    id: safeId,
                    examId: safeToken,
                    ownerId: safeUid,
                    ...teacherAdminScope,
                    studentName: truncateString(
                      record.studentName,
                      BLUEPRINT_LIMITS.MAX_STUDENT_NAME_LENGTH,
                      'Siswa'
                    ),
                    nisn: truncateString(record.nisn, BLUEPRINT_LIMITS.MAX_NISN_LENGTH, '-'),
                    kelas: truncateString(record.kelas, BLUEPRINT_LIMITS.MAX_KELAS_LENGTH, '-'),
                    token: safeToken,
                    score,
                    maxScore,
                    percentage,
                    statusKetuntasan,
                    violations,
                    submittedAt,
                    ...optionalMeta,
                    createdAt: serverTimestamp(),
                  })
                );
              }
            }
            if (ops.length > 0) await commitBatchChunks(ops);
          }
          stats.push(stat);
        }

        // 5. ManualForms
        {
          const validForms = inspection.manualForms.filter((f) => Boolean(f && f.url));
          const stat: SafeMigrationCollectionStats = {
            collection: 'manualForms',
            label: 'Tautan Google Forms',
            sourceCount: validForms.length,
            created: 0,
            updated: 0,
            skippedNewer: 0,
            failed: 0,
            errorSamples: [],
          };
          if (validForms.length > 0) {
            const serverMap = await readServerMap('manualForms');
            const ops: Array<(batch: WriteBatch) => void> = [];
            for (const form of validForms) {
              const safeId = sanitizeBlueprintId(form.id, 'gform');
              const existing = serverMap.get(safeId);
              const localTs = getLocalRecordTimestampMs(form);
              const cloudTs = getCloudDocTimestampMs(existing);
              if (existing && (cloudTs === 0 || localTs <= cloudTs)) {
                stat.skippedNewer++;
                continue;
              }
              const core = {
                label: truncateString(form.label || 'Google Form Kuis', BLUEPRINT_LIMITS.MAX_TITLE_LENGTH, 'Google Form Kuis'),
                url: truncateString(form.url || '', BLUEPRINT_LIMITS.MAX_URL_LENGTH, ''),
                timeAgo: truncateString(form.timeAgo || 'Tersinkron Cloud', 64, 'Tersinkron Cloud'),
              };
              const ref = doc(db, 'manualForms', safeId);
              if (existing) {
                stat.updated++;
                ops.push((batch) =>
                  batch.update(ref, { ...core, ...teacherAdminScope, updatedAt: serverTimestamp() })
                );
              } else {
                stat.created++;
                ops.push((batch) =>
                  batch.set(ref, {
                    id: safeId,
                    ownerId: safeUid,
                    ...teacherAdminScope,
                    ...core,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                  })
                );
              }
            }
            if (ops.length > 0) await commitBatchChunks(ops);
          }
          stats.push(stat);
        }

        // 6. Violations
        {
          const stat: SafeMigrationCollectionStats = {
            collection: 'violations',
            label: 'Pelanggaran Ujian',
            sourceCount: inspection.violations.length,
            created: 0,
            updated: 0,
            skippedNewer: 0,
            failed: 0,
            errorSamples: [],
          };
          if (inspection.violations.length > 0) {
            const serverMap = await readServerMap('violations');
            const ops: Array<(batch: WriteBatch) => void> = [];
            for (const log of inspection.violations) {
              const safeId = sanitizeBlueprintId(log.id, 'viol');
              const existing = serverMap.get(safeId);
              const localTs = getLocalRecordTimestampMs(log);
              const cloudTs = getCloudDocTimestampMs(existing);
              if (existing && (cloudTs === 0 || localTs <= cloudTs)) {
                stat.skippedNewer++;
                continue;
              }
              const core = {
                studentId: truncateString(log.studentId || log.nisn || safeId, BLUEPRINT_LIMITS.MAX_ID_LENGTH, safeId),
                studentName: truncateString(log.studentName || 'Siswa', BLUEPRINT_LIMITS.MAX_STUDENT_NAME_LENGTH, 'Siswa'),
                nisn: truncateString(log.nisn || '-', BLUEPRINT_LIMITS.MAX_NISN_LENGTH, '-'),
                kelas: truncateString(log.kelas || '-', BLUEPRINT_LIMITS.MAX_KELAS_LENGTH, '-'),
                token: truncateString(log.token || '-', BLUEPRINT_LIMITS.MAX_TOKEN_LENGTH, '-'),
                roomTitle: truncateString(log.roomTitle || '', BLUEPRINT_LIMITS.MAX_TITLE_LENGTH, ''),
                isBlocked: Boolean(log.isBlocked),
                timestamp: Number.isFinite(Number(log.timestamp)) ? Math.max(0, Math.round(Number(log.timestamp))) : Date.now(),
                type: truncateString(log.type || 'Pindah Tab', 80, 'Pindah Tab'),
                penaltySeconds: Math.min(86400, Math.max(0, Math.round(Number(log.penaltySeconds) || 0))),
              };
              const ref = doc(db, 'violations', safeId);
              if (existing) {
                stat.updated++;
                ops.push((batch) =>
                  batch.update(ref, { ...core, ...scope, updatedAt: serverTimestamp() })
                );
              } else {
                stat.created++;
                ops.push((batch) =>
                  batch.set(ref, {
                    id: safeId,
                    ownerId: safeUid,
                    ...scope,
                    ...core,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                  })
                );
              }
            }
            if (ops.length > 0) await commitBatchChunks(ops);
          }
          stats.push(stat);
        }

        // 7. TeacherAccounts
        {
          const validTeachers = inspection.teachers.filter(
            (t) => t && t.email && String(t.email).includes('@')
          );
          const stat: SafeMigrationCollectionStats = {
            collection: 'teacherAccounts',
            label: 'Akun Guru & Pengawas',
            sourceCount: validTeachers.length,
            created: 0,
            updated: 0,
            skippedNewer: 0,
            failed: 0,
            errorSamples: [],
          };
          if (validTeachers.length > 0) {
            const serverMap = await readServerMap('teacherAccounts');
            const ops: Array<(batch: WriteBatch) => void> = [];
            for (const teacher of validTeachers) {
              const cleanEmail = String(teacher.email).trim().toLowerCase();
              const safeId = sanitizeBlueprintId(
                teacher.id || emailToAllowlistId(cleanEmail),
                'teacher'
              );
              const existing = serverMap.get(safeId);
              const localTs = getLocalRecordTimestampMs(teacher);
              const cloudTs = getCloudDocTimestampMs(existing);
              if (existing && (cloudTs === 0 || localTs <= cloudTs)) {
                stat.skippedNewer++;
                continue;
              }
              const isActive = teacher.status !== 'Nonaktif' && teacher.isActive !== false;
              const core = {
                name: truncateString(teacher.name, BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LENGTH, 'Guru'),
                email: truncateString(cleanEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LENGTH),
                subject: truncateString(teacher.subject || '', 120, ''),
                school: truncateString(teacher.school || '', 160, ''),
                role:
                  teacher.role === 'Admin Sekolah' || teacher.role === 'Pengawas'
                    ? teacher.role
                    : ('Guru Mapel' as const),
                status: isActive ? ('Aktif' as const) : ('Nonaktif' as const),
                isActive,
                source: teacher.source === 'portal_daftar' ? ('portal_daftar' as const) : ('pengaturan' as const),
              };
              const ref = doc(db, 'teacherAccounts', safeId);
              if (existing) {
                stat.updated++;
                ops.push((batch) =>
                  batch.update(ref, { ...core, ...adminOnlyScope, updatedAt: serverTimestamp() })
                );
              } else {
                stat.created++;
                ops.push((batch) =>
                  batch.set(ref, {
                    id: safeId,
                    ownerId: safeUid,
                    ...adminOnlyScope,
                    ...core,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                  })
                );
              }
            }
            if (ops.length > 0) await commitBatchChunks(ops);
          }
          stats.push(stat);
        }

        // 8. RekapMeta
        {
          const entries = Object.entries(inspection.rekapMeta || {});
          const stat: SafeMigrationCollectionStats = {
            collection: 'rekapMeta',
            label: 'Metadata Rekap Nilai',
            sourceCount: entries.length,
            created: 0,
            updated: 0,
            skippedNewer: 0,
            failed: 0,
            errorSamples: [],
          };
          if (entries.length > 0) {
            const serverMap = await readServerMap('rekapMeta');
            const ops: Array<(batch: WriteBatch) => void> = [];
            for (const [metaKey, meta] of entries) {
              const safeId = sanitizeBlueprintId(metaKey, 'meta');
              const existing = serverMap.get(safeId);
              const localTs = getLocalRecordTimestampMs(meta);
              const cloudTs = getCloudDocTimestampMs(existing);
              if (existing && (cloudTs === 0 || localTs <= cloudTs)) {
                stat.skippedNewer++;
                continue;
              }
              const sanitizedItems = Array.isArray(meta.items)
                ? meta.items.slice(0, 500).map((it, idx) => ({
                    id: sanitizeBlueprintId(it?.id || `item_${idx + 1}`, `item_${idx + 1}`),
                    title: truncateString(it?.title || `Soal ${idx + 1}`, 1000, `Soal ${idx + 1}`),
                    type: truncateString(it?.type || 'MULTIPLE_CHOICE', 60, 'MULTIPLE_CHOICE'),
                    points: Math.min(1000, Math.max(0, Number(it?.points) || 0)),
                    ...(Array.isArray(it?.choices) ? { choices: it.choices.slice(0, 20) } : {}),
                  }))
                : undefined;
              const core: Record<string, any> = {
                metaKey: truncateString(metaKey, 160, safeId),
                ...(meta.formId !== undefined ? { formId: truncateString(meta.formId, 160, '') } : {}),
                ...(meta.editUrl !== undefined
                  ? { editUrl: truncateString(meta.editUrl, BLUEPRINT_LIMITS.MAX_URL_LENGTH, '') }
                  : {}),
                ...(meta.title !== undefined
                  ? { title: truncateString(meta.title, BLUEPRINT_LIMITS.MAX_TITLE_LENGTH, '') }
                  : {}),
                ...(typeof meta.lastSyncedAt === 'number' && Number.isFinite(meta.lastSyncedAt)
                  ? { lastSyncedAt: Math.max(0, Math.round(meta.lastSyncedAt)) }
                  : {}),
                ...(typeof meta.maxScore === 'number' && Number.isFinite(meta.maxScore)
                  ? { maxScore: Math.max(0, Number(meta.maxScore)) }
                  : {}),
                ...(typeof meta.shuffleQuestions === 'boolean'
                  ? { shuffleQuestions: meta.shuffleQuestions }
                  : {}),
                ...(typeof meta.shuffleOptions === 'boolean'
                  ? { shuffleOptions: meta.shuffleOptions }
                  : {}),
                ...(sanitizedItems ? { items: sanitizedItems } : {}),
              };
              const ref = doc(db, 'rekapMeta', safeId);
              if (existing) {
                stat.updated++;
                ops.push((batch) =>
                  batch.update(ref, { ...core, ...teacherAdminScope, updatedAt: serverTimestamp() })
                );
              } else {
                stat.created++;
                ops.push((batch) =>
                  batch.set(ref, {
                    id: safeId,
                    ownerId: safeUid,
                    ...teacherAdminScope,
                    ...core,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                  })
                );
              }
            }
            if (ops.length > 0) await commitBatchChunks(ops);
          }
          stats.push(stat);
        }

        // 9. SchoolPreferences & WebAppSettings (non-destructive: only create or fill missing)
        if (inspection.schoolPreferences) {
          const prefRef = doc(db, 'schoolPreferences', 'primary');
          const prefSnap = await getDocFromServer(prefRef);
          if (!prefSnap.exists()) {
            await syncSchoolPreferencesToCloud(inspection.schoolPreferences);
          }
        }
        if (
          inspection.webAppSettings &&
          (inspection.webAppSettings.webAppUrl || inspection.webAppSettings.customCodeGs)
        ) {
          const webRef = doc(db, 'webAppSettings', 'primary');
          const webSnap = await getDocFromServer(webRef);
          if (!webSnap.exists()) {
            await syncWebAppSettingsToCloud(inspection.webAppSettings);
          }
        }

        const totalCreated = stats.reduce((a, s) => a + s.created, 0);
        const totalUpdated = stats.reduce((a, s) => a + s.updated, 0);
        const totalSkippedNewer = stats.reduce((a, s) => a + s.skippedNewer, 0);
        const totalFailed = stats.reduce((a, s) => a + s.failed, 0);

        const summaryText = `Migrasi aman selesai: ${totalCreated} dibuat, ${totalUpdated} diperbarui, ${totalSkippedNewer} dipertahankan (lebih baru/sudah ada di Cloud), ${totalFailed} gagal.`;
        await writeActivityLog(safeUid, 'MIGRATION_LEGACY_RUN', 'systemSettings', 'primary', summaryText);
        recordConfirmedSyncSuccess(summaryText);

        return {
          id: `mig_${Date.now()}`,
          executedAt,
          actorEmail,
          success: totalFailed === 0,
          message: summaryText,
          backupFileName: options.backupFileName,
          stats,
          totalSource: inspection.totalPrimaryRecords,
          totalCreated,
          totalUpdated,
          totalSkippedNewer,
          totalFailed,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.WRITE, 'safe_legacy_migration');
        return makeEmptyReport(
          err instanceof Error
            ? `Migrasi gagal: ${err.message}. Data lokal tetap utuh.`
            : 'Migrasi ke Cloud Firestore gagal. Data lokal tetap utuh.'
        );
      } finally {
        endSync();
      }
    },
    [
      user,
      isPrimaryAdmin,
      verifyCloudPersistence,
      getOperationalSharedFields,
      getTeacherAdminSharedFields,
      getAdminOnlySharedFields,
      beginSync,
      endSync,
      commitBatchChunks,
      syncSchoolPreferencesToCloud,
      syncWebAppSettingsToCloud,
      writeActivityLog,
      recordConfirmedSyncSuccess,
      reportNonFatalSyncError,
    ]
  );

  const verifyLegacyMigrationOnServer = useCallback(
    async (inspection: FullLegacyStorageInspection): Promise<MigrationVerificationReport> => {
      const verifiedAt = new Date().toISOString();
      const actorEmail = (user?.email || BOOTSTRAPPED_ADMIN_EMAIL).toLowerCase();
      if (!user || !user.emailVerified || !isPrimaryAdmin) {
        return {
          verifiedAt,
          actorEmail,
          verified: false,
          message: 'Hanya Administrator Utama Google Firebase yang dapat memverifikasi data di server.',
          checks: [],
        };
      }

      const online = await verifyCloudPersistence();
      if (!online) {
        return {
          verifiedAt,
          actorEmail,
          verified: false,
          message: 'Perangkat sedang offline. Verifikasi langsung ke server Cloud Firestore dibatalkan.',
          checks: [],
        };
      }

      const safeUid = sanitizeBlueprintId(user.uid, 'admin');
      beginSync();
      try {
        const fetchServerCollection = async (colName: string) => {
          const snap = await getDocsFromServer(collection(db, colName));
          const map = new Map<string, Record<string, any>>();
          snap.docs.forEach((d) => map.set(d.id, d.data()));
          return map;
        };

        const [
          stuMap,
          bankMap,
          examMap,
          resMap,
          mfMap,
          violMap,
          teacherMap,
          rekapMap,
        ] = await Promise.all([
          fetchServerCollection('students'),
          fetchServerCollection('questionBanks'),
          fetchServerCollection('exams'),
          fetchServerCollection('examResults'),
          fetchServerCollection('manualForms'),
          fetchServerCollection('violations'),
          fetchServerCollection('teacherAccounts'),
          fetchServerCollection('rekapMeta'),
        ]);

        const checks: CollectionParityCheck[] = [];

        // 1. Students parity
        {
          const missingIds: string[] = [];
          const mismatchedFields: string[] = [];
          for (const s of inspection.students) {
            const safeId = sanitizeBlueprintId(s.id, 'stu');
            const docData = stuMap.get(safeId);
            if (!docData) {
              missingIds.push(safeId);
            } else if (!docData.name || !docData.nisn) {
              mismatchedFields.push(`${safeId}: name/nisn kosong`);
            }
          }
          checks.push({
            collection: 'students',
            label: 'Peserta Didik',
            sourceCount: inspection.students.length,
            cloudServerCount: stuMap.size,
            missingIds,
            mismatchedFields,
            passed: missingIds.length === 0 && mismatchedFields.length === 0,
          });
        }

        // 2. QuestionBanks parity
        {
          const missingIds: string[] = [];
          const mismatchedFields: string[] = [];
          for (const pkg of inspection.questionBanks) {
            const safeId = sanitizeBlueprintId(pkg.id, 'bank');
            const docData = bankMap.get(safeId);
            if (!docData) {
              missingIds.push(safeId);
            } else {
              if (!docData.title) mismatchedFields.push(`${safeId}: title kosong`);
              const expectedCount = Array.isArray(pkg.questions) ? pkg.questions.length : 0;
              if (expectedCount > 0) {
                const itemsSnap = await getDocsFromServer(
                  collection(db, 'questionBanks', safeId, 'items')
                );
                if (itemsSnap.size === 0 && Number(docData.questionCount || 0) === 0) {
                  mismatchedFields.push(`${safeId}: butir soal belum tersimpan`);
                }
              }
            }
          }
          checks.push({
            collection: 'questionBanks',
            label: 'Bank Soal & Butir Soal',
            sourceCount: inspection.questionBanks.length,
            cloudServerCount: bankMap.size,
            missingIds,
            mismatchedFields,
            passed: missingIds.length === 0 && mismatchedFields.length === 0,
          });
        }

        // 3. Exams parity
        {
          const missingIds: string[] = [];
          const mismatchedFields: string[] = [];
          for (const ex of inspection.exams) {
            const safeToken = sanitizeBlueprintToken(ex.token);
            const docData = examMap.get(safeToken);
            if (!docData) {
              missingIds.push(safeToken);
            } else if (!docData.token) {
              mismatchedFields.push(`${safeToken}: token kosong`);
            }
          }
          checks.push({
            collection: 'exams',
            label: 'Ujian & Token Ujian',
            sourceCount: inspection.exams.length,
            cloudServerCount: examMap.size,
            missingIds,
            mismatchedFields,
            passed: missingIds.length === 0 && mismatchedFields.length === 0,
          });
        }

        // 4. ExamResults parity
        {
          const missingIds: string[] = [];
          const mismatchedFields: string[] = [];
          for (const r of inspection.examResults) {
            const safeId = sanitizeBlueprintId(r.id, 'res');
            const docData = resMap.get(safeId);
            if (!docData) {
              missingIds.push(safeId);
            } else if (typeof docData.score !== 'number') {
              mismatchedFields.push(`${safeId}: nilai invalid`);
            }
          }
          checks.push({
            collection: 'examResults',
            label: 'Hasil Ujian & Nilai',
            sourceCount: inspection.examResults.length,
            cloudServerCount: resMap.size,
            missingIds,
            mismatchedFields,
            passed: missingIds.length === 0 && mismatchedFields.length === 0,
          });
        }

        // 5. ManualForms parity
        {
          const validForms = inspection.manualForms.filter((f) => Boolean(f && f.url));
          const missingIds: string[] = [];
          const mismatchedFields: string[] = [];
          for (const f of validForms) {
            const safeId = sanitizeBlueprintId(f.id, 'gform');
            const docData = mfMap.get(safeId);
            if (!docData) missingIds.push(safeId);
            else if (!docData.url) mismatchedFields.push(`${safeId}: url kosong`);
          }
          checks.push({
            collection: 'manualForms',
            label: 'Tautan Google Forms',
            sourceCount: validForms.length,
            cloudServerCount: mfMap.size,
            missingIds,
            mismatchedFields,
            passed: missingIds.length === 0 && mismatchedFields.length === 0,
          });
        }

        // 6. Violations parity
        {
          const missingIds: string[] = [];
          for (const v of inspection.violations) {
            const safeId = sanitizeBlueprintId(v.id, 'viol');
            if (!violMap.has(safeId)) missingIds.push(safeId);
          }
          checks.push({
            collection: 'violations',
            label: 'Pelanggaran Ujian',
            sourceCount: inspection.violations.length,
            cloudServerCount: violMap.size,
            missingIds,
            mismatchedFields: [],
            passed: missingIds.length === 0,
          });
        }

        // 7. TeacherAccounts parity
        {
          const validTeachers = inspection.teachers.filter(
            (t) => t && t.email && String(t.email).includes('@')
          );
          const missingIds: string[] = [];
          for (const t of validTeachers) {
            const cleanEmail = String(t.email).trim().toLowerCase();
            const safeId = sanitizeBlueprintId(
              t.id || emailToAllowlistId(cleanEmail),
              'teacher'
            );
            if (!teacherMap.has(safeId)) missingIds.push(safeId);
          }
          checks.push({
            collection: 'teacherAccounts',
            label: 'Akun Guru & Pengawas',
            sourceCount: validTeachers.length,
            cloudServerCount: teacherMap.size,
            missingIds,
            mismatchedFields: [],
            passed: missingIds.length === 0,
          });
        }

        // 8. RekapMeta parity
        {
          const rekapEntries = Object.keys(inspection.rekapMeta || {});
          const missingIds: string[] = [];
          for (const k of rekapEntries) {
            const safeId = sanitizeBlueprintId(k, 'meta');
            if (!rekapMap.has(safeId)) missingIds.push(safeId);
          }
          checks.push({
            collection: 'rekapMeta',
            label: 'Metadata Rekap Nilai',
            sourceCount: rekapEntries.length,
            cloudServerCount: rekapMap.size,
            missingIds,
            mismatchedFields: [],
            passed: missingIds.length === 0,
          });
        }

        const verified = checks.every((c) => c.passed);

        if (verified) {
          const settingsRef = doc(db, 'systemSettings', 'primary');
          await updateDoc(settingsRef, {
            migrationApproved: true,
            updatedByUid: safeUid,
            updatedAt: serverTimestamp(),
          });
          setSystemSettings((prev) =>
            prev ? { ...prev, migrationApproved: true, updatedByUid: safeUid } : prev
          );
        }

        const passedCount = checks.filter((c) => c.passed).length;
        const msg = verified
          ? `Verifikasi server BERHASIL (${passedCount}/${checks.length} koleksi cocok). Data Cloud Firestore terkonfirmasi lengkap.`
          : `Verifikasi server menemukan selisih (${passedCount}/${checks.length} koleksi cocok). Data lokal tetap dipertahankan.`;

        await writeActivityLog(safeUid, 'MIGRATION_LEGACY_VERIFY', 'systemSettings', 'primary', msg);
        if (verified) recordConfirmedSyncSuccess(msg);

        return {
          verifiedAt,
          actorEmail,
          verified,
          message: msg,
          checks,
        };
      } catch (err) {
        reportNonFatalSyncError(err, OperationType.GET, 'verify_legacy_migration');
        return {
          verifiedAt,
          actorEmail,
          verified: false,
          message: 'Gagal memverifikasi data langsung dari server Cloud Firestore.',
          checks: [],
        };
      } finally {
        endSync();
      }
    },
    [
      user,
      isPrimaryAdmin,
      verifyCloudPersistence,
      beginSync,
      endSync,
      writeActivityLog,
      recordConfirmedSyncSuccess,
      reportNonFatalSyncError,
    ]
  );

  const syncState: CloudSyncState = isOffline
    ? 'offline'
    : pendingOpsCount > 0
      ? 'syncing'
      : syncError
        ? 'error'
        : lastConfirmedSyncAt
          ? 'success'
          : 'connected';

  const syncStatusLabel =
    syncState === 'offline'
      ? 'Perangkat sedang offline'
      : syncState === 'syncing'
        ? 'Sedang menyinkronkan'
        : syncState === 'error'
          ? 'Sinkronisasi gagal'
          : syncState === 'success'
            ? 'Sinkronisasi berhasil'
            : 'Terhubung ke Cloud Firestore';

  return (
    <FirebaseContext.Provider
      value={{
        user,
        isAuthReady,
        isSignedIn: Boolean(user && user.emailVerified && isAllowed),
        isAllowed,
        isPrimaryAdmin,
        firebaseUserRole,
        firebaseUserProfile,
        cloudUserProfiles,
        primaryAdminUid: systemSettings?.updatedByUid || (isPrimaryAdmin && user ? user.uid : null),
        isOffline,
        isSigningIn,
        authError,
        syncError,
        systemSettings,
        webAppSettings,
        allowedAccounts,
        collectionCounts,
        cloudStudents,
        cloudQuestionBanks,
        cloudExams,
        cloudExamResults,
        cloudManualForms,
        cloudViolations,
        cloudRekapMetaMap,
        cloudTeacherAccounts,
        cloudSchoolPreferences,
        hasHydratedWebAppSettings,
        hasHydratedStudents,
        hasHydratedQuestionBanks,
        hasHydratedExams,
        hasHydratedExamResults,
        hasHydratedManualForms,
        hasHydratedViolations,
        hasHydratedRekapMeta,
        hasHydratedTeacherAccounts,
        hasHydratedSchoolPreferences,
        isCloudHydrated:
          hasHydratedWebAppSettings &&
          hasHydratedSchoolPreferences &&
          hasHydratedStudents &&
          hasHydratedQuestionBanks &&
          hasHydratedExams &&
          hasHydratedExamResults &&
          hasHydratedManualForms &&
          hasHydratedViolations &&
          hasHydratedRekapMeta &&
          hasHydratedTeacherAccounts,
        isSyncingToCloud: pendingOpsCount > 0,
        syncState,
        syncStatusLabel,
        lastSyncNotice,
        lastConfirmedSyncAt,
        cloudMigrationLogs,
        verifyCloudPersistence,
        signInWithGoogle,
        getLastAuthError,
        signOutFirebase,
        addAllowedAccount,
        toggleAllowedAccount,
        removeAllowedAccount,
        updateUserProfileAccess,
        updatePrimaryAdminSettings,
        syncWebAppSettingsToCloud,
        syncStudentToCloud,
        syncStudentsBatchToCloud,
        deleteStudentFromCloud,
        clearStudentsInCloud,
        syncQuestionBankToCloud,
        syncQuestionBanksBatchToCloud,
        deleteQuestionBankFromCloud,
        clearQuestionBanksInCloud,
        syncExamToCloud,
        syncExamsBatchToCloud,
        deleteExamFromCloud,
        clearExamsInCloud,
        syncExamResultToCloud,
        syncExamResultsBatchToCloud,
        deleteExamResultFromCloud,
        clearExamResultsInCloud,
        syncManualFormToCloud,
        syncManualFormsBatchToCloud,
        deleteManualFormFromCloud,
        clearManualFormsInCloud,
        syncViolationToCloud,
        syncViolationsBatchToCloud,
        deleteViolationFromCloud,
        clearViolationsInCloud,
        upsertRekapMetaToCloud,
        deleteRekapMetaFromCloud,
        clearRekapMetaInCloud,
        syncTeacherAccountToCloud,
        syncTeacherAccountsBatchToCloud,
        deleteTeacherAccountFromCloud,
        syncSchoolPreferencesToCloud,
        migrateLegacyDataToCloud,
        runSafeLegacyMigration,
        verifyLegacyMigrationOnServer,
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
};
