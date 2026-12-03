import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Database,
  HardDrive,
  Archive,
  FolderOpen,
  Download,
  Upload,
  RefreshCw,
  Check,
  CheckCircle2,
  CloudUpload,
  FileClock,
  ShieldCheck,
  ExternalLink,
  Settings,
  Trash2,
  AlertTriangle,
  X,
} from 'lucide-react';
import {
  QuestionPackage,
  StudentScoreRecord,
  StudentViolationLog,
  ManagedTokenEntry,
  ExamParticipantRecord,
} from '../types';
import { ManualGoogleFormEntry } from './GoogleFormsView';
import { parseResponseJsonSafe } from '../utils/safeFetchJson';
import { useFirebase } from '../contexts/FirebaseContext';
import { purgeLegacyPermanentLocalStorage } from '../utils/tempSyncOutbox';
import {
  appendMigrationAuditLog,
  buildLegacyPreMigrationBackupPayload,
  inspectLegacyLocalData,
  readLegacyBackupMeta,
  readMigrationAuditLogs,
  saveLegacyBackupMeta,
  triggerLegacyJsonDownload,
  type FullLegacyStorageInspection,
  type LegacyBackupMeta,
  type MigrationAuditLogEntry,
  type MigrationVerificationReport,
  type SafeMigrationRunReport,
} from '../utils/legacyMigration';

const AUTO_ARCHIVE_CONFIG_KEY = 'soalpintar_auto_archive_config_v1';
const ARCHIVE_HISTORY_KEY = 'soalpintar_archive_history_v1';
const DRIVE_BACKUP_FOLDER_KEY = 'soalpintar_backup_drive_folder_v1';

export interface AutoArchiveConfig {
  enabled: boolean;
  frequency: 'after_exam' | 'daily' | 'weekly' | 'manual';
  retentionDays: number; // 7 | 30 | 90 | 0 (all)
  includePackages: boolean;
  includeParticipants: boolean;
  includeTokens: boolean;
  includeScores: boolean;
  includeViolations: boolean;
  lastArchivedAt?: string;
}

interface ArchiveSnapshotMeta {
  id: string;
  createdAt: string;
  trigger: 'auto' | 'manual';
  counts: {
    packages: number;
    participants: number;
    tokens: number;
    scores: number;
    violations: number;
  };
  sizeKb: string;
  payloadJson?: string;
}

interface DeviceStorageStats {
  localStorageKb: number;
  localStorageQuotaKb: number;
  breakdown: Array<{ label: string; kb: number }>;
  deviceUsageMb: number | null;
  deviceQuotaMb: number | null;
  devicePercent: number | null;
  persisted: boolean | null;
  deviceMemoryGb: number | null;
}

interface RestorePreviewState {
  fileName: string;
  exportedAt?: string;
  packages?: QuestionPackage[];
  participants?: ExamParticipantRecord[];
  tokens?: ManagedTokenEntry[];
  scores?: StudentScoreRecord[];
  violations?: StudentViolationLog[];
  manualForms?: ManualGoogleFormEntry[];
}

export interface DatabaseBackupViewProps {
  teacherName?: string;
  packages: QuestionPackage[];
  scores: StudentScoreRecord[];
  violations: StudentViolationLog[];
  manualForms: ManualGoogleFormEntry[];
  tokens: ManagedTokenEntry[];
  participants: ExamParticipantRecord[];
  webAppUrl?: string;
  defaultDriveFolderUrl?: string;
  cloudArchiveConfig?: AutoArchiveConfig | null;
  cloudDriveFolderUrl?: string;
  onUpdateArchiveConfig?: (next: AutoArchiveConfig) => void;
  onUpdateDriveFolderUrl?: (url: string) => void;
  onNavigate?: (tabId: string) => void;
  onLegacyDataPurged?: () => void;
  onRestoreBackup: (data: {
    packages?: QuestionPackage[];
    scores?: StudentScoreRecord[];
    violations?: StudentViolationLog[];
    manualForms?: ManualGoogleFormEntry[];
    tokens?: ManagedTokenEntry[];
    participants?: ExamParticipantRecord[];
  }) => Promise<void> | void;
}

const DEFAULT_ARCHIVE_CONFIG: AutoArchiveConfig = {
  enabled: true,
  frequency: 'daily',
  retentionDays: 30,
  includePackages: true,
  includeParticipants: true,
  includeTokens: true,
  includeScores: true,
  includeViolations: true,
};

function sanitizeExternalHttpUrl(raw: string, fallback = 'https://drive.google.com'): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  return fallback;
}

function formatSizeMb(bytes: number): number {
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

export const DatabaseBackupView: React.FC<DatabaseBackupViewProps> = ({
  teacherName = 'Admin Sekolah',
  packages,
  scores,
  violations,
  manualForms,
  tokens,
  participants,
  webAppUrl = '',
  defaultDriveFolderUrl = 'https://drive.google.com',
  cloudArchiveConfig,
  cloudDriveFolderUrl,
  onUpdateArchiveConfig,
  onUpdateDriveFolderUrl,
  onNavigate,
  onLegacyDataPurged,
  onRestoreBackup,
}) => {
  const {
    user: firebaseUser,
    isSignedIn: isFirebaseSignedIn,
    isPrimaryAdmin: isFirebasePrimaryAdmin,
    isOffline: isFirebaseOffline,
    syncStatusLabel,
    cloudMigrationLogs,
    runSafeLegacyMigration,
    verifyLegacyMigrationOnServer,
  } = useFirebase();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isRefreshingStorage, setIsRefreshingStorage] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [restorePreview, setRestorePreview] = useState<RestorePreviewState | null>(null);

  // Safe Admin-Approved Legacy Migration states
  const [legacyInspection, setLegacyInspection] = useState<FullLegacyStorageInspection>(() =>
    inspectLegacyLocalData()
  );
  const [legacyBackupMeta, setLegacyBackupMeta] = useState<LegacyBackupMeta | null>(() =>
    readLegacyBackupMeta()
  );
  const [adminApprovedMigration, setAdminApprovedMigration] = useState(false);
  const [isBackingUpLegacy, setIsBackingUpLegacy] = useState(false);
  const [isMigratingLegacy, setIsMigratingLegacy] = useState(false);
  const [isVerifyingLegacy, setIsVerifyingLegacy] = useState(false);
  const [migrationRunReport, setMigrationRunReport] = useState<SafeMigrationRunReport | null>(null);
  const [verificationReport, setVerificationReport] = useState<MigrationVerificationReport | null>(
    null
  );
  const [migrationAuditLogs, setMigrationAuditLogs] = useState<MigrationAuditLogEntry[]>(() =>
    readMigrationAuditLogs()
  );
  const [showMigrationLogModal, setShowMigrationLogModal] = useState(false);
  const [showPurgeConfirmModal, setShowPurgeConfirmModal] = useState(false);
  const [adminConfirmedPurge, setAdminConfirmedPurge] = useState(false);

  const [storageStats, setStorageStats] = useState<DeviceStorageStats>({
    localStorageKb: 0,
    localStorageQuotaKb: 5120,
    breakdown: [],
    deviceUsageMb: null,
    deviceQuotaMb: null,
    devicePercent: null,
    persisted: null,
    deviceMemoryGb: null,
  });

  const [archiveConfig, setArchiveConfig] = useState<AutoArchiveConfig>(() => {
    if (cloudArchiveConfig) return { ...DEFAULT_ARCHIVE_CONFIG, ...cloudArchiveConfig };
    try {
      const raw = localStorage.getItem(AUTO_ARCHIVE_CONFIG_KEY);
      if (raw) {
        return { ...DEFAULT_ARCHIVE_CONFIG, ...JSON.parse(raw) };
      }
    } catch {
      // Ignore parse error
    }
    return DEFAULT_ARCHIVE_CONFIG;
  });

  const archiveConfigRef = useRef<AutoArchiveConfig>(archiveConfig);
  useEffect(() => {
    archiveConfigRef.current = archiveConfig;
  }, [archiveConfig]);

  const updateArchiveConfig = useCallback(
    (updater: (prev: AutoArchiveConfig) => AutoArchiveConfig) => {
      const next = updater(archiveConfigRef.current);
      archiveConfigRef.current = next;
      setArchiveConfig(next);
      onUpdateArchiveConfig?.(next);
    },
    [onUpdateArchiveConfig]
  );

  const [archiveHistory, setArchiveHistory] = useState<ArchiveSnapshotMeta[]>(() => {
    try {
      const raw = localStorage.getItem(ARCHIVE_HISTORY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const stripped: ArchiveSnapshotMeta[] = parsed.map((item: any) => ({
            id: String(item.id || `arc-${Date.now()}`),
            createdAt: String(item.createdAt || new Date().toISOString()),
            trigger: item.trigger === 'auto' ? 'auto' : 'manual',
            counts: {
              packages: Number(item?.counts?.packages) || 0,
              participants: Number(item?.counts?.participants) || 0,
              tokens: Number(item?.counts?.tokens) || 0,
              scores: Number(item?.counts?.scores) || 0,
              violations: Number(item?.counts?.violations) || 0,
            },
            sizeKb: String(item.sizeKb || '0.0'),
          }));
          if (parsed.some((item: any) => typeof item?.payloadJson === 'string')) {
            localStorage.setItem(ARCHIVE_HISTORY_KEY, JSON.stringify(stripped));
          }
          return stripped;
        }
      }
    } catch {
      // Ignore parse error
    }
    return [];
  });

  const [driveFolderInput, setDriveFolderInput] = useState<string>(() => {
    if (cloudDriveFolderUrl && cloudDriveFolderUrl.trim()) return cloudDriveFolderUrl.trim();
    try {
      const saved = localStorage.getItem(DRIVE_BACKUP_FOLDER_KEY);
      if (saved && saved.trim()) return saved.trim();
    } catch {
      // Ignore storage error
    }
    return defaultDriveFolderUrl || 'https://drive.google.com';
  });

  useEffect(() => {
    if (cloudArchiveConfig) {
      setArchiveConfig((prev) => ({ ...DEFAULT_ARCHIVE_CONFIG, ...prev, ...cloudArchiveConfig }));
    }
  }, [cloudArchiveConfig]);

  useEffect(() => {
    if (cloudDriveFolderUrl && cloudDriveFolderUrl.trim()) {
      setDriveFolderInput(cloudDriveFolderUrl.trim());
    }
  }, [cloudDriveFolderUrl]);

  const [exportOptions, setExportOptions] = useState({
    packages: true,
    participants: true,
    tokens: true,
    scores: true,
    violations: true,
    manualForms: true,
  });

  const showToast = useCallback((msg: string) => {
    setErrorMsg(null);
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3800);
  }, []);

  const showError = useCallback((msg: string) => {
    setToastMsg(null);
    setErrorMsg(msg);
    setTimeout(() => setErrorMsg(null), 4500);
  }, []);

  const refreshStorageStats = useCallback(async () => {
    setIsRefreshingStorage(true);
    try {
      let totalBytes = 0;
      let outboxBytes = 0;
      let prefsBytes = 0;
      let sessionBytes = 0;
      let archiveMetaBytes = 0;

      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i) || '';
        const val = localStorage.getItem(key) || '';
        const bytes = (key.length + val.length) * 2;
        totalBytes += bytes;

        if (key.includes('outbox') || key.includes('device_locks')) {
          outboxBytes += bytes;
        } else if (key.includes('rekap') || key.includes('uts_') || key.includes('drive_folder') || key.includes('auto_archive')) {
          prefsBytes += bytes;
        } else if (key.includes('archive_history')) {
          archiveMetaBytes += bytes;
        } else {
          sessionBytes += bytes;
        }
      }

      let deviceUsageMb: number | null = null;
      let deviceQuotaMb: number | null = null;
      let devicePercent: number | null = null;
      let persisted: boolean | null = null;

      if (typeof navigator !== 'undefined' && navigator.storage) {
        try {
          if (typeof navigator.storage.estimate === 'function') {
            const est = await navigator.storage.estimate();
            if (typeof est.usage === 'number' && typeof est.quota === 'number' && est.quota > 0) {
              deviceUsageMb = formatSizeMb(est.usage);
              deviceQuotaMb = formatSizeMb(est.quota);
              devicePercent = Math.min(100, Number(((est.usage / est.quota) * 100).toFixed(2)));
            }
          }
          if (typeof navigator.storage.persisted === 'function') {
            persisted = await navigator.storage.persisted();
          }
        } catch {
          // StorageManager API unavailable in restricted context
        }
      }

      const deviceMemoryGb =
        typeof navigator !== 'undefined' &&
        typeof (navigator as Navigator & { deviceMemory?: number }).deviceMemory === 'number'
          ? Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory)
          : null;

      setStorageStats({
        localStorageKb: Number((totalBytes / 1024).toFixed(1)),
        localStorageQuotaKb: 5120,
        breakdown: [
          { label: 'Outbox & Kunci Sementara', kb: Number((outboxBytes / 1024).toFixed(1)) },
          { label: 'Preferensi & Filter UI', kb: Number((prefsBytes / 1024).toFixed(1)) },
          { label: 'Sesi & Setting GAS', kb: Number((sessionBytes / 1024).toFixed(1)) },
          { label: 'Metadata Riwayat Arsip', kb: Number((archiveMetaBytes / 1024).toFixed(1)) },
        ],
        deviceUsageMb,
        deviceQuotaMb,
        devicePercent,
        persisted,
        deviceMemoryGb,
      });
    } finally {
      setIsRefreshingStorage(false);
    }
  }, []);

  useEffect(() => {
    refreshStorageStats();
  }, [
    refreshStorageStats,
    packages.length,
    scores.length,
    violations.length,
    tokens.length,
    participants.length,
    archiveHistory.length,
  ]);

  // Persist auto-archive config
  useEffect(() => {
    try {
      localStorage.setItem(AUTO_ARCHIVE_CONFIG_KEY, JSON.stringify(archiveConfig));
    } catch {
      // Ignore storage error
    }
  }, [archiveConfig]);

  const resolveLatestParticipants = useCallback(async (): Promise<ExamParticipantRecord[]> => {
    try {
      const res = await fetch('/api/participants', { credentials: 'include' });
      if (res.ok) {
        const data = await parseResponseJsonSafe(res);
        if (data?.success && Array.isArray(data.participants)) {
          return data.participants;
        }
      }
    } catch {
      // Fall back to prop participants
    }
    return participants;
  }, [participants]);

  const buildBackupObject = useCallback(
    async (opts = exportOptions) => {
      const latestParticipants = opts.participants ? await resolveLatestParticipants() : [];
      return {
        app: 'Soalpintar.ai',
        schemaVersion: '1.0',
        exportedAt: new Date().toISOString(),
        exportedBy: teacherName,
        counts: {
          packages: opts.packages ? packages.length : 0,
          participants: opts.participants ? latestParticipants.length : 0,
          tokens: opts.tokens ? tokens.length : 0,
          scores: opts.scores ? scores.length : 0,
          violations: opts.violations ? violations.length : 0,
          manualForms: opts.manualForms ? manualForms.length : 0,
        },
        data: {
          ...(opts.packages ? { packages } : {}),
          ...(opts.participants ? { participants: latestParticipants } : {}),
          ...(opts.tokens ? { tokens } : {}),
          ...(opts.scores ? { scores } : {}),
          ...(opts.violations ? { violations } : {}),
          ...(opts.manualForms ? { manualForms } : {}),
        },
      };
    },
    [
      exportOptions,
      resolveLatestParticipants,
      teacherName,
      packages,
      tokens,
      scores,
      violations,
      manualForms,
    ]
  );

  const runArchiveSnapshot = useCallback(
    async (trigger: 'auto' | 'manual') => {
      const payload = await buildBackupObject({
        packages: archiveConfig.includePackages,
        participants: archiveConfig.includeParticipants,
        tokens: archiveConfig.includeTokens,
        scores: archiveConfig.includeScores,
        violations: archiveConfig.includeViolations,
        manualForms: true,
      });

      const payloadJson = JSON.stringify(payload, null, 2);
      const sizeKb = (new Blob([payloadJson]).size / 1024).toFixed(1);
      const nowIso = new Date().toISOString();

      const newSnap: ArchiveSnapshotMeta = {
        id: `arc-${Date.now()}`,
        createdAt: nowIso,
        trigger,
        counts: {
          packages: payload.counts.packages,
          participants: payload.counts.participants,
          tokens: payload.counts.tokens,
          scores: payload.counts.scores,
          violations: payload.counts.violations,
        },
        sizeKb,
        payloadJson,
      };

      setArchiveHistory((prev) => {
        const next = [newSnap, ...prev].slice(0, 5);
        const metadataOnly = next.map(({ payloadJson: _drop, ...meta }) => meta);
        try {
          localStorage.setItem(ARCHIVE_HISTORY_KEY, JSON.stringify(metadataOnly));
        } catch {
          // Ignore storage error
        }
        return next;
      });

      updateArchiveConfig((prev) => ({ ...prev, lastArchivedAt: nowIso }));

      if (trigger === 'manual') {
        showToast(`Arsip database berhasil dibuat (${sizeKb} KB).`);
      }
    },
    [archiveConfig, buildBackupObject, showToast, updateArchiveConfig]
  );

  // Automatic background archive check when frequency threshold elapsed
  useEffect(() => {
    if (!archiveConfig.enabled) return;
    if (archiveConfig.frequency !== 'daily' && archiveConfig.frequency !== 'weekly') return;

    const totalItems =
      packages.length + participants.length + tokens.length + scores.length + violations.length;
    if (totalItems === 0) return;

    const intervalMs =
      archiveConfig.frequency === 'weekly' ? 7 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
    const lastTs = archiveConfig.lastArchivedAt
      ? new Date(archiveConfig.lastArchivedAt).getTime()
      : 0;

    if (!lastTs || Date.now() - lastTs >= intervalMs) {
      runArchiveSnapshot('auto');
    }
  }, [
    archiveConfig.enabled,
    archiveConfig.frequency,
    archiveConfig.lastArchivedAt,
    packages.length,
    participants.length,
    tokens.length,
    scores.length,
    violations.length,
    runArchiveSnapshot,
  ]);

  const handleRequestPersistentStorage = async () => {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
      showError('Browser saat ini tidak mendukung permintaan penyimpanan persisten.');
      return;
    }
    try {
      const granted = await navigator.storage.persist();
      await refreshStorageStats();
      if (granted) {
        showToast('Penyimpanan persisten diaktifkan oleh browser.');
      } else {
        showToast('Browser tetap menggunakan mode penyimpanan standar.');
      }
    } catch {
      showError('Gagal memeriksa status penyimpanan persisten.');
    }
  };

  const triggerJsonDownload = (jsonText: string, fileName: string) => {
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleDownloadJsonBackup = async (forDrive = false) => {
    setIsExporting(true);
    try {
      const payload = await buildBackupObject(exportOptions);
      const dateStr = new Date().toISOString().slice(0, 10);
      const fileName = `soalpintar-database-backup-${dateStr}.json`;
      triggerJsonDownload(JSON.stringify(payload, null, 2), fileName);
      if (forDrive) {
        showToast(
          `File ${fileName} berhasil diunduh. Unggah file tersebut ke folder Google Drive sekolah Anda.`
        );
      } else {
        showToast(`Cadangan JSON berhasil diunduh (${fileName}).`);
      }
    } catch {
      showError('Gagal membuat file cadangan JSON.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleSaveDriveFolderUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = driveFolderInput.trim();
    if (cleaned && !cleaned.startsWith('https://') && !cleaned.startsWith('http://')) {
      showError('Tautan Google Drive harus diawali dengan https://');
      return;
    }
    const finalUrl = cleaned || 'https://drive.google.com';
    setDriveFolderInput(finalUrl);
    onUpdateDriveFolderUrl?.(finalUrl);
    try {
      localStorage.setItem(DRIVE_BACKUP_FOLDER_KEY, finalUrl);
    } catch {
      // Ignore storage error
    }
    showToast('Tautan folder cadangan Google Drive disimpan.');
  };

  const handleJsonFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const source = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
      if (!source || typeof source !== 'object') {
        showError('Format file JSON tidak dikenali sebagai cadangan Soalpintar.ai.');
        return;
      }

      const preview: RestorePreviewState = {
        fileName: file.name,
        exportedAt: typeof parsed?.exportedAt === 'string' ? parsed.exportedAt : undefined,
        packages: Array.isArray(source.packages) ? source.packages : undefined,
        participants: Array.isArray(source.participants) ? source.participants : undefined,
        tokens: Array.isArray(source.tokens) ? source.tokens : undefined,
        scores: Array.isArray(source.scores) ? source.scores : undefined,
        violations: Array.isArray(source.violations) ? source.violations : undefined,
        manualForms: Array.isArray(source.manualForms) ? source.manualForms : undefined,
      };

      const hasAnySection = Boolean(
        preview.packages ||
          preview.participants ||
          preview.tokens ||
          preview.scores ||
          preview.violations ||
          preview.manualForms
      );

      if (!hasAnySection) {
        showError('File JSON tidak memuat koleksi data yang valid.');
        return;
      }

      setRestorePreview(preview);
    } catch {
      showError('File JSON rusak atau tidak valid.');
    }
  };

  const handleConfirmRestore = async () => {
    if (!restorePreview) return;
    setIsRestoring(true);
    try {
      await onRestoreBackup({
        packages: restorePreview.packages,
        participants: restorePreview.participants,
        tokens: restorePreview.tokens,
        scores: restorePreview.scores,
        violations: restorePreview.violations,
        manualForms: restorePreview.manualForms,
      });
      setRestorePreview(null);
      await refreshStorageStats();
      showToast('Data cadangan JSON berhasil dipulihkan ke aplikasi.');
    } catch {
      showError('Gagal memulihkan data dari file JSON.');
    } finally {
      setIsRestoring(false);
    }
  };

  const handleDeleteArchiveSnapshot = (id: string) => {
    setArchiveHistory((prev) => {
      const next = prev.filter((item) => item.id !== id);
      const metadataOnly = next.map(({ payloadJson: _drop, ...meta }) => meta);
      try {
        localStorage.setItem(ARCHIVE_HISTORY_KEY, JSON.stringify(metadataOnly));
      } catch {
        // Ignore storage error
      }
      return next;
    });
    showToast('Metadata riwayat arsip dihapus.');
  };

  const refreshLegacyInspection = useCallback(() => {
    setLegacyInspection(inspectLegacyLocalData());
    setLegacyBackupMeta(readLegacyBackupMeta());
    setMigrationAuditLogs(readMigrationAuditLogs());
  }, []);

  const handleBackupLegacyData = async () => {
    setIsBackingUpLegacy(true);
    try {
      const latestInspection = inspectLegacyLocalData();
      setLegacyInspection(latestInspection);
      const actorEmail = (firebaseUser?.email || teacherName || 'Administrator').toLowerCase();
      const { fileName, jsonString, meta } = buildLegacyPreMigrationBackupPayload(
        latestInspection,
        actorEmail
      );
      triggerLegacyJsonDownload(jsonString, fileName);
      saveLegacyBackupMeta(meta);
      setLegacyBackupMeta(meta);
      const updatedLogs = appendMigrationAuditLog({
        id: `bak_${Date.now()}`,
        timestamp: meta.createdAt,
        type: 'backup',
        actorEmail,
        success: true,
        summary: `Cadangan data lama berhasil diunduh (${fileName}) — ${meta.totalRecords} data utama tercatat.`,
        details: meta,
      });
      setMigrationAuditLogs(updatedLogs);
      showToast(`Cadangan data lama diunduh (${fileName}). Sekarang Anda dapat menyetujui migrasi.`);
    } catch {
      showError('Gagal membuat cadangan data lama sebelum migrasi.');
    } finally {
      setIsBackingUpLegacy(false);
    }
  };

  const handleStartSafeMigration = async () => {
    if (!isFirebaseSignedIn || !isFirebasePrimaryAdmin) {
      showError('Harus login sebagai Administrator Utama Google Firebase untuk memulai migrasi.');
      return;
    }
    if (isFirebaseOffline) {
      showError('Perangkat sedang offline. Sambungkan internet sebelum menjalankan migrasi.');
      return;
    }
    if (!legacyBackupMeta) {
      showError('Silakan klik "CADANGKAN DATA LAMA" terlebih dahulu sebelum migrasi.');
      return;
    }
    if (!adminApprovedMigration) {
      showError('Centang persetujuan Administrator Utama sebelum memulai migrasi.');
      return;
    }

    setIsMigratingLegacy(true);
    try {
      const latestInspection = inspectLegacyLocalData();
      setLegacyInspection(latestInspection);
      const report = await runSafeLegacyMigration(latestInspection, {
        adminApproved: adminApprovedMigration,
        backupConfirmed: Boolean(legacyBackupMeta),
        backupFileName: legacyBackupMeta.fileName,
      });
      setMigrationRunReport(report);
      const updatedLogs = appendMigrationAuditLog({
        id: report.id,
        timestamp: report.executedAt,
        type: 'migrate',
        actorEmail: report.actorEmail,
        success: report.success,
        summary: report.message,
        details: report,
      });
      setMigrationAuditLogs(updatedLogs);
      if (report.success) {
        showToast(report.message);
      } else {
        showError(report.message);
      }
    } catch {
      showError('Terjadi kegagalan saat migrasi ke Cloud Firestore. Data lokal tetap utuh.');
    } finally {
      setIsMigratingLegacy(false);
    }
  };

  const handleVerifyMigrationData = async () => {
    if (!isFirebaseSignedIn || !isFirebasePrimaryAdmin) {
      showError('Harus login sebagai Administrator Utama Google Firebase untuk memverifikasi server.');
      return;
    }
    setIsVerifyingLegacy(true);
    try {
      const latestInspection = inspectLegacyLocalData();
      setLegacyInspection(latestInspection);
      const verifyRes = await verifyLegacyMigrationOnServer(latestInspection);
      setVerificationReport(verifyRes);
      const updatedLogs = appendMigrationAuditLog({
        id: `ver_${Date.now()}`,
        timestamp: verifyRes.verifiedAt,
        type: 'verify',
        actorEmail: verifyRes.actorEmail,
        success: verifyRes.verified,
        summary: verifyRes.message,
        details: verifyRes,
      });
      setMigrationAuditLogs(updatedLogs);
      if (verifyRes.verified) {
        showToast(verifyRes.message);
      } else {
        showError(verifyRes.message);
      }
    } catch {
      showError('Gagal melakukan verifikasi data terhadap server Cloud Firestore.');
    } finally {
      setIsVerifyingLegacy(false);
    }
  };

  const handleConfirmPurgeLegacyLocal = async () => {
    if (!verificationReport?.verified || !adminConfirmedPurge) return;
    const actorEmail = (firebaseUser?.email || teacherName || 'Administrator').toLowerCase();
    purgeLegacyPermanentLocalStorage();
    onLegacyDataPurged?.();
    setAdminConfirmedPurge(false);
    setShowPurgeConfirmModal(false);
    refreshLegacyInspection();
    await refreshStorageStats();
    const updatedLogs = appendMigrationAuditLog({
      id: `prg_${Date.now()}`,
      timestamp: new Date().toISOString(),
      type: 'purge_local',
      actorEmail,
      success: true,
      summary: 'Data lama di localStorage dibersihkan secara manual oleh Administrator setelah verifikasi server lulus 100%.',
    });
    setMigrationAuditLogs(updatedLogs);
    showToast('Data lama lokal berhasil dibersihkan. Cloud Firestore kini menjadi sumber data tunggal.');
  };

  const localUsagePercent = Math.min(
    100,
    Number(((storageStats.localStorageKb / storageStats.localStorageQuotaKb) * 100).toFixed(1))
  );
  const safeDriveHref = sanitizeExternalHttpUrl(driveFolderInput);
  const isGasConnected = Boolean(webAppUrl && webAppUrl.trim().startsWith('https://'));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <Database className="w-6 h-6 text-emerald-500" />
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Pengaturan &amp; Cadangan Database
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Pantau kapasitas memori perangkat, sistem pengarsipan otomatis, folder cadangan Google Drive, serta ekspor atau pemulihan JSON.
          </p>
        </div>

        <button
          type="button"
          disabled={isExporting}
          onClick={() => handleDownloadJsonBackup(false)}
          className="self-start md:self-auto inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 disabled:opacity-60 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer shrink-0 shadow-xs"
        >
          <Download className="w-4 h-4" />
          <span>{isExporting ? 'Menyiapkan JSON...' : 'Unduh JSON Lengkap'}</span>
        </button>
      </div>

      {/* Safe Admin-Approved Legacy Migration Panel */}
      <section className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/70 border border-emerald-200 dark:border-emerald-800/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <CloudUpload className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Migrasi Aman Data Lama ke Cloud Firestore
                </h2>
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                  {syncStatusLabel}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                Migrasi tidak pernah berjalan otomatis dan tidak menghapus data lokal sebelum Anda membuat cadangan JSON, menyetujui migrasi, dan memverifikasi kecocokan dokumen langsung di server Cloud Firestore.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={refreshLegacyInspection}
            className="self-start inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-[#0e172a] hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Hitung Ulang Data Lama</span>
          </button>
        </div>

        {/* Counts grid of legacy localStorage items */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
          {[
            { label: 'Peserta Didik', count: legacyInspection.students.length },
            { label: 'Bank Soal', count: legacyInspection.questionBanks.length },
            { label: 'Butir Soal', count: legacyInspection.questionItemsCount },
            { label: 'Ujian & Token', count: legacyInspection.exams.length },
            { label: 'Hasil & Nilai', count: legacyInspection.examResults.length },
            { label: 'Akun Guru', count: legacyInspection.teachers.length },
            { label: 'Pelanggaran', count: legacyInspection.violations.length },
            { label: 'Forms & Rekap', count: legacyInspection.manualForms.length + Object.keys(legacyInspection.rekapMeta).length },
          ].map((item) => (
            <div
              key={item.label}
              className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200/80 dark:border-slate-800"
            >
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{item.label}</div>
              <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                {item.count}
              </div>
            </div>
          ))}
        </div>

        {/* Status checklist: Auth + Backup + Admin Approval */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200/80 dark:border-slate-800 space-y-1.5">
            <div className="font-semibold text-slate-800 dark:text-slate-200">
              Prasyarat Keamanan Migrasi
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-400 space-y-1">
              <div>
                • Akun Google Admin:{' '}
                <strong className={isFirebaseSignedIn && isFirebasePrimaryAdmin ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                  {isFirebaseSignedIn && isFirebasePrimaryAdmin
                    ? `Terverifikasi (${firebaseUser?.email})`
                    : 'Login Google Administrator Utama diperlukan'}
                </strong>
              </div>
              <div>
                • Status Cadangan Pra-Migrasi:{' '}
                <strong className={legacyBackupMeta ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                  {legacyBackupMeta
                    ? `Tercatat (${legacyBackupMeta.fileName} · ${new Date(legacyBackupMeta.createdAt).toLocaleString('id-ID')})`
                    : 'Belum dicadangkan'}
                </strong>
              </div>
              <div>
                • Total Data Lama Lokal Terdeteksi:{' '}
                <strong className="font-mono text-slate-900 dark:text-white">
                  {legacyInspection.totalPrimaryRecords} entri ({legacyInspection.presentLegacyKeys.length} kunci permanen)
                </strong>
              </div>
            </div>
          </div>

          <label className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200/80 dark:border-slate-800 flex items-start gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={adminApprovedMigration}
              onChange={(e) => setAdminApprovedMigration(e.target.checked)}
              className="mt-0.5 rounded border-slate-400 text-emerald-600 focus:ring-emerald-500"
            />
            <span className="text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
              <strong className="block text-slate-900 dark:text-white mb-0.5">
                Persetujuan Administrator Utama
              </strong>
              Saya menyetujui pemindahan data lama ke Cloud Firestore menggunakan batch write aman. Dokumen Cloud yang sudah lebih baru tidak akan ditimpa, dan data lokal tidak akan dihapus sebelum verifikasi selesai.
            </span>
          </label>
        </div>

        {/* 4 Required Migration Action Buttons + Optional Verified Purge */}
        <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80">
          <button
            type="button"
            disabled={isBackingUpLegacy}
            onClick={handleBackupLegacyData}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{isBackingUpLegacy ? 'MENYIAPKAN CADANGAN...' : 'CADANGKAN DATA LAMA'}</span>
          </button>

          <button
            type="button"
            disabled={
              isMigratingLegacy ||
              !isFirebaseSignedIn ||
              !isFirebasePrimaryAdmin ||
              isFirebaseOffline ||
              !legacyBackupMeta ||
              !adminApprovedMigration
            }
            onClick={handleStartSafeMigration}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            <CloudUpload className="w-3.5 h-3.5" />
            <span>{isMigratingLegacy ? 'MEMIGRASIKAN DATA...' : 'MULAI MIGRASI'}</span>
          </button>

          <button
            type="button"
            disabled={isVerifyingLegacy || !isFirebaseSignedIn || !isFirebasePrimaryAdmin || isFirebaseOffline}
            onClick={handleVerifyMigrationData}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{isVerifyingLegacy ? 'MEMVERIFIKASI...' : 'VERIFIKASI DATA'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowMigrationLogModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-[#0e172a] hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
          >
            <FileClock className="w-3.5 h-3.5 text-amber-500" />
            <span>LIHAT HASIL MIGRASI</span>
          </button>

          {verificationReport?.verified && legacyInspection.presentLegacyKeys.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setAdminConfirmedPurge(false);
                setShowPurgeConfirmModal(true);
              }}
              className="ml-auto inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Hapus Data Lama Lokal (Terverifikasi)</span>
            </button>
          )}
        </div>

        {/* Inline Latest Run / Verification Summary */}
        {(migrationRunReport || verificationReport) && (
          <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800/80">
            {migrationRunReport && (
              <div
                className={`p-3.5 rounded-xl border text-xs ${
                  migrationRunReport.success
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/70 text-emerald-900 dark:text-emerald-200'
                    : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/70 text-rose-900 dark:text-rose-200'
                }`}
              >
                <div className="font-semibold">{migrationRunReport.message}</div>
                <div className="text-[11px] opacity-80 mt-1">
                  Waktu: {new Date(migrationRunReport.executedAt).toLocaleString('id-ID')} · Pelaksana: {migrationRunReport.actorEmail}
                </div>
              </div>
            )}

            {verificationReport && (
              <div
                className={`p-3.5 rounded-xl border text-xs space-y-2 ${
                  verificationReport.verified
                    ? 'bg-sky-50/70 dark:bg-sky-950/30 border-sky-200 dark:border-sky-800/70 text-sky-900 dark:text-sky-200'
                    : 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/70 text-amber-900 dark:text-amber-200'
                }`}
              >
                <div className="font-semibold">{verificationReport.message}</div>
                {verificationReport.checks.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-1">
                    {verificationReport.checks.map((chk) => (
                      <div
                        key={chk.collection}
                        className="px-2.5 py-2 rounded-lg bg-white/80 dark:bg-[#080f1e]/80 border border-slate-200/70 dark:border-slate-800 text-[11px]"
                      >
                        <div className="font-semibold flex items-center justify-between gap-1">
                          <span className="truncate">{chk.label}</span>
                          <span className={chk.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'}>
                            {chk.passed ? 'COCOK' : 'SELISIH'}
                          </span>
                        </div>
                        <div className="font-mono text-slate-600 dark:text-slate-400 mt-0.5">
                          Lokal: {chk.sourceCount} · Server: {chk.cloudServerCount}
                        </div>
                        {(chk.missingIds.length > 0 || chk.mismatchedFields.length > 0) && (
                          <div className="text-rose-500 mt-0.5 truncate">
                            Hilang: {chk.missingIds.length}, Anomali: {chk.mismatchedFields.length}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Main 2-column grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* 1. Penyimpanan Lokal & Status Kapasitas Memori Perangkat */}
        <section className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-xs flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/70 border border-indigo-200 dark:border-indigo-800/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                  <HardDrive className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                    Penyimpanan Lokal &amp; Kapasitas Memori Perangkat
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Pemakaian browser localStorage serta kuota penyimpanan perangkat secara langsung.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isRefreshingStorage}
                onClick={refreshStorageStats}
                title="Segarkan pengukuran kapasitas"
                className="p-2 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
              >
                <RefreshCw className={`w-4 h-4 ${isRefreshingStorage ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {/* Progress: localStorage */}
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Penyimpanan Lokal (localStorage)
                </span>
                <span className="font-mono tabular-nums text-slate-900 dark:text-white font-semibold">
                  {storageStats.localStorageKb} KB / {storageStats.localStorageQuotaKb} KB ({localUsagePercent}%)
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    localUsagePercent > 80
                      ? 'bg-rose-500'
                      : localUsagePercent > 50
                      ? 'bg-amber-500'
                      : 'bg-indigo-500'
                  }`}
                  style={{ width: `${Math.max(localUsagePercent, 2)}%` }}
                />
              </div>
            </div>

            {/* Device browser quota via StorageManager API */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Kapasitas Memori Browser Perangkat
                </span>
                <span className="font-mono tabular-nums text-slate-900 dark:text-white font-semibold">
                  {storageStats.deviceUsageMb !== null && storageStats.deviceQuotaMb !== null
                    ? `${storageStats.deviceUsageMb} MB / ${storageStats.deviceQuotaMb} MB (${storageStats.devicePercent}%)`
                    : 'Tidak dilaporkan browser'}
                </span>
              </div>
              {storageStats.devicePercent !== null && (
                <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                    style={{ width: `${Math.max(storageStats.devicePercent, 1)}%` }}
                  />
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                <span>
                  Mode Persisten:{' '}
                  <strong className="text-slate-700 dark:text-slate-200">
                    {storageStats.persisted === true
                      ? 'Aktif (Terlindungi)'
                      : storageStats.persisted === false
                      ? 'Standar'
                      : 'Tidak tersedia'}
                  </strong>
                </span>
                {storageStats.deviceMemoryGb !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      RAM Perangkat:{' '}
                      <strong className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        ~{storageStats.deviceMemoryGb} GB
                      </strong>
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Breakdown */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
              {storageStats.breakdown.map((row) => (
                <div key={row.label} className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400 truncate">{row.label}</span>
                  <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200 font-medium shrink-0">
                    {row.kb} KB
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-3 flex-wrap">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {packages.length} paket · {participants.length} peserta · {scores.length} nilai
            </span>
            <button
              type="button"
              onClick={handleRequestPersistentStorage}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-[#0e172a] hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
              <span>Cek Penyimpanan Persisten</span>
            </button>
          </div>
        </section>

        {/* 2. Status Sistem Pengarsipan Otomatis */}
        <section className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-xs flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-950/70 border border-amber-200 dark:border-amber-800/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <Archive className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                    Status Sistem Pengarsipan Otomatis
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Jadwal pencadangan snapshot lokal berkala agar data ujian aman sebelum dibersihkan.
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={archiveConfig.enabled}
                onClick={() =>
                  updateArchiveConfig((prev) => ({ ...prev, enabled: !prev.enabled }))
                }
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                  archiveConfig.enabled
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {archiveConfig.enabled ? 'Aktif' : 'Nonaktif'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Frekuensi Pengarsipan
                </label>
                <select
                  value={archiveConfig.frequency}
                  onChange={(e) => {
                    const nextFreq = e.target.value as AutoArchiveConfig['frequency'];
                    updateArchiveConfig((prev) => ({
                      ...prev,
                      frequency: nextFreq,
                    }));
                  }}
                  className="w-full text-xs px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="daily">Otomatis Harian (Setiap 24 Jam)</option>
                  <option value="weekly">Otomatis Mingguan (7 Hari)</option>
                  <option value="after_exam">Setelah Sesi Ujian</option>
                  <option value="manual">Hanya Manual</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Retensi Riwayat
                </label>
                <select
                  value={archiveConfig.retentionDays}
                  onChange={(e) => {
                    const nextDays = Number(e.target.value) || 0;
                    updateArchiveConfig((prev) => ({
                      ...prev,
                      retentionDays: nextDays,
                    }));
                  }}
                  className="w-full text-xs px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                >
                  <option value={7}>7 Hari Terakhir</option>
                  <option value={30}>30 Hari Terakhir</option>
                  <option value={90}>90 Hari Terakhir</option>
                  <option value={0}>Simpan Semua</option>
                </select>
              </div>
            </div>

            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>Arsip terakhir:</span>
              <strong className="font-mono text-slate-700 dark:text-slate-200">
                {archiveConfig.lastArchivedAt
                  ? new Date(archiveConfig.lastArchivedAt).toLocaleString('id-ID')
                  : 'Belum pernah dijalankan'}
              </strong>
              <span aria-hidden="true">·</span>
              <span>{archiveHistory.length} snapshot tersimpan</span>
            </div>

            {archiveHistory.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800/80 max-h-36 overflow-y-auto pr-1">
                {archiveHistory.map((snap) => (
                  <div
                    key={snap.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200/80 dark:border-slate-800 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                        {new Date(snap.createdAt).toLocaleString('id-ID')} ({snap.trigger === 'auto' ? 'Otomatis' : 'Manual'})
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                        {snap.counts.packages} bank · {snap.counts.participants} peserta · {snap.counts.scores} nilai · {snap.sizeKb} KB
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          const jsonText =
                            snap.payloadJson ||
                            JSON.stringify(
                              await buildBackupObject({
                                packages: archiveConfig.includePackages,
                                participants: archiveConfig.includeParticipants,
                                tokens: archiveConfig.includeTokens,
                                scores: archiveConfig.includeScores,
                                violations: archiveConfig.includeViolations,
                                manualForms: true,
                              }),
                              null,
                              2
                            );
                          triggerJsonDownload(
                            jsonText,
                            `soalpintar-arsip-${snap.createdAt.slice(0, 10)}.json`
                          );
                        }}
                        title="Unduh snapshot arsip ini"
                        className="p-1.5 rounded-lg text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/60 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteArchiveSnapshot(snap.id)}
                        title="Hapus snapshot arsip"
                        className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/60 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex justify-end">
            <button
              type="button"
              onClick={() => runArchiveSnapshot('manual')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5" />
              <span>Jalankan Arsip Sekarang</span>
            </button>
          </div>
        </section>

        {/* 3. Google Drive */}
        <section className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-xs flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-sky-50 dark:bg-sky-950/70 border border-sky-200 dark:border-sky-800/60 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                  <FolderOpen className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                    Google Drive
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Integrasi folder kuis <span className="font-mono">v2-soalpintar.ai</span> serta tautan folder cadangan Google Drive sekolah.
                  </p>
                </div>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3 flex-wrap">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Status Koneksi Google Apps Script &amp; Drive
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {isGasConnected
                    ? 'Web App aktif — pembuatan form otomatis tersimpan di folder v2-soalpintar.ai.'
                    : 'Web App Google Drive belum dikonfigurasi pada Setting Web App.'}
                </div>
              </div>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('settings_gas')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>Setting Web App</span>
                </button>
              )}
            </div>

            <form onSubmit={handleSaveDriveFolderUrl} className="space-y-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Tautan Folder Cadangan Google Drive Sekolah
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="url"
                  value={driveFolderInput}
                  onChange={(e) => setDriveFolderInput(e.target.value)}
                  placeholder="https://drive.google.com/drive/folders/..."
                  className="flex-1 text-xs px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-sky-500"
                />
                <button
                  type="submit"
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold transition-colors cursor-pointer shrink-0"
                >
                  Simpan Tautan
                </button>
              </div>
            </form>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
            <a
              href={safeDriveHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Buka Google Drive</span>
            </a>

            <button
              type="button"
              disabled={isExporting}
              onClick={() => handleDownloadJsonBackup(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-[#0e172a] hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-sky-500" />
              <span>Unduh JSON untuk Upload ke Drive</span>
            </button>
          </div>
        </section>

        {/* 4. Unduh JSON & Pemulihan Cadangan */}
        <section className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 sm:p-6 shadow-xs flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/70 border border-emerald-200 dark:border-emerald-800/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <Download className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Unduh JSON &amp; Pemulihan Cadangan
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Pilih koleksi data untuk diekspor ke file JSON terstruktur atau pulihkan cadangan JSON sebelumnya.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
              {(
                [
                  { key: 'packages', label: 'Bank Soal', count: packages.length },
                  { key: 'participants', label: 'Peserta Ujian', count: participants.length },
                  { key: 'tokens', label: 'Token Ujian', count: tokens.length },
                  { key: 'scores', label: 'Nilai Siswa', count: scores.length },
                  { key: 'violations', label: 'Pelanggaran', count: violations.length },
                  { key: 'manualForms', label: 'Google Forms', count: manualForms.length },
                ] as const
              ).map((item) => (
                <label
                  key={item.key}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200/80 dark:border-slate-800 cursor-pointer select-none"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={exportOptions[item.key]}
                      onChange={(e) =>
                        setExportOptions((prev) => ({
                          ...prev,
                          [item.key]: e.target.checked,
                        }))
                      }
                      className="rounded border-slate-400 text-emerald-600 focus:ring-emerald-500"
                    />
                    <span className="text-slate-700 dark:text-slate-200 truncate">{item.label}</span>
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                    {item.count}
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleJsonFilePicked}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-[#0e172a] hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-indigo-500" />
              <span>Pulihkan dari JSON</span>
            </button>

            <button
              type="button"
              disabled={isExporting}
              onClick={() => handleDownloadJsonBackup(false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isExporting ? 'Mengunduh...' : 'Unduh JSON'}</span>
            </button>
          </div>
        </section>
      </div>

      {/* Restore JSON Confirmation Modal */}
      {restorePreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-950/60 border border-indigo-800/60 text-indigo-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Pulihkan Cadangan JSON?
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 break-all">
                  File: <strong className="text-slate-700 dark:text-slate-200">{restorePreview.fileName}</strong>
                  {restorePreview.exportedAt
                    ? ` · Diekspor ${new Date(restorePreview.exportedAt).toLocaleString('id-ID')}`
                    : ''}
                </p>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 text-xs space-y-1 text-slate-700 dark:text-slate-300 font-mono tabular-nums">
              {restorePreview.packages && <div>• Bank Soal: {restorePreview.packages.length} paket</div>}
              {restorePreview.participants && <div>• Peserta Ujian: {restorePreview.participants.length} peserta</div>}
              {restorePreview.tokens && <div>• Token Ujian: {restorePreview.tokens.length} token</div>}
              {restorePreview.scores && <div>• Nilai Siswa: {restorePreview.scores.length} nilai</div>}
              {restorePreview.violations && <div>• Pelanggaran: {restorePreview.violations.length} log</div>}
              {restorePreview.manualForms && <div>• Google Forms: {restorePreview.manualForms.length} form</div>}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                disabled={isRestoring}
                onClick={() => setRestorePreview(null)}
                className="px-4 py-2 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isRestoring}
                onClick={handleConfirmRestore}
                className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors cursor-pointer disabled:opacity-60"
              >
                {isRestoring ? 'Memulihkan...' : 'Ya, Pulihkan Data'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Migration Audit Logs Modal (LIHAT HASIL MIGRASI) */}
      {showMigrationLogModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl p-6 shadow-2xl space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-950/60 border border-amber-800/60 text-amber-400 flex items-center justify-center shrink-0">
                  <FileClock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    Riwayat &amp; Hasil Migrasi Data
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Catatan aktivitas cadangan, migrasi aman batch write, verifikasi server, dan pembersihan lokal.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowMigrationLogModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-3 pr-1 text-xs">
              {migrationRunReport && (
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="font-bold text-slate-900 dark:text-white">
                    Ringkasan Migrasi Sesi Ini
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px]">
                    <div>Sumber: {migrationRunReport.totalSource}</div>
                    <div className="text-emerald-600 dark:text-emerald-400">Dibuat: {migrationRunReport.totalCreated}</div>
                    <div className="text-sky-600 dark:text-sky-400">Diperbarui: {migrationRunReport.totalUpdated}</div>
                    <div className="text-amber-600 dark:text-amber-400">Dipertahankan: {migrationRunReport.totalSkippedNewer}</div>
                  </div>
                  <div className="space-y-1 pt-1 border-t border-slate-200/70 dark:border-slate-800">
                    {migrationRunReport.stats.map((st) => (
                      <div key={st.collection} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-slate-700 dark:text-slate-300">{st.label}</span>
                        <span className="font-mono text-slate-600 dark:text-slate-400">
                          +{st.created} buat · ~{st.updated} perbarui · ={st.skippedNewer} skip · !{st.failed} gagal
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  Log Audit Perangkat ({migrationAuditLogs.length})
                </div>
                {migrationAuditLogs.length === 0 ? (
                  <p className="text-slate-500 py-3 text-center">
                    Belum ada riwayat migrasi tercatat di perangkat ini.
                  </p>
                ) : (
                  migrationAuditLogs.map((entry) => (
                    <div
                      key={entry.id}
                      className="p-3 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white uppercase text-[10px]">
                          {entry.type} · {entry.actorEmail}
                        </span>
                        <span
                          className={`text-[10px] font-semibold ${
                            entry.success ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'
                          }`}
                        >
                          {entry.success ? 'BERHASIL' : 'GAGAL'} ·{' '}
                          {new Date(entry.timestamp).toLocaleString('id-ID')}
                        </span>
                      </div>
                      <div className="text-slate-700 dark:text-slate-300">{entry.summary}</div>
                    </div>
                  ))
                )}
              </div>

              {cloudMigrationLogs.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="font-bold text-slate-800 dark:text-slate-200">
                    Log Aktivitas Cloud Firestore ({cloudMigrationLogs.length})
                  </div>
                  {cloudMigrationLogs.map((cl) => (
                    <div
                      key={cl.id}
                      className="p-3 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="font-mono font-semibold text-sky-600 dark:text-sky-400">
                          {cl.action}
                        </span>
                        <span className="text-slate-500">
                          {cl.createdAt ? new Date(cl.createdAt).toLocaleString('id-ID') : '-'}
                        </span>
                      </div>
                      <div className="text-slate-700 dark:text-slate-300">{cl.details}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowMigrationLogModal(false)}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-700 rounded-xl transition-colors cursor-pointer"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Double-Confirmation Modal to Purge Verified Legacy Local Data */}
      {showPurgeConfirmModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-[#0b1324] border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-950/60 border border-rose-800/60 text-rose-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Hapus Data Lama di localStorage?
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Seluruh koleksi sudah terverifikasi cocok di server Cloud Firestore. Menghapus cache data lama di browser ini akan membebaskan memori lokal dan menjadikan Cloud Firestore sebagai satu-satunya sumber data aktif.
                </p>
              </div>
            </div>

            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-[#0e172a] border border-slate-200 dark:border-slate-800 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={adminConfirmedPurge}
                onChange={(e) => setAdminConfirmedPurge(e.target.checked)}
                className="mt-0.5 rounded border-slate-400 text-rose-600 focus:ring-rose-500"
              />
              <span className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                Saya mengonfirmasi file cadangan JSON sudah diunduh dan seluruh data di Cloud Firestore telah diverifikasi lengkap.
              </span>
            </label>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowPurgeConfirmModal(false)}
                className="px-4 py-2 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={!adminConfirmedPurge}
                onClick={handleConfirmPurgeLegacyLocal}
                className="px-4 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 rounded-xl transition-colors cursor-pointer"
              >
                Ya, Bersihkan Data Lama Lokal
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast / Error Notification */}
      {(toastMsg || errorMsg) && (
        <div className="fixed bottom-6 right-6 z-50">
          <div
            className={`flex items-center gap-2.5 px-4 py-3 rounded-xl border shadow-2xl text-xs font-medium ${
              errorMsg
                ? 'bg-rose-950 border-rose-800 text-rose-100'
                : 'bg-slate-900 border-slate-700 text-white'
            }`}
          >
            {errorMsg ? (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            ) : (
              <Check className="w-4 h-4 text-emerald-400 shrink-0" />
            )}
            <span>{errorMsg || toastMsg}</span>
          </div>
        </div>
      )}
    </div>
  );
};
