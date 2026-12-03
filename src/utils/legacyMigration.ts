import type {
  ExamParticipantRecord,
  ManagedTokenEntry,
  QuestionPackage,
  StudentScoreRecord,
  StudentViolationLog,
  TeacherAccount,
} from '../types';
import {
  LEGACY_PERMANENT_STORAGE_KEYS,
  readLegacyPermanentLocalStorage,
  type LegacyPermanentStorageKey,
  type OutboxManualFormEntry,
  type OutboxRekapMetaEntry,
  type OutboxSchoolPreferencesPatch,
  type OutboxWebAppSettings,
} from './tempSyncOutbox';

export const MIGRATION_BACKUP_META_KEY = 'soalpintar_migration_backup_meta_v1';
export const MIGRATION_AUDIT_LOGS_KEY = 'soalpintar_migration_logs_v1';

export const EXTENDED_LEGACY_STORAGE_KEYS = [
  ...LEGACY_PERMANENT_STORAGE_KEYS,
  'soalpintar_rekap_form_meta_v1',
] as const;

export interface FullLegacyStorageInspection {
  students: ExamParticipantRecord[];
  questionBanks: QuestionPackage[];
  questionItemsCount: number;
  exams: ManagedTokenEntry[];
  examResults: StudentScoreRecord[];
  teachers: TeacherAccount[];
  violations: StudentViolationLog[];
  manualForms: OutboxManualFormEntry[];
  rekapMeta: Record<string, OutboxRekapMetaEntry>;
  schoolPreferences: OutboxSchoolPreferencesPatch | null;
  webAppSettings: OutboxWebAppSettings | null;
  presentLegacyKeys: LegacyPermanentStorageKey[];
  totalPrimaryRecords: number;
}

export interface LegacyBackupMeta {
  createdAt: string;
  fileName: string;
  totalRecords: number;
  counts: {
    students: number;
    questionBanks: number;
    questionItems: number;
    exams: number;
    examResults: number;
    teachers: number;
    violations: number;
    manualForms: number;
    rekapMeta: number;
    hasSchoolPreferences: boolean;
    hasWebAppSettings: boolean;
  };
}

export interface SafeMigrationCollectionStats {
  collection: string;
  label: string;
  sourceCount: number;
  created: number;
  updated: number;
  skippedNewer: number;
  failed: number;
  errorSamples: string[];
}

export interface SafeMigrationRunReport {
  id: string;
  executedAt: string;
  actorEmail: string;
  success: boolean;
  message: string;
  backupFileName?: string;
  stats: SafeMigrationCollectionStats[];
  totalSource: number;
  totalCreated: number;
  totalUpdated: number;
  totalSkippedNewer: number;
  totalFailed: number;
}

export interface CollectionParityCheck {
  collection: string;
  label: string;
  sourceCount: number;
  cloudServerCount: number;
  missingIds: string[];
  mismatchedFields: string[];
  passed: boolean;
}

export interface MigrationVerificationReport {
  verifiedAt: string;
  actorEmail: string;
  verified: boolean;
  message: string;
  checks: CollectionParityCheck[];
}

export interface MigrationAuditLogEntry {
  id: string;
  timestamp: string;
  type: 'backup' | 'migrate' | 'verify' | 'purge_local';
  actorEmail: string;
  success: boolean;
  summary: string;
  details?: SafeMigrationRunReport | MigrationVerificationReport | LegacyBackupMeta;
}

function safeJsonParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function getLocalRecordTimestampMs(record: any): number {
  if (!record || typeof record !== 'object') return 0;
  const candidates = [
    record.updatedAt,
    record.submittedTimestamp,
    record.lastSyncedAt,
    record.timestamp,
    record.createdAt,
  ];
  for (const cand of candidates) {
    if (typeof cand === 'number' && Number.isFinite(cand) && cand > 0) {
      return cand;
    }
    if (typeof cand === 'string' && cand.trim()) {
      const parsed = Date.parse(cand);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return 0;
}

export function getCloudDocTimestampMs(data: Record<string, any> | undefined): number {
  if (!data || typeof data !== 'object') return 0;
  const candidates = [data.updatedAt, data.createdAt, data.submittedTimestamp, data.lastSyncedAt];
  for (const cand of candidates) {
    if (!cand) continue;
    if (typeof (cand as { toMillis?: () => number }).toMillis === 'function') {
      try {
        const ms = (cand as { toMillis: () => number }).toMillis();
        if (Number.isFinite(ms) && ms > 0) return ms;
      } catch {
        // Continue checking fallback fields
      }
    }
    if (typeof cand === 'number' && Number.isFinite(cand) && cand > 0) {
      return cand;
    }
    if (typeof cand === 'string' && cand.trim()) {
      const parsed = Date.parse(cand);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return 0;
}

export function inspectLegacyLocalData(): FullLegacyStorageInspection {
  const base = readLegacyPermanentLocalStorage();

  const presentLegacyKeys: LegacyPermanentStorageKey[] = [];
  if (typeof window !== 'undefined') {
    for (const key of LEGACY_PERMANENT_STORAGE_KEYS) {
      try {
        const raw = localStorage.getItem(key);
        if (raw !== null && raw.trim() !== '' && raw.trim() !== '[]') {
          presentLegacyKeys.push(key);
        }
      } catch {
        // Ignore storage read error
      }
    }
  }

  let rekapMeta: Record<string, OutboxRekapMetaEntry> = {};
  let schoolPreferences: OutboxSchoolPreferencesPatch | null = null;
  let webAppSettings: OutboxWebAppSettings | null = null;

  if (typeof window !== 'undefined') {
    try {
      const rawRekap = safeJsonParse<Record<string, OutboxRekapMetaEntry>>(
        localStorage.getItem('soalpintar_rekap_form_meta_v1'),
        {}
      );
      if (rawRekap && typeof rawRekap === 'object' && !Array.isArray(rawRekap)) {
        rekapMeta = rawRekap;
      }

      const prefPatch: OutboxSchoolPreferencesPatch = {};
      let hasPref = false;

      const dismissed = safeJsonParse<unknown>(
        localStorage.getItem('soalpintar_dismissed_live_tokens_v1'),
        null
      );
      if (Array.isArray(dismissed) && dismissed.length > 0) {
        prefPatch.dismissedLiveTokens = dismissed.map((x) => String(x || '').toUpperCase()).filter(Boolean);
        hasPref = true;
      }

      const hiddenForms = safeJsonParse<unknown>(
        localStorage.getItem('soalpintar_rekap_hidden_forms_v1'),
        null
      );
      if (Array.isArray(hiddenForms) && hiddenForms.length > 0) {
        prefPatch.hiddenFormKeys = hiddenForms.map((x) => String(x || '').trim()).filter(Boolean);
        hasPref = true;
      }

      const uts = safeJsonParse<any>(localStorage.getItem('soalpintar_uts_schedule_v1'), null);
      if (uts && typeof uts === 'object') {
        prefPatch.utsSchedule = {
          utsScheduled: Boolean(uts.utsScheduled),
          utsDate: String(uts.utsDate || ''),
          utsStudentCount: String(uts.utsStudentCount || ''),
          utsNotes: String(uts.utsNotes || ''),
        };
        hasPref = true;
      }

      const printMeta = safeJsonParse<any>(
        localStorage.getItem('soalpintar_rekap_print_meta_v1'),
        null
      );
      if (printMeta && typeof printMeta === 'object') {
        prefPatch.printMeta = {
          schoolName: String(printMeta.schoolName || ''),
          academicYear: String(printMeta.academicYear || ''),
          city: String(printMeta.city || ''),
          printDate: String(printMeta.printDate || ''),
          principalName: String(printMeta.principalName || ''),
          principalNip: String(printMeta.principalNip || ''),
          subjectTeacherName: String(printMeta.subjectTeacherName || ''),
          subjectTeacherNip: String(printMeta.subjectTeacherNip || ''),
        };
        hasPref = true;
      }

      const archiveCfg = safeJsonParse<any>(
        localStorage.getItem('soalpintar_auto_archive_config_v1'),
        null
      );
      if (archiveCfg && typeof archiveCfg === 'object') {
        prefPatch.autoArchiveConfig = {
          enabled: Boolean(archiveCfg.enabled),
          frequency: archiveCfg.frequency || 'daily',
          retentionDays: Number(archiveCfg.retentionDays) || 30,
          includePackages: Boolean(archiveCfg.includePackages ?? true),
          includeParticipants: Boolean(archiveCfg.includeParticipants ?? true),
          includeTokens: Boolean(archiveCfg.includeTokens ?? true),
          includeScores: Boolean(archiveCfg.includeScores ?? true),
          includeViolations: Boolean(archiveCfg.includeViolations ?? true),
          ...(archiveCfg.lastArchivedAt ? { lastArchivedAt: String(archiveCfg.lastArchivedAt) } : {}),
        };
        hasPref = true;
      }

      const driveUrl = localStorage.getItem('soalpintar_backup_drive_folder_v1');
      if (driveUrl && driveUrl.trim()) {
        prefPatch.driveBackupFolderUrl = driveUrl.trim();
        hasPref = true;
      }

      if (hasPref) {
        schoolPreferences = prefPatch;
      }

      const gasUrl = localStorage.getItem('soalpintar_gas_webapp_url') || '';
      const gasCode = localStorage.getItem('soalpintar_gas_custom_code_gs') || '';
      const gasGuru = localStorage.getItem('soalpintar_gas_guru_name') || '';
      if (gasUrl || gasCode || gasGuru) {
        webAppSettings = {
          webAppUrl: gasUrl,
          guruName: gasGuru || 'Apendi Mukdor, S.Pd.',
          shuffleQuestions: localStorage.getItem('soalpintar_gas_shuffle_q') !== 'false',
          shuffleOptions: localStorage.getItem('soalpintar_gas_shuffle_o') === 'true',
          customCodeGs: gasCode,
        };
      }
    } catch {
      // Ignore secondary storage errors
    }
  }

  const questionItemsCount = base.packages.reduce(
    (acc, pkg) => acc + (Array.isArray(pkg?.questions) ? pkg.questions.length : 0),
    0
  );
  const rekapCount = Object.keys(rekapMeta).length;
  const totalPrimaryRecords =
    base.participants.length +
    base.packages.length +
    base.tokens.length +
    base.scores.length +
    base.teachers.length +
    base.violations.length +
    base.manualForms.length +
    rekapCount;

  return {
    students: base.participants,
    questionBanks: base.packages,
    questionItemsCount,
    exams: base.tokens,
    examResults: base.scores,
    teachers: base.teachers,
    violations: base.violations,
    manualForms: base.manualForms,
    rekapMeta,
    schoolPreferences,
    webAppSettings,
    presentLegacyKeys,
    totalPrimaryRecords,
  };
}

export function buildLegacyPreMigrationBackupPayload(
  inspection: FullLegacyStorageInspection,
  actorEmail: string
) {
  const createdAt = new Date().toISOString();
  const fileName = `cbtpan-cadangan-data-lama-${createdAt.slice(0, 19).replace(/[:T]/g, '-')}.json`;
  const payload = {
    app: 'CBTPAN-SMPN1PABEDILAN (Soalpintar.ai)',
    schemaVersion: 'migration_backup_v1',
    createdAt,
    createdBy: actorEmail,
    counts: {
      students: inspection.students.length,
      questionBanks: inspection.questionBanks.length,
      questionItems: inspection.questionItemsCount,
      exams: inspection.exams.length,
      examResults: inspection.examResults.length,
      teachers: inspection.teachers.length,
      violations: inspection.violations.length,
      manualForms: inspection.manualForms.length,
      rekapMeta: Object.keys(inspection.rekapMeta).length,
      hasSchoolPreferences: Boolean(inspection.schoolPreferences),
      hasWebAppSettings: Boolean(inspection.webAppSettings),
    },
    data: {
      participants: inspection.students,
      packages: inspection.questionBanks,
      tokens: inspection.exams,
      scores: inspection.examResults,
      teachers: inspection.teachers,
      violations: inspection.violations,
      manualForms: inspection.manualForms,
      rekapMeta: inspection.rekapMeta,
      schoolPreferences: inspection.schoolPreferences,
      webAppSettings: inspection.webAppSettings,
    },
  };

  const meta: LegacyBackupMeta = {
    createdAt,
    fileName,
    totalRecords: inspection.totalPrimaryRecords,
    counts: payload.counts,
  };

  return {
    fileName,
    jsonString: JSON.stringify(payload, null, 2),
    meta,
  };
}

export function triggerLegacyJsonDownload(jsonString: string, fileName: string): void {
  if (typeof window === 'undefined') return;
  const blob = new Blob([jsonString], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function readLegacyBackupMeta(): LegacyBackupMeta | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(MIGRATION_BACKUP_META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.createdAt ? (parsed as LegacyBackupMeta) : null;
  } catch {
    return null;
  }
}

export function saveLegacyBackupMeta(meta: LegacyBackupMeta): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(MIGRATION_BACKUP_META_KEY, JSON.stringify(meta));
  } catch {
    // Ignore storage error
  }
}

export function readMigrationAuditLogs(): MigrationAuditLogEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(MIGRATION_AUDIT_LOGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MigrationAuditLogEntry[]) : [];
  } catch {
    return [];
  }
}

export function appendMigrationAuditLog(entry: MigrationAuditLogEntry): MigrationAuditLogEntry[] {
  const existing = readMigrationAuditLogs();
  const next = [entry, ...existing.filter((x) => x.id !== entry.id)].slice(0, 40);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(MIGRATION_AUDIT_LOGS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage error
    }
  }
  return next;
}
