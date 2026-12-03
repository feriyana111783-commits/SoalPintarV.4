import React, { useState } from 'react';
import {
  Calendar,
  BarChart2,
  HelpCircle,
  FileText,
  Key,
  ShieldAlert,
  Sparkles,
  Layers,
  CheckCircle2,
  ArrowRight,
  Zap,
  Check,
  X,
  Cloud,
  ShieldCheck,
  UserPlus,
  Trash2,
  LogOut,
  Power,
  UploadCloud,
  Radio,
  Laptop,
  GraduationCap,
  Award,
} from 'lucide-react';
import {
  QuestionPackage,
  StudentViolationLog,
  ExamTokenConfig,
  ManagedTokenEntry,
  StudentScoreRecord,
  ExamParticipantRecord,
} from '../types';
import { ManualGoogleFormEntry } from './GoogleFormsView';
import { useFirebase, type CloudUtsSchedule } from '../contexts/FirebaseContext';
import { inspectLegacyLocalData } from '../utils/legacyMigration';

interface DashboardViewProps {
  teacherName?: string;
  teacherRole?: 'Guru Mapel' | 'Admin Sekolah' | 'Pengawas';
  participants?: ExamParticipantRecord[];
  packages: QuestionPackage[];
  manualForms?: ManualGoogleFormEntry[];
  violations: StudentViolationLog[];
  scores?: StudentScoreRecord[];
  examConfig: ExamTokenConfig;
  managedTokens?: ManagedTokenEntry[];
  cloudUtsSchedule?: CloudUtsSchedule | null;
  onSaveUtsSchedule?: (next: CloudUtsSchedule) => void;
  onNavigate: (tabId: string) => void;
  onSelectPackageForDistribution: (pkg: QuestionPackage) => void;
}

const isValidGoogleFormUrl = (url?: string): boolean => {
  if (!url || typeof url !== 'string') return false;
  return (
    (url.startsWith('https://docs.google.com/forms/') || url.startsWith('https://forms.gle/')) &&
    !url.includes('contoh-')
  );
};

export const DashboardView: React.FC<DashboardViewProps> = ({
  teacherName = 'Apendi Mukdor, S.Pd.',
  teacherRole = 'Admin Sekolah',
  participants = [],
  packages,
  manualForms = [],
  violations,
  scores = [],
  examConfig,
  managedTokens,
  cloudUtsSchedule,
  onSaveUtsSchedule,
  onNavigate,
  onSelectPackageForDistribution,
}) => {
  const isSchoolAdmin = teacherRole === 'Admin Sekolah';
  const isPengawas = teacherRole === 'Pengawas';
  const {
    user: firebaseUser,
    isSignedIn: isFirebaseSignedIn,
    isPrimaryAdmin,
    isSigningIn: isFirebaseSigningIn,
    authError: firebaseAuthError,
    systemSettings,
    allowedAccounts,
    collectionCounts,
    signInWithGoogle,
    signOutFirebase,
    addAllowedAccount,
    toggleAllowedAccount,
    removeAllowedAccount,
    updatePrimaryAdminSettings,
  } = useFirebase();
  const [cloudNotice, setCloudNotice] = useState<string | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [showAllowlistPanel, setShowAllowlistPanel] = useState(false);
  const [allowEmail, setAllowEmail] = useState('');
  const [allowName, setAllowName] = useState('');
  const [allowRole, setAllowRole] = useState<'Guru Mapel' | 'Pengawas' | 'Admin Sekolah'>('Guru Mapel');
  const [adminEmailInput, setAdminEmailInput] = useState('');
  const [schoolNameInput, setSchoolNameInput] = useState('');
  const [isSavingCloud, setIsSavingCloud] = useState(false);
  const legacyLocalCount = React.useMemo(() => inspectLegacyLocalData().totalPrimaryRecords, []);

  React.useEffect(() => {
    if (systemSettings) {
      setAdminEmailInput(systemSettings.primaryAdminEmail);
      setSchoolNameInput(systemSettings.schoolName);
    }
  }, [systemSettings]);

  // UTS schedule modal state (persisted in localStorage)
  const UTS_STORAGE_KEY = 'soalpintar_uts_schedule_v1';
  const savedUts = (() => {
    try {
      const raw = localStorage.getItem(UTS_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  })();

  const [showUtsModal, setShowUtsModal] = useState(false);
  const [utsDate, setUtsDate] = useState<string>(cloudUtsSchedule?.utsDate || savedUts?.utsDate || '2026-12-07');
  const [utsStudentCount, setUtsStudentCount] = useState<string>(
    cloudUtsSchedule?.utsStudentCount || savedUts?.utsStudentCount || '320'
  );
  const [utsNotes, setUtsNotes] = useState<string>(
    cloudUtsSchedule?.utsNotes || savedUts?.utsNotes || 'Asesmen Tengah Semester Ganjil SMP'
  );
  const [utsScheduled, setUtsScheduled] = useState<boolean>(
    Boolean(cloudUtsSchedule?.utsScheduled ?? savedUts?.utsScheduled)
  );

  React.useEffect(() => {
    if (!cloudUtsSchedule) return;
    setUtsScheduled(Boolean(cloudUtsSchedule.utsScheduled));
    if (cloudUtsSchedule.utsDate) setUtsDate(cloudUtsSchedule.utsDate);
    if (cloudUtsSchedule.utsStudentCount) setUtsStudentCount(cloudUtsSchedule.utsStudentCount);
    if (cloudUtsSchedule.utsNotes !== undefined) setUtsNotes(cloudUtsSchedule.utsNotes);
  }, [cloudUtsSchedule]);

  // Dynamic calculations from database
  const totalQuiz = packages.length;
  const totalSoal = packages.reduce((acc, p) => acc + (p.questions?.length || 0), 0);
  const linkedPkgFormsCount = packages.filter((p) => isValidGoogleFormUrl(p.googleFormUrl)).length;
  const googleFormsCount = linkedPkgFormsCount + manualForms.length;

  const { activeTokensCount, totalTokensCount } = (() => {
    if (Array.isArray(managedTokens)) {
      const valid = managedTokens.filter((t) => t && t.token && t.token.trim() !== '');
      const active = valid.filter((t) => t.isActive !== false).length;
      return { activeTokensCount: active, totalTokensCount: valid.length };
    }
    const hasDefault = Boolean(examConfig.token && examConfig.token.trim());
    return {
      activeTokensCount: hasDefault && examConfig.isActive !== false ? 1 : 0,
      totalTokensCount: hasDefault ? 1 : 0,
    };
  })();

  // Check violations in the past 24 hours
  const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const recentViolations = violations.filter((v) => Number(v.timestamp) > oneDayAgo);

  const handleSaveUts = (e: React.FormEvent) => {
    e.preventDefault();
    const nextSchedule: CloudUtsSchedule = {
      utsScheduled: true,
      utsDate,
      utsStudentCount,
      utsNotes,
    };
    setUtsScheduled(true);
    onSaveUtsSchedule?.(nextSchedule);
    try {
      localStorage.setItem(UTS_STORAGE_KEY, JSON.stringify(nextSchedule));
    } catch {
      // Ignore storage error
    }
    setShowUtsModal(false);
  };

  return (
    <div className="space-y-6 text-slate-100">
      {/* 1. Header Zone */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Dashboard</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Selamat datang, {teacherName}!
          </p>
        </div>

        {/* Role Pill */}
        <div
          className={`self-start sm:self-auto flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold shadow-xs border ${
            isSchoolAdmin
              ? 'bg-amber-950/60 border-amber-800/80 text-amber-400'
              : isPengawas
              ? 'bg-indigo-950/60 border-indigo-800/80 text-indigo-400'
              : 'bg-emerald-950/60 border-emerald-800/80 text-emerald-400'
          }`}
        >
          <span
            className={`w-2 h-2 rounded-full animate-pulse ${
              isSchoolAdmin
                ? 'bg-amber-400'
                : isPengawas
                ? 'bg-indigo-400'
                : 'bg-emerald-400'
            }`}
          />
          <span>
            {isSchoolAdmin
              ? 'Admin Sekolah'
              : isPengawas
              ? 'Pengawas Ujian'
              : 'Guru Mapel'}
          </span>
        </div>
      </div>

      {/* 2. Banner: Kapan UTS di sekolah Anda? */}
      <div className="bg-[#0c1322] border border-slate-800/80 rounded-2xl p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4 shadow-sm">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-indigo-950/80 border border-indigo-800/60 text-indigo-400 flex items-center justify-center shrink-0 mt-0.5">
            <Calendar className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-white">
              {utsScheduled
                ? `Jadwal UTS Terjadwal: ${utsDate} (${utsStudentCount} Siswa)`
                : 'Kapan UTS di sekolah Anda?'}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              {utsScheduled
                ? 'Server cloud telah dipersiapkan dan dioptimalkan untuk kelancaran sesi ujian sekolah Anda.'
                : 'Isi tanggal dan jumlah siswanya (± 1 menit). Kami pakai untuk menyiapkan server agar ujian lancar.'}
            </p>
          </div>
        </div>

        <button
          onClick={() => setShowUtsModal(true)}
          className="self-start md:self-auto whitespace-nowrap px-4 py-2 bg-[#4f46e5] hover:bg-[#4338ca] active:bg-[#3730a3] text-white text-xs font-medium rounded-xl transition-colors cursor-pointer shadow-sm shrink-0"
        >
          {utsScheduled ? 'Ubah jadwal' : 'Isi jadwal'}
        </button>
      </div>

      {/* Firebase Cloud Firestore, Google Sign-In & Allowlist Card */}
      <div className="bg-[#0b1324] border border-slate-800/80 rounded-2xl p-5 space-y-4 shadow-sm">
        <div className="flex flex-col gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-950/80 border border-emerald-800/60 text-emerald-400 flex items-center justify-center shrink-0 mt-0.5">
              <Cloud className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-bold text-white flex items-center gap-2 flex-wrap">
                <span>Firebase Auth &amp; Cloud Firestore</span>
                {isFirebaseSignedIn && (
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-emerald-950/80 text-emerald-400 border border-emerald-800/70">
                    {isPrimaryAdmin ? 'Administrator Utama' : 'Akun Diizinkan'}: {firebaseUser?.email}
                  </span>
                )}
              </h3>
              <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                {isFirebaseSignedIn
                  ? 'Sinkronisasi Cloud Firestore Aktif: Bank soal, peserta didik, token ujian, dan nilai siswa tersimpan aman lintas perangkat sesuai hak akses.'
                  : 'Masuk dengan akun Google yang terdaftar sebagai Administrator Utama atau ada dalam daftar izin (allowlist) untuk sinkronisasi penuh Cloud Firestore lintas perangkat.'}
              </p>
              {isFirebaseSignedIn && (
                <p className="text-[11px] text-slate-400 mt-1">
                  Koleksi Firestore: <span className="text-slate-200 font-semibold">{collectionCounts.students} siswa</span> ·{' '}
                  <span className="text-slate-200 font-semibold">{collectionCounts.questionBanks} bank</span> ·{' '}
                  <span className="text-slate-200 font-semibold">{collectionCounts.exams} ujian</span> ·{' '}
                  <span className="text-slate-200 font-semibold">{collectionCounts.examResults} nilai</span> ·{' '}
                  <span className="text-slate-200 font-semibold">{collectionCounts.activityLogs} log</span>
                </p>
              )}
              {(firebaseAuthError || cloudError || cloudNotice) && (
                <p
                  className={`text-[11px] mt-1 font-medium ${
                    firebaseAuthError || cloudError ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {firebaseAuthError || cloudError || cloudNotice}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap pt-3 border-t border-slate-800/60">
            {!isFirebaseSignedIn ? (
              <button
                type="button"
                disabled={isFirebaseSigningIn}
                onClick={async () => {
                  setCloudNotice(null);
                  setCloudError(null);
                  const loggedUser = await signInWithGoogle();
                  if (loggedUser) {
                    setCloudNotice(`Autentikasi Google berhasil (${loggedUser.email || loggedUser.displayName})`);
                  }
                }}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium rounded-xl transition-colors cursor-pointer whitespace-nowrap"
              >
                {isFirebaseSigningIn ? 'Memverifikasi Google...' : 'Login Google (Firebase)'}
              </button>
            ) : (
              <>
                {isPrimaryAdmin && (
                  <>
                    <button
                      type="button"
                      onClick={() => onNavigate('database_backup')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-orange-600 hover:bg-orange-700 active:bg-orange-800 text-white text-xs font-medium rounded-xl transition-colors cursor-pointer whitespace-nowrap shadow-xs"
                    >
                      <UploadCloud className="w-3.5 h-3.5" />
                      <span>
                        {legacyLocalCount > 0
                          ? `Kelola Migrasi Aman (${legacyLocalCount} data lama)`
                          : 'Kelola Migrasi & Cadangan Cloud'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowAllowlistPanel((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium rounded-xl transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>{showAllowlistPanel ? 'Tutup Allowlist' : 'Kelola Admin & Allowlist'}</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setCloudNotice(null);
                    setCloudError(null);
                    setShowAllowlistPanel(false);
                    signOutFirebase();
                  }}
                  title="Keluar dari sesi Google Firebase"
                  className="inline-flex items-center gap-1 px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium rounded-xl transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Keluar Firebase</span>
                </button>
              </>
            )}
          </div>
        </div>

        {isFirebaseSignedIn && isPrimaryAdmin && showAllowlistPanel && (
          <div className="border-t border-slate-800/80 pt-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Primary Admin Settings */}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setIsSavingCloud(true);
                const res = await updatePrimaryAdminSettings({
                  primaryAdminEmail: adminEmailInput,
                  schoolName: schoolNameInput || 'SoalPintar.ai School',
                  allowlistEnabled: true,
                });
                setCloudNotice(res.message);
                setIsSavingCloud(false);
              }}
              className="p-4 rounded-xl bg-[#0e172a] border border-slate-800 space-y-3"
            >
              <div className="text-xs font-bold text-white flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-amber-400" />
                <span>Pengaturan 1 Administrator Utama (systemSettings)</span>
              </div>
              <div className="space-y-2">
                <label className="block text-[11px] text-slate-400">
                  Email Google Administrator Utama
                </label>
                <input
                  type="email"
                  required
                  value={adminEmailInput}
                  onChange={(e) => setAdminEmailInput(e.target.value)}
                  placeholder="admin@gmail.com"
                  className="w-full text-xs px-3 py-2 bg-[#080f1e] border border-slate-700 rounded-lg text-white focus:outline-hidden focus:ring-1 focus:ring-emerald-500"
                />
              </div>
              <div className="space-y-2">
                <label className="block text-[11px] text-slate-400">Nama Sekolah / Instansi</label>
                <input
                  type="text"
                  value={schoolNameInput}
                  onChange={(e) => setSchoolNameInput(e.target.value)}
                  placeholder="SMP Negeri Penggerak"
                  className="w-full text-xs px-3 py-2 bg-[#080f1e] border border-slate-700 rounded-lg text-white focus:outline-hidden focus:ring-1 focus:ring-emerald-500"
                />
              </div>
              <div className="text-[11px] text-slate-400 flex items-center justify-between pt-1">
                <span>
                  Status Koleksi: {collectionCounts.students} siswa · {collectionCounts.questionBanks} bank · {collectionCounts.exams} ujian · {collectionCounts.examResults} nilai · {collectionCounts.activityLogs} log
                </span>
                <button
                  type="submit"
                  disabled={isSavingCloud}
                  className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg cursor-pointer"
                >
                  Simpan Admin
                </button>
              </div>
            </form>

            {/* Google Sign-In Allowlist Manager */}
            <div className="p-4 rounded-xl bg-[#0e172a] border border-slate-800 space-y-3">
              <div className="text-xs font-bold text-white flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <UserPlus className="w-4 h-4 text-emerald-400" />
                  <span>Daftar Akun Google Diizinkan (Allowlist)</span>
                </span>
                <span className="text-[10px] text-slate-400">{allowedAccounts.length} akun</span>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setIsSavingCloud(true);
                  const res = await addAllowedAccount({
                    email: allowEmail,
                    displayName: allowName || allowEmail.split('@')[0],
                    role: allowRole,
                  });
                  setCloudNotice(res.message);
                  if (res.success) {
                    setAllowEmail('');
                    setAllowName('');
                  }
                  setIsSavingCloud(false);
                }}
                className="grid grid-cols-1 sm:grid-cols-3 gap-2"
              >
                <input
                  type="email"
                  required
                  value={allowEmail}
                  onChange={(e) => setAllowEmail(e.target.value)}
                  placeholder="email.guru@gmail.com"
                  className="sm:col-span-2 text-xs px-3 py-2 bg-[#080f1e] border border-slate-700 rounded-lg text-white focus:outline-hidden focus:ring-1 focus:ring-emerald-500"
                />
                <select
                  value={allowRole}
                  onChange={(e) =>
                    setAllowRole(
                      e.target.value === 'Pengawas'
                        ? 'Pengawas'
                        : e.target.value === 'Admin Sekolah'
                          ? 'Admin Sekolah'
                          : 'Guru Mapel'
                    )
                  }
                  className="text-xs px-2.5 py-2 bg-[#080f1e] border border-slate-700 rounded-lg text-white focus:outline-hidden focus:ring-1 focus:ring-emerald-500"
                >
                  <option value="Guru Mapel">Guru Mapel</option>
                  <option value="Pengawas">Pengawas</option>
                  <option value="Admin Sekolah">Admin Sekolah</option>
                </select>
                <input
                  type="text"
                  value={allowName}
                  onChange={(e) => setAllowName(e.target.value)}
                  placeholder="Nama lengkap guru/pengawas"
                  className="sm:col-span-2 text-xs px-3 py-2 bg-[#080f1e] border border-slate-700 rounded-lg text-white focus:outline-hidden focus:ring-1 focus:ring-emerald-500"
                />
                <button
                  type="submit"
                  disabled={isSavingCloud}
                  className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg cursor-pointer"
                >
                  + Izinkan Email
                </button>
              </form>

              <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                {allowedAccounts.length === 0 ? (
                  <p className="text-[11px] text-slate-500 py-2 text-center">
                    Belum ada akun guru/pengawas tambahan di allowlist.
                  </p>
                ) : (
                  allowedAccounts.map((acc) => (
                    <div
                      key={acc.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#080f1e] border border-slate-800 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-white truncate">{acc.displayName}</div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {acc.email} · {acc.role}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleAllowedAccount(acc.id, !acc.isActive)}
                          title={acc.isActive ? 'Nonaktifkan sementara' : 'Aktifkan kembali'}
                          className={`p-1.5 rounded-md cursor-pointer ${
                            acc.isActive
                              ? 'text-emerald-400 hover:bg-emerald-950/60'
                              : 'text-slate-500 hover:bg-slate-800'
                          }`}
                        >
                          <Power className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeAllowedAccount(acc.id)}
                          title="Hapus dari allowlist"
                          className="p-1.5 rounded-md text-rose-400 hover:bg-rose-950/60 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 3. 4 Stat Cards Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Total Quiz */}
        <div className="bg-[#0b1324] border border-slate-800/80 rounded-2xl p-5 space-y-4 shadow-sm hover:border-slate-700/80 transition-colors">
          <div className="w-9 h-9 rounded-xl bg-indigo-950/80 border border-indigo-800/50 text-indigo-400 flex items-center justify-center">
            <BarChart2 className="w-4 h-4" />
          </div>
          <div>
            <div className="text-3xl font-extrabold font-mono text-white tracking-tight">
              {totalQuiz}
            </div>
            <div className="text-xs text-slate-400 mt-1 font-medium">Total Quiz</div>
          </div>
        </div>

        {/* Card 2: Total Soal */}
        <div className="bg-[#0b1324] border border-slate-800/80 rounded-2xl p-5 space-y-4 shadow-sm hover:border-slate-700/80 transition-colors">
          <div className="w-9 h-9 rounded-xl bg-teal-950/80 border border-teal-800/50 text-teal-400 flex items-center justify-center">
            <HelpCircle className="w-4 h-4" />
          </div>
          <div>
            <div className="text-3xl font-extrabold font-mono text-white tracking-tight">
              {totalSoal}
            </div>
            <div className="text-xs text-slate-400 mt-1 font-medium">Total Soal</div>
          </div>
        </div>

        {/* Card 3: Google Forms */}
        <div className="bg-[#0b1324] border border-slate-800/80 rounded-2xl p-5 space-y-4 shadow-sm hover:border-slate-700/80 transition-colors">
          <div className="w-9 h-9 rounded-xl bg-amber-950/80 border border-amber-800/50 text-amber-400 flex items-center justify-center">
            <FileText className="w-4 h-4" />
          </div>
          <div>
            <div className="text-3xl font-extrabold font-mono text-white tracking-tight">
              {googleFormsCount}
            </div>
            <div className="text-xs text-slate-400 mt-1 font-medium">Google Forms</div>
          </div>
        </div>

        {/* Card 4: Token Aktif */}
        <div className="bg-[#0b1324] border border-slate-800/80 rounded-2xl p-5 space-y-4 shadow-sm hover:border-slate-700/80 transition-colors">
          <div className="w-9 h-9 rounded-xl bg-rose-950/80 border border-rose-800/50 text-rose-400 flex items-center justify-center">
            <Key className="w-4 h-4" />
          </div>
          <div>
            <div className="text-3xl font-extrabold font-mono text-white tracking-tight">
              {totalTokensCount > 0 ? (
                <>
                  {activeTokensCount}
                  <span className="text-lg font-normal text-slate-500">/{totalTokensCount}</span>
                </>
              ) : (
                '0/0'
              )}
            </div>
            <div className="text-xs text-slate-400 mt-1 font-medium">Token Aktif</div>
          </div>
        </div>
      </div>

      {/* 4. Section: Pelanggaran Ujian (Admin/Pengawas) vs Penilaian Siswa (Guru Mapel) */}
      {isSchoolAdmin || isPengawas ? (
        <div className="bg-[#0b1324] border border-slate-800/80 rounded-2xl p-5 space-y-4 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-slate-800/60 pb-3.5">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-rose-950/70 border border-rose-900/60 text-rose-400 flex items-center justify-center shrink-0">
                <ShieldAlert className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white">Pelanggaran Ujian</h3>
                <p className="text-[11px] text-slate-400">
                  {recentViolations.length} pelanggaran hari ini · menampilkan 24 jam terakhir
                </p>
              </div>
            </div>

            <button
              onClick={() => onNavigate('pelanggaran')}
              className="text-xs text-indigo-400 hover:text-indigo-300 font-medium flex items-center gap-1 transition-colors self-start sm:self-auto cursor-pointer"
            >
              <span>Lihat riwayat lengkap</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Empty state or recent violations list */}
          {recentViolations.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">
              Belum ada pelanggaran dalam 24 jam terakhir. 👍
            </div>
          ) : (
            <div className="space-y-2 pt-1">
              {recentViolations.slice(0, 3).map((v) => {
                const dt = new Date(Number(v.timestamp) || Date.now());
                const timeStr = isNaN(dt.getTime())
                  ? '-'
                  : dt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
                return (
                  <div
                    key={v.id}
                    className="flex items-center justify-between p-3 rounded-xl bg-slate-900/50 border border-slate-800/80 text-xs"
                  >
                    <div>
                      <span className="font-semibold text-slate-200">{v.studentName || 'Siswa'}</span>
                      <span className="text-slate-500 ml-2">({v.kelas || '-'})</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-rose-400 font-semibold">{v.type}</span>
                      <span className="text-slate-500 font-mono text-[11px]">
                        {timeStr}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="bg-[#0b1324] border border-slate-800/80 rounded-2xl p-5 space-y-4 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-slate-800/60 pb-3.5">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-emerald-950/70 border border-emerald-900/60 text-emerald-400 flex items-center justify-center shrink-0">
                <Award className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white">Nilai &amp; Evaluasi Siswa Terbaru</h3>
                <p className="text-[11px] text-slate-400">
                  {scores.length} hasil pengerjaan siswa terekam · siap direkap oleh Guru Mapel
                </p>
              </div>
            </div>

            <button
              onClick={() => onNavigate('rekap')}
              className="text-xs text-emerald-400 hover:text-emerald-300 font-medium flex items-center gap-1 transition-colors self-start sm:self-auto cursor-pointer"
            >
              <span>Buka rekap nilai lengkap</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {scores.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">
              Belum ada nilai siswa masuk. Distribusikan token atau Google Form ujian ke peserta.
            </div>
          ) : (
            <div className="space-y-2 pt-1">
              {scores.slice(0, 3).map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between p-3 rounded-xl bg-slate-900/50 border border-slate-800/80 text-xs"
                >
                  <div>
                    <span className="font-semibold text-slate-200">{s.studentName}</span>
                    <span className="text-slate-500 ml-2">({s.kelas || '-'})</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono font-bold text-emerald-400">
                      {s.percentage}%
                    </span>
                    <span className="text-slate-400 font-mono text-[11px]">
                      {s.statusKetuntasan}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 5. Lower Section: 2 Columns (Aksi Cepat Left, Quiz/Token Terbaru Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Aksi Cepat */}
        <div className="lg:col-span-5 space-y-3.5">
          <h2 className="text-base font-bold text-white tracking-tight">
            {isPengawas ? 'Aksi Cepat Pengawas' : 'Aksi Cepat'}
          </h2>

          {isPengawas ? (
            <div className="space-y-3">
              <button
                onClick={() => onNavigate('monitoring')}
                className="w-full text-left p-3.5 rounded-2xl bg-[#0b1324] border border-slate-800/80 hover:border-slate-700 hover:bg-[#0e172c] transition-all flex items-center justify-between group cursor-pointer shadow-sm"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-950/80 border border-indigo-800/60 text-indigo-400 flex items-center justify-center shrink-0">
                    <Radio className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-xs font-bold text-white group-hover:text-indigo-300 transition-colors">
                      Ujian Live (Pengawasan)
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Pantau peserta ruang &amp; jeda/mulai ujian
                    </div>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-white transition-colors" />
              </button>

              <button
                onClick={() => onNavigate('monitor_login')}
                className="w-full text-left p-3.5 rounded-2xl bg-[#0b1324] border border-slate-800/80 hover:border-slate-700 hover:bg-[#0e172c] transition-all flex items-center justify-between group cursor-pointer shadow-sm"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-teal-950/80 border border-teal-800/60 text-teal-400 flex items-center justify-center shrink-0">
                    <Laptop className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-xs font-bold text-white group-hover:text-teal-300 transition-colors">
                      Monitor Login &amp; ID PC
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Cek perangkat laptop/HP siswa aktif
                    </div>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-white transition-colors" />
              </button>

              <button
                onClick={() => onNavigate('pelanggaran')}
                className="w-full text-left p-3.5 rounded-2xl bg-[#0b1324] border border-slate-800/80 hover:border-slate-700 hover:bg-[#0e172c] transition-all flex items-center justify-between group cursor-pointer shadow-sm"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-rose-950/80 border border-rose-800/60 text-rose-400 flex items-center justify-center shrink-0">
                    <ShieldAlert className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-xs font-bold text-white group-hover:text-rose-300 transition-colors">
                      Riwayat Pelanggaran
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Audit pindah tab, fullscreen &amp; cetak berita acara
                    </div>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-white transition-colors" />
              </button>

              <button
                onClick={() => onNavigate('exam_participants')}
                className="w-full text-left p-3.5 rounded-2xl bg-[#0b1324] border border-slate-800/80 hover:border-slate-700 hover:bg-[#0e172c] transition-all flex items-center justify-between group cursor-pointer shadow-sm"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-950/80 border border-amber-800/60 text-amber-400 flex items-center justify-center shrink-0">
                    <GraduationCap className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-xs font-bold text-white group-hover:text-amber-300 transition-colors">
                      Daftar Peserta &amp; Kode Akses
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Lihat peserta &amp; salin kode akses 7 angka
                    </div>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-white transition-colors" />
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Action 1: Generate Soal AI */}
              <button
                onClick={() => onNavigate('generator')}
                className="w-full text-left p-3.5 rounded-2xl bg-[#0b1324] border border-slate-800/80 hover:border-slate-700 hover:bg-[#0e172c] transition-all flex items-center justify-between group cursor-pointer shadow-sm"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-teal-950/80 border border-teal-800/60 text-teal-400 flex items-center justify-center shrink-0">
                    <Sparkles className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-xs font-bold text-white group-hover:text-teal-300 transition-colors">
                      Generate Soal AI
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Buat soal otomatis dengan AI
                    </div>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-white transition-colors" />
              </button>

              {/* Action 2: Bank Soal */}
              <button
                onClick={() => onNavigate('bank')}
                className="w-full text-left p-3.5 rounded-2xl bg-[#0b1324] border border-slate-800/80 hover:border-slate-700 hover:bg-[#0e172c] transition-all flex items-center justify-between group cursor-pointer shadow-sm"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-950/80 border border-indigo-800/60 text-indigo-400 flex items-center justify-center shrink-0">
                    <BarChart2 className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-xs font-bold text-white group-hover:text-indigo-300 transition-colors">
                      Bank Soal
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Lihat koleksi soal Anda
                    </div>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-white transition-colors" />
              </button>

              {/* Action 3: Token Siswa */}
              <button
                onClick={() => onNavigate('token')}
                className="w-full text-left p-3.5 rounded-2xl bg-[#0b1324] border border-slate-800/80 hover:border-slate-700 hover:bg-[#0e172c] transition-all flex items-center justify-between group cursor-pointer shadow-sm"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-950/80 border border-amber-800/60 text-amber-400 flex items-center justify-center shrink-0">
                    <Key className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-xs font-bold text-white group-hover:text-amber-300 transition-colors">
                      Token Siswa
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Kelola token akses ujian
                    </div>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-white transition-colors" />
              </button>

              {!isSchoolAdmin && (
                <button
                  onClick={() => onNavigate('rekap')}
                  className="w-full text-left p-3.5 rounded-2xl bg-[#0b1324] border border-slate-800/80 hover:border-slate-700 hover:bg-[#0e172c] transition-all flex items-center justify-between group cursor-pointer shadow-sm"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-emerald-950/80 border border-emerald-800/60 text-emerald-400 flex items-center justify-center shrink-0">
                      <Award className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="text-xs font-bold text-white group-hover:text-emerald-300 transition-colors">
                        Rekap Nilai Siswa
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Evaluasi &amp; unduh laporan nilai mapel
                      </div>
                    </div>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-white transition-colors" />
                </button>
              )}

              {/* Subscription Card: Paket Basic (Admin Sekolah only) */}
              {isSchoolAdmin && (
                <div className="p-4 rounded-2xl bg-[#0b1324] border border-emerald-900/40 space-y-3 shadow-sm">
                  <button
                    onClick={() => onNavigate('paket')}
                    className="w-full text-left flex items-start justify-between cursor-pointer group"
                  >
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-xl bg-emerald-950/80 border border-emerald-800/60 text-emerald-400 flex items-center justify-center shrink-0 mt-0.5">
                        <CheckCircle2 className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-400">Paket Anda</div>
                        <div className="text-xs font-bold text-emerald-400 mt-0.5">
                          Paket Basic
                        </div>
                        <div className="text-[11px] text-emerald-400/90 font-medium">
                          Siswa ujian bersamaan tanpa batas
                        </div>
                        <div className="text-[10px] text-slate-500 mt-1 font-mono">
                          Aktif s/d 07 Sep 2027
                        </div>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-white transition-colors mt-2" />
                  </button>

                  <div className="pt-2 border-t border-slate-800/80">
                    <button
                      onClick={() => onNavigate('paket')}
                      className="w-full text-left text-[11px] text-slate-400 hover:text-white flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Zap className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span>Upgrade Paket Sekolah Pro: siswa tanpa batas + 10 akun guru</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Column: Token Ruang Ujian (Pengawas) or Quiz Terbaru (Admin/Guru Mapel) */}
        {isPengawas ? (
          <div className="lg:col-span-7 space-y-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white tracking-tight">
                Ruang &amp; Token Ujian Aktif
              </h2>
              <button
                onClick={() => onNavigate('monitoring')}
                className="text-xs text-indigo-400 hover:text-indigo-300 font-medium flex items-center gap-1 transition-colors cursor-pointer"
              >
                <span>Buka Pengawasan Live</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="space-y-3">
              {!managedTokens || managedTokens.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 bg-[#0b1324] border border-slate-800/80 rounded-2xl">
                  Belum ada token ujian aktif. Buka menu Token Siswa untuk membuat atau mengaktifkan sesi ruang ujian.
                </div>
              ) : (
                managedTokens.slice(0, 5).map((tok) => (
                  <div
                    key={tok.token}
                    onClick={() => onNavigate('monitoring')}
                    className="p-4 rounded-2xl bg-[#0b1324] border border-slate-800/80 hover:border-slate-700 hover:bg-[#0e172c] transition-all flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 cursor-pointer group shadow-sm"
                  >
                    <div className="flex items-center gap-3.5">
                      <div className="px-3 h-11 rounded-xl bg-indigo-950/80 border border-indigo-800/60 text-indigo-300 flex items-center justify-center font-mono font-extrabold text-xs tracking-widest shrink-0">
                        {tok.token}
                      </div>
                      <div>
                        <h4 className="text-xs font-bold text-white group-hover:text-indigo-300 transition-colors line-clamp-1">
                          {tok.quizTitle || 'Ujian CBT'}
                        </h4>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {tok.subject || 'Umum'} · {tok.grade || 'SMP'} · {tok.durationMinutes ?? 90} menit
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 self-start sm:self-auto">
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border ${
                          tok.isActive !== false
                            ? 'text-emerald-300 bg-emerald-950/50 border-emerald-800/60'
                            : 'text-amber-300 bg-amber-950/50 border-amber-800/60'
                        }`}
                      >
                        {tok.isActive !== false ? 'Token Aktif' : 'Dijeda'}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : (
          <div className="lg:col-span-7 space-y-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white tracking-tight">Quiz Terbaru</h2>
              <button
                onClick={() => onNavigate('bank')}
                className="text-xs text-indigo-400 hover:text-indigo-300 font-medium flex items-center gap-1 transition-colors cursor-pointer"
              >
                <span>Lihat Semua</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* List of Quizzes */}
            <div className="space-y-3">
              {packages.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 bg-[#0b1324] border border-slate-800/80 rounded-2xl">
                  Belum ada kuis yang dibuat. Klik Generate Soal AI untuk membuat kuis baru!
                </div>
              ) : (
                packages.slice(0, 5).map((pkg) => {
                  const gradeStr = String(pkg.grade || 'SMP');
                  const titleStr = String(pkg.title || pkg.subject || 'Kuis');
                  const subjectStr = String(pkg.subject || 'Umum');
                  const badgeTop = gradeStr.includes('SMA') ? 'SMA' : gradeStr.includes('SD') ? 'SD' : 'SMP';
                  const badgeSub = gradeStr.includes('7')
                    ? 'Kelas 7'
                    : gradeStr.includes('8')
                    ? 'Kelas 8'
                    : gradeStr.includes('9')
                    ? 'Kelas 9'
                    : '';
                  const hasRealForm = isValidGoogleFormUrl(pkg.googleFormUrl);

                  return (
                    <div
                      key={pkg.id}
                      onClick={() => onSelectPackageForDistribution(pkg)}
                      className="p-4 rounded-2xl bg-[#0b1324] border border-slate-800/80 hover:border-slate-700 hover:bg-[#0e172c] transition-all flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 cursor-pointer group shadow-sm"
                    >
                      <div className="flex items-center gap-3.5">
                        {/* Subject/Grade Box */}
                        <div className="w-12 h-12 rounded-xl bg-[#131d36] border border-indigo-900/50 text-indigo-400 flex flex-col items-center justify-center text-center p-1 shrink-0 font-bold">
                          <span className="text-[11px] leading-tight text-indigo-300">{badgeTop}</span>
                          {badgeSub && (
                            <span className="text-[9px] leading-tight text-indigo-400 font-normal">{badgeSub}</span>
                          )}
                        </div>

                        <div>
                          <h4 className="text-xs font-bold text-white group-hover:text-indigo-300 transition-colors line-clamp-1">
                            {titleStr}
                          </h4>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            {subjectStr} · {(pkg.questions || []).length} soal · {pkg.timeAgo || pkg.createdAt || 'Baru saja'}
                          </div>
                        </div>
                      </div>

                      {/* Right Tag Badges */}
                      <div className="flex items-center gap-2 self-start sm:self-auto">
                        {hasRealForm ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-400 bg-emerald-950/60 border border-emerald-900/60 px-2 py-0.5 rounded-md">
                            <Check className="w-3 h-3 text-emerald-400" />
                            Form
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold text-slate-400 bg-slate-800/70 border border-slate-700/60 px-2 py-0.5 rounded-md">
                            CBT Lokal
                          </span>
                        )}
                        <span className="text-[10px] font-semibold text-emerald-300 bg-emerald-950/40 border border-emerald-900/40 px-2 py-0.5 rounded-md">
                          {pkg.status || 'Siap'}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* UTS Schedule Modal */}
      {showUtsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="bg-[#0b1324] border border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <Calendar className="w-4 h-4 text-indigo-400" />
                <span>Jadwalkan UTS / Ujian Sekolah</span>
              </div>
              <button
                onClick={() => setShowUtsModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-400">
              Sistem Soalpintar.ai menggunakan data jadwal ini untuk menyiapkan dan mengalokasikan server agar pengerjaan siswa tidak mengalami lag atau kendala akses.
            </p>

            <form onSubmit={handleSaveUts} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Tanggal Pelaksanaan UTS:
                </label>
                <input
                  type="date"
                  value={utsDate}
                  onChange={(e) => setUtsDate(e.target.value)}
                  className="w-full text-xs bg-slate-900 border border-slate-700 rounded-xl p-2.5 text-white"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Perkiraan Jumlah Siswa Bersamaan:
                </label>
                <input
                  type="number"
                  value={utsStudentCount}
                  onChange={(e) => setUtsStudentCount(e.target.value)}
                  placeholder="Contoh: 320"
                  className="w-full text-xs font-mono bg-slate-900 border border-slate-700 rounded-xl p-2.5 text-white"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Keterangan / Jenjang:
                </label>
                <input
                  type="text"
                  value={utsNotes}
                  onChange={(e) => setUtsNotes(e.target.value)}
                  className="w-full text-xs bg-slate-900 border border-slate-700 rounded-xl p-2.5 text-white"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowUtsModal(false)}
                  className="px-3.5 py-1.5 text-xs text-slate-400 hover:text-white"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl"
                >
                  Simpan Jadwal Server
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
