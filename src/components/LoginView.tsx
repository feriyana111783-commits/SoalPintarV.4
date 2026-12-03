import React, { useState } from 'react';
import {
  ShieldCheck,
  GraduationCap,
  Users,
  Mail,
  Lock,
  Eye,
  EyeOff,
  LogIn,
  KeyRound,
  User,
  Hash,
  BookOpen,
  AlertTriangle,
  Sparkles,
  UserPlus,
  Building2,
  CheckCircle2,
  Monitor,
  Smartphone,
} from 'lucide-react';
import { ManagedTokenEntry, TeacherAccount, ExamParticipantRecord } from '../types';
import { parseResponseJsonSafe } from '../utils/safeFetchJson';
import { setStudentExamSessionToken } from '../utils/apiClient';
import { useFirebase } from '../contexts/FirebaseContext';
import {
  getSyncDeviceId,
  getOrCreateDeviceId,
  detectDeviceCategory,
  getDeviceSystemMeta,
} from '../utils/deviceId';

export interface TeacherAuthPayload {
  role: 'teacher';
  accountRole?: 'Guru Mapel' | 'Admin Sekolah' | 'Pengawas';
  name: string;
  email: string;
  loggedInAt: number;
}

export interface StudentAuthPayload {
  role: 'student';
  name: string;
  nisn: string;
  kelas: string;
  token: string;
  loggedInAt: number;
}

export type AuthSession = TeacherAuthPayload | StudentAuthPayload;

interface LoginViewProps {
  defaultRole?: 'teacher' | 'student';
  defaultToken?: string;
  defaultGuruName?: string;
  activeExamToken?: string;
  availableTokens?: ManagedTokenEntry[];
  registeredTeachers?: TeacherAccount[];
  registeredParticipants?: ExamParticipantRecord[];
  onRegisterTeacher?: (
    payload: Omit<TeacherAccount, 'id' | 'createdAt'>
  ) => Promise<{ success: boolean; activated?: boolean; message?: string; teacher?: TeacherAccount }>;
  onLoginSuccess: (session: AuthSession) => void;
  onGoogleLoginPendingChange?: (pending: boolean) => void;
}

export const LoginView: React.FC<LoginViewProps> = ({
  defaultRole = 'teacher',
  defaultToken = '',
  defaultGuruName = 'Apendi Mukdor, S.Pd.',
  activeExamToken = '',
  availableTokens = [],
  registeredTeachers = [],
  registeredParticipants = [],
  onRegisterTeacher,
  onLoginSuccess,
  onGoogleLoginPendingChange,
}) => {
  const [roleTab, setRoleTab] = useState<'guru' | 'pengawas' | 'admin' | 'student'>(
    defaultRole === 'student' ? 'student' : 'guru'
  );
  const [teacherMode, setTeacherMode] = useState<'login' | 'register'>('login');

  // Teacher / Admin login form state
  const [teacherEmail, setTeacherEmail] = useState('');
  const [teacherPassword, setTeacherPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Teacher / Admin registration form state
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regSubject, setRegSubject] = useState('');
  const [regSchool, setRegSchool] = useState('');
  const [regRole, setRegRole] = useState<'Pengawas' | 'Guru Mapel' | 'Admin Sekolah'>('Guru Mapel');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);

  // Student login form state
  const [studentToken, setStudentToken] = useState(String(defaultToken || '').toUpperCase());
  const [studentName, setStudentName] = useState('');
  const [studentNisn, setStudentNisn] = useState('');
  const [studentKelas, setStudentKelas] = useState('');
  const [manualKelasMode, setManualKelasMode] = useState(false);
  const [autoMatchedInfo, setAutoMatchedInfo] = useState<string | null>(null);
  const autoFilledByNisnRef = React.useRef(false);

  const {
    signInWithGoogle,
    getLastAuthError,
    signOutFirebase,
    isSigningIn: isFirebaseSigningIn,
    authError: firebaseAuthError,
  } = useFirebase();

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  React.useEffect(() => {
    if (firebaseAuthError && roleTab !== 'student') {
      setErrorMsg(firebaseAuthError);
    }
  }, [firebaseAuthError, roleTab]);
  const [isLoading, setIsLoading] = useState(false);
  const [showGoogleResetPanel, setShowGoogleResetPanel] = useState(false);
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [isResettingViaGoogle, setIsResettingViaGoogle] = useState(false);
  const [deviceId, setDeviceId] = useState<string>(() => getSyncDeviceId());
  const deviceType = React.useMemo(() => detectDeviceCategory(), []);

  const [manualTeacherEmailMode, setManualTeacherEmailMode] = useState(false);
  const [manualNameMode, setManualNameMode] = useState(false);

  const [serverRoomsList, setServerRoomsList] = useState<any[]>([]);
  const [serverRoomsLoaded, setServerRoomsLoaded] = useState(false);
  const [serverParticipants, setServerParticipants] = useState<ExamParticipantRecord[]>([]);
  const [serverParticipantsLoaded, setServerParticipantsLoaded] = useState(false);
  const [serverTeachers, setServerTeachers] = useState<TeacherAccount[]>([]);

  React.useEffect(() => {
    let active = true;
    fetch('/api/portal/rooms', { credentials: 'include' })
      .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
      .then((data) => {
        if (active && data?.success && Array.isArray(data.rooms)) {
          setServerRoomsList(data.rooms);
          setServerRoomsLoaded(true);
        }
      })
      .catch(() => {
        // Ignore offline error
      });

    fetch('/api/portal/participants', { credentials: 'include' })
      .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
      .then((data) => {
        if (active && data?.success && Array.isArray(data.participants)) {
          setServerParticipants(data.participants);
          setServerParticipantsLoaded(true);
        }
      })
      .catch(() => {
        // Ignore offline error
      });

    fetch('/api/portal/teachers', {
      method: 'GET',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
    })
      .then((res) => (res.ok ? parseResponseJsonSafe(res) : null))
      .then((data) => {
        if (active && data?.success && Array.isArray(data.teachers)) {
          setServerTeachers(data.teachers);
        }
      })
      .catch(() => {
        // Ignore offline error
      });
    return () => {
      active = false;
    };
  }, []);

  const mergedTeachers = React.useMemo(() => {
    const byEmail = new Map<string, TeacherAccount>();
    for (const t of [...registeredTeachers, ...serverTeachers]) {
      if (!t || !t.email || !t.name) continue;
      const key = String(t.email).trim().toLowerCase();
      if (!byEmail.has(key)) {
        byEmail.set(key, t);
      }
    }
    return Array.from(byEmail.values());
  }, [registeredTeachers, serverTeachers]);

  const registeredGuruList = React.useMemo(() => {
    return mergedTeachers
      .filter((t) => t.status !== 'Nonaktif' && t.role === 'Guru Mapel')
      .sort((a, b) => a.name.localeCompare(b.name, 'id'));
  }, [mergedTeachers]);

  const registeredPengawasList = React.useMemo(() => {
    return mergedTeachers
      .filter((t) => t.status !== 'Nonaktif' && t.role === 'Pengawas')
      .sort((a, b) => a.name.localeCompare(b.name, 'id'));
  }, [mergedTeachers]);

  const activeTeacherListForTab = React.useMemo(() => {
    if (roleTab === 'guru') return registeredGuruList;
    if (roleTab === 'pengawas') return registeredPengawasList;
    return [];
  }, [roleTab, registeredGuruList, registeredPengawasList]);

  const selectedTeacherAccount = React.useMemo(() => {
    const clean = teacherEmail.trim().toLowerCase();
    return activeTeacherListForTab.find(
      (t) => String(t.email || '').trim().toLowerCase() === clean
    );
  }, [activeTeacherListForTab, teacherEmail]);

  React.useEffect(() => {
    if (
      (roleTab === 'guru' || roleTab === 'pengawas') &&
      teacherMode === 'login' &&
      !manualTeacherEmailMode &&
      activeTeacherListForTab.length > 0 &&
      !selectedTeacherAccount
    ) {
      setTeacherEmail(activeTeacherListForTab[0].email);
    }
  }, [
    roleTab,
    teacherMode,
    manualTeacherEmailMode,
    activeTeacherListForTab,
    selectedTeacherAccount,
  ]);

  const mergedParticipants = React.useMemo(() => {
    const sourceList = serverParticipantsLoaded
      ? serverParticipants
      : registeredParticipants;
    const byKey = new Map<string, ExamParticipantRecord>();
    for (const p of sourceList) {
      if (!p || !p.name) continue;
      const nisnKey = p.nisn && p.nisn !== '-' ? p.nisn.trim().toLowerCase() : '';
      const key = nisnKey || p.id || p.name.trim().toLowerCase();
      if (!byKey.has(key)) {
        byKey.set(key, p);
      }
    }
    return Array.from(byKey.values());
  }, [serverParticipants, serverParticipantsLoaded, registeredParticipants]);

  const activeParticipantsList = React.useMemo(() => {
    return mergedParticipants
      .filter((p) => p.status !== 'Nonaktif')
      .sort((a, b) => a.name.localeCompare(b.name, 'id'));
  }, [mergedParticipants]);

  const participantClassOptions = React.useMemo(() => {
    const classSet = new Set<string>();
    for (const p of activeParticipantsList) {
      const k = String(p.kelas || '').trim();
      if (k && k !== '-') classSet.add(k);
    }
    return Array.from(classSet).sort((a, b) => a.localeCompare(b, 'id'));
  }, [activeParticipantsList]);

  const filteredParticipantOptions = React.useMemo(() => {
    if (!studentKelas || manualKelasMode) return activeParticipantsList;
    const matched = activeParticipantsList.filter((p) => p.kelas === studentKelas);
    return matched.length > 0 ? matched : activeParticipantsList;
  }, [activeParticipantsList, studentKelas, manualKelasMode]);

  // If only 1 class exists or none chosen yet when switching to student mode, preselect if single class
  React.useEffect(() => {
    if (participantClassOptions.length === 0) {
      if (autoMatchedInfo) setAutoMatchedInfo(null);
      return;
    }
    if (!studentKelas && !manualKelasMode && participantClassOptions.length === 1) {
      setStudentKelas(participantClassOptions[0]);
      setAutoMatchedInfo(`Kelas otomatis dari Peserta Ujian (${participantClassOptions[0]})`);
    }
  }, [participantClassOptions, studentKelas, manualKelasMode, autoMatchedInfo]);

  const findLocalParticipant = React.useCallback(
    (opts: { nisn?: string; name?: string; id?: string }): ExamParticipantRecord | undefined => {
      const cleanId = String(opts.id || '').trim();
      const cleanNisn = String(opts.nisn || '').trim().toLowerCase();
      const cleanName = String(opts.name || '').trim().toLowerCase();
      if (cleanId) {
        const byId = mergedParticipants.find((p) => p.id === cleanId);
        if (byId) return byId;
      }
      if (cleanNisn && cleanNisn !== '-') {
        const byNisn = mergedParticipants.find(
          (p) => p.nisn && p.nisn !== '-' && p.nisn.trim().toLowerCase() === cleanNisn
        );
        if (byNisn) return byNisn;
      }
      if (cleanName) {
        const nameMatches = mergedParticipants.filter(
          (p) => p.name.trim().toLowerCase() === cleanName
        );
        if (nameMatches.length === 1) return nameMatches[0];
        if (nameMatches.length > 1 && cleanNisn) {
          return nameMatches.find((p) => p.nisn.trim().toLowerCase() === cleanNisn);
        }
      }
      return undefined;
    },
    [mergedParticipants]
  );

  const applyParticipantAutoFill = React.useCallback(
    (p: ExamParticipantRecord, sourceField: 'nisn' | 'name' | 'select') => {
      if ((sourceField === 'nisn' || sourceField === 'select') && p.name) {
        setStudentName(p.name);
      }
      if (p.kelas && p.kelas !== '-') {
        setStudentKelas(p.kelas);
        setManualKelasMode(false);
        setAutoMatchedInfo(`Diambil dari Peserta Ujian (${p.name} · ${p.kelas})`);
      }
    },
    []
  );

  const activeTokenOptions = React.useMemo(() => {
    const now = Date.now();
    const byToken = new Map<
      string,
      { token: string; label: string; quizTitle: string; subject: string }
    >();

    for (const r of serverRoomsList) {
      const code = String(r?.token || '').trim().toUpperCase();
      if (!code || r?.isActive === false) continue;
      if (r?.expiryDateTime) {
        const exp = new Date(r.expiryDateTime).getTime();
        if (Number.isFinite(exp) && exp > 0 && now > exp) continue;
      }
      byToken.set(code, {
        token: code,
        label: '',
        quizTitle: String(r.title || 'Ujian CBT'),
        subject: String(r.subject || 'Umum'),
      });
    }

    if (!serverRoomsLoaded) {
      for (const t of availableTokens) {
        const code = String(t.token || '').trim().toUpperCase();
        if (!code || t.isActive === false) continue;
        if (t.expiryDateTime) {
          const exp = new Date(t.expiryDateTime).getTime();
          if (Number.isFinite(exp) && exp > 0 && now > exp) continue;
        }
        if (!byToken.has(code)) {
          byToken.set(code, {
            token: code,
            label: t.label || '',
            quizTitle: t.quizTitle || 'Ujian CBT',
            subject: t.subject || 'Umum',
          });
        }
      }
    }

    return Array.from(byToken.values());
  }, [availableTokens, serverRoomsList, serverRoomsLoaded]);

  React.useEffect(() => {
    let active = true;
    getOrCreateDeviceId().then((id) => {
      if (active && id) setDeviceId(id);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleTeacherLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const isAdminTab = roleTab === 'admin';
    const isPengawasTab = roleTab === 'pengawas';
    const isGuruTab = roleTab === 'guru';
    const trimmedEmail = teacherEmail.trim().toLowerCase();

    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('Harap masukkan alamat email yang valid.');
      return;
    }

    if (!teacherPassword) {
      setErrorMsg('Kata sandi wajib diisi.');
      return;
    }

    const validateRoleMatch = (accRole: TeacherAccount['role']): string | null => {
      if (isAdminTab && accRole !== 'Admin Sekolah') {
        return `Akun ini terdaftar sebagai ${accRole}. Silakan masuk melalui tab ${
          accRole === 'Pengawas' ? 'Pengawas Ujian' : 'Guru Mapel'
        }.`;
      }
      if (isPengawasTab && accRole !== 'Pengawas') {
        return `Akun ini terdaftar sebagai ${accRole}. Silakan masuk melalui tab ${
          accRole === 'Admin Sekolah' ? 'Admin Sekolah' : 'Guru Mapel'
        }.`;
      }
      if (isGuruTab && accRole !== 'Guru Mapel') {
        return `Akun ini terdaftar sebagai ${accRole}. Silakan masuk melalui tab ${
          accRole === 'Admin Sekolah' ? 'Admin Sekolah' : 'Pengawas Ujian'
        }.`;
      }
      return null;
    };

    setIsLoading(true);
    try {
      const res = await fetch('/api/teachers/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email: trimmedEmail, password: teacherPassword }),
      });
      const data = await parseResponseJsonSafe(res);
      if (res.ok && data?.success && data.teacher) {
        const serverRole: TeacherAccount['role'] =
          data.teacher.role === 'Admin Sekolah' || data.teacher.role === 'Pengawas'
            ? data.teacher.role
            : 'Guru Mapel';
        const roleMismatch = validateRoleMatch(serverRole);
        if (roleMismatch) {
          void fetch('/api/teachers/logout', {
            method: 'POST',
            credentials: 'include',
          }).catch(() => {});
          setErrorMsg(roleMismatch);
          return;
        }
        onLoginSuccess({
          role: 'teacher',
          accountRole: serverRole,
          name: data.teacher.name,
          email: data.teacher.email,
          loggedInAt: Date.now(),
        });
        return;
      }

      if (res.status === 401 && data?.needsPasswordSetup) {
        setShowGoogleResetPanel(true);
      }
      setErrorMsg(
        data?.message ||
          'Email atau kata sandi tidak valid. Silakan periksa kembali kredensial Anda.'
      );
    } catch {
      setErrorMsg('Tidak dapat terhubung ke server autentikasi. Pastikan server berjalan dan coba lagi.');
    } finally {
      setIsLoading(false);
    }
  };

  const validateRoleTabMatch = (accRole: TeacherAccount['role']): string | null => {
    if (roleTab === 'admin' && accRole !== 'Admin Sekolah') {
      return `Akun ini terdaftar sebagai ${accRole}. Silakan masuk melalui tab ${
        accRole === 'Pengawas' ? 'Pengawas Ujian' : 'Guru Mapel'
      }.`;
    }
    if (roleTab === 'pengawas' && accRole !== 'Pengawas') {
      return `Akun ini terdaftar sebagai ${accRole}. Silakan masuk melalui tab ${
        accRole === 'Admin Sekolah' ? 'Admin Sekolah' : 'Guru Mapel'
      }.`;
    }
    if (roleTab === 'guru' && accRole !== 'Guru Mapel') {
      return `Akun ini terdaftar sebagai ${accRole}. Silakan masuk melalui tab ${
        accRole === 'Admin Sekolah' ? 'Admin Sekolah' : 'Pengawas Ujian'
      }.`;
    }
    return null;
  };

  const handleGoogleTeacherLogin = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setIsLoading(true);
    onGoogleLoginPendingChange?.(true);
    try {
      const loggedUser = await signInWithGoogle();
      if (!loggedUser) {
        const latestErr = getLastAuthError() || firebaseAuthError;
        if (latestErr) {
          setErrorMsg(latestErr);
        }
        return;
      }

      const idToken = await loggedUser.getIdToken();
      const res = await fetch('/api/teachers/firebase-login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        credentials: 'include',
      });
      const data = await parseResponseJsonSafe(res);
      if (!res.ok || !data?.success || !data.teacher) {
        await signOutFirebase().catch(() => {});
        await fetch('/api/teachers/logout', {
          method: 'POST',
          credentials: 'include',
        }).catch(() => {});
        setErrorMsg(
          data?.message ||
            'Akun Google Anda belum terdaftar atau belum diizinkan untuk portal ini.'
        );
        return;
      }

      const serverRole: TeacherAccount['role'] =
        data.teacher.role === 'Admin Sekolah' || data.teacher.role === 'Pengawas'
          ? data.teacher.role
          : 'Guru Mapel';

      const roleMismatch = validateRoleTabMatch(serverRole);
      if (roleMismatch) {
        await signOutFirebase().catch(() => {});
        await fetch('/api/teachers/logout', {
          method: 'POST',
          credentials: 'include',
        }).catch(() => {});
        setErrorMsg(roleMismatch);
        return;
      }

      onLoginSuccess({
        role: 'teacher',
        accountRole: serverRole,
        name: data.teacher.name || loggedUser.displayName || loggedUser.email || 'Admin Sekolah',
        email: data.teacher.email || loggedUser.email || '',
        loggedInAt: Date.now(),
      });
    } catch {
      setErrorMsg('Gagal memverifikasi login Google Firebase. Silakan coba lagi.');
    } finally {
      onGoogleLoginPendingChange?.(false);
      setIsLoading(false);
    }
  };

  const handleResetPasswordViaGoogle = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!resetNewPassword || resetNewPassword.length < 8) {
      setErrorMsg('Kata sandi baru minimal 8 karakter.');
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setErrorMsg('Konfirmasi kata sandi baru tidak cocok.');
      return;
    }

    setIsResettingViaGoogle(true);
    onGoogleLoginPendingChange?.(true);
    try {
      const loggedUser = await signInWithGoogle();
      if (!loggedUser) {
        setErrorMsg(
          getLastAuthError() ||
            firebaseAuthError ||
            'Verifikasi Google dibatalkan atau gagal. Silakan login dengan akun Google yang terdaftar.'
        );
        return;
      }

      const idToken = await loggedUser.getIdToken();
      const res = await fetch('/api/teachers/reset-password-via-google', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        credentials: 'include',
        body: JSON.stringify({ newPassword: resetNewPassword }),
      });
      const data = await parseResponseJsonSafe(res);
      if (!res.ok || !data?.success || !data.teacher) {
        setErrorMsg(data?.message || 'Gagal mengatur ulang kata sandi melalui Google.');
        return;
      }

      const serverRole: TeacherAccount['role'] =
        data.teacher.role === 'Admin Sekolah' || data.teacher.role === 'Pengawas'
          ? data.teacher.role
          : 'Guru Mapel';

      setTeacherEmail(data.teacher.email || loggedUser.email || '');
      setTeacherPassword('');
      setResetNewPassword('');
      setResetConfirmPassword('');
      setShowGoogleResetPanel(false);
      setSuccessMsg(
        data.message || 'Kata sandi baru berhasil disimpan. Membuka dashboard...'
      );

      const mismatch = validateRoleTabMatch(serverRole);
      if (mismatch) {
        await signOutFirebase().catch(() => {});
        await fetch('/api/teachers/logout', {
          method: 'POST',
          credentials: 'include',
        }).catch(() => {});
        setErrorMsg(mismatch);
        return;
      }

      onLoginSuccess({
        role: 'teacher',
        accountRole: serverRole,
        name: data.teacher.name || loggedUser.displayName || 'Admin Sekolah',
        email: data.teacher.email || loggedUser.email || '',
        loggedInAt: Date.now(),
      });
    } catch {
      setErrorMsg('Tidak dapat menghubungi server untuk mengatur ulang kata sandi.');
    } finally {
      onGoogleLoginPendingChange?.(false);
      setIsResettingViaGoogle(false);
    }
  };

  const handleTeacherRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const cleanName = regName.trim();
    const cleanEmail = regEmail.trim().toLowerCase();

    if (!cleanName) {
      setErrorMsg('Nama lengkap wajib diisi.');
      return;
    }
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setErrorMsg('Harap masukkan alamat email yang valid.');
      return;
    }
    if (!regPassword || regPassword.length < 8) {
      setErrorMsg('Kata sandi minimal 8 karakter.');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setErrorMsg('Konfirmasi kata sandi tidak cocok.');
      return;
    }

    const assignedRole: TeacherAccount['role'] =
      roleTab === 'admin'
        ? 'Admin Sekolah'
        : roleTab === 'pengawas'
        ? 'Pengawas'
        : regRole === 'Admin Sekolah'
        ? 'Guru Mapel'
        : regRole;

    if (!onRegisterTeacher) {
      onLoginSuccess({
        role: 'teacher',
        accountRole: assignedRole,
        name: cleanName,
        email: cleanEmail,
        loggedInAt: Date.now(),
      });
      return;
    }

    setIsLoading(true);
    try {
      const result = await onRegisterTeacher({
        name: cleanName,
        email: cleanEmail,
        password: regPassword,
        subject: regSubject.trim(),
        school: regSchool.trim(),
        role: assignedRole,
        status: 'Aktif',
        source: 'portal_daftar',
      });

      if (!result.success) {
        setErrorMsg(result.message || 'Gagal mendaftarkan akun.');
        return;
      }

      if (result.activated === false) {
        setTeacherMode('login');
        setTeacherEmail(cleanEmail);
        setTeacherPassword('');
        setRegPassword('');
        setRegConfirmPassword('');
        setSuccessMsg(
          result.message ||
            'Pendaftaran berhasil dikirim! Akun menunggu aktivasi dari Admin Sekolah pada menu Pengguna Guru & Pengawas.'
        );
        return;
      }

      setSuccessMsg(`Akun ${assignedRole} berhasil didaftarkan & disimpan!`);
      onLoginSuccess({
        role: 'teacher',
        accountRole: result.teacher?.role || assignedRole,
        name: result.teacher?.name || cleanName,
        email: result.teacher?.email || cleanEmail,
        loggedInAt: Date.now(),
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleStudentLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const normalizedToken = studentToken.trim().toUpperCase();
    const trimmedName = studentName.trim();
    const trimmedNisn = studentNisn.trim();
    let resolvedKelas = studentKelas.trim();

    if (!normalizedToken) {
      setErrorMsg('Kode Token Ujian wajib diisi.');
      return;
    }
    if (!trimmedName || !trimmedNisn) {
      setErrorMsg('Harap lengkapi Nama Lengkap dan NISN Anda.');
      return;
    }

    const nameMatches = mergedParticipants.filter(
      (p) => p.name.trim().toLowerCase() === trimmedName.toLowerCase()
    );
    if (nameMatches.length > 0 && nameMatches.some((p) => p.nisn && p.nisn !== '-')) {
      const exactMatch = nameMatches.find(
        (p) => p.nisn && p.nisn !== '-' && p.nisn.trim().toLowerCase() === trimmedNisn.toLowerCase()
      );
      if (!exactMatch) {
        setErrorMsg(`NISN tidak sesuai dengan data peserta "${trimmedName}".`);
        return;
      }
    }

    // Try local auto-match from Peserta Ujian if kelas not selected or to validate status
    const localParticipant = findLocalParticipant({ nisn: trimmedNisn, name: trimmedName });
    if (localParticipant) {
      if (localParticipant.status === 'Nonaktif') {
        setErrorMsg(
          `Akun peserta "${localParticipant.name}" (${localParticipant.nisn}) sedang dinonaktifkan oleh pengawas.`
        );
        return;
      }
      if (!resolvedKelas && localParticipant.kelas && localParticipant.kelas !== '-') {
        resolvedKelas = localParticipant.kelas;
        setStudentKelas(resolvedKelas);
      }
    }

    if (!resolvedKelas) {
      setErrorMsg('Harap pilih atau isi Kelas / Rombel Anda.');
      return;
    }

    setIsLoading(true);
    try {
      // Check server Peserta Ujian registry for deactivated status or authoritative class
      try {
        const pRes = await fetch(
          `/api/portal/participants/lookup?nisn=${encodeURIComponent(trimmedNisn)}&name=${encodeURIComponent(trimmedName)}`,
          { credentials: 'include' }
        );
        const pData = await parseResponseJsonSafe(pRes);
        const serverMatched = pData?.participant;
        if ((pData?.found || pRes.ok) && serverMatched) {
          if (serverMatched.status === 'Nonaktif') {
            setErrorMsg(
              `Akun peserta "${serverMatched.name}" (${trimmedNisn}) sedang dinonaktifkan oleh pengawas.`
            );
            return;
          }
          if (serverMatched.kelas && serverMatched.kelas !== '-' && !resolvedKelas) {
            resolvedKelas = serverMatched.kelas;
            setStudentKelas(resolvedKelas);
          }
        }
      } catch {
        // Ignore transient lookup error
      }

      try {
        const res = await fetch(`/api/rooms/${encodeURIComponent(normalizedToken)}`, {
          credentials: 'include',
        });
        const ct = res.headers.get('content-type') || '';
        const data = await parseResponseJsonSafe(res);

        if (res.status === 403) {
          setErrorMsg(
            data?.message ||
              `Token "${normalizedToken}" sedang dijeda atau telah kedaluwarsa.`
          );
          return;
        }

        const matchedLocal = availableTokens.find(
          (t) => String(t?.token || '').toUpperCase() === normalizedToken
        );
        const validFallback = Boolean(
          activeExamToken &&
            activeExamToken.trim() &&
            normalizedToken === activeExamToken.trim().toUpperCase()
        );

        if (!res.ok || !ct.includes('application/json')) {
          if (matchedLocal) {
            if (matchedLocal.isActive === false) {
              setErrorMsg(`Token "${normalizedToken}" sedang dijeda sementara oleh pengawas.`);
              return;
            }
            const expTs = matchedLocal.expiryDateTime
              ? new Date(matchedLocal.expiryDateTime).getTime()
              : NaN;
            if (Number.isFinite(expTs) && expTs > 0 && Date.now() > expTs) {
              setErrorMsg(`Masa berlaku token "${normalizedToken}" telah berakhir.`);
              return;
            }
          } else if (!validFallback) {
            setErrorMsg(
              `Kode token "${normalizedToken}" tidak ditemukan. Periksa kembali token dari pengawas/guru.`
            );
            return;
          }
        }
      } catch {
        // Allow offline/local fallback if server check fails transiently
      }

      // Record student login & issue HttpOnly + token student session for Evaluasi & Analisis monitoring
      try {
        const meta = getDeviceSystemMeta();
        const resolvedDeviceId = deviceId || meta.deviceId || getSyncDeviceId() || 'browser-device';
        const loginRes = await fetch('/api/student-login', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: trimmedName,
            nisn: trimmedNisn,
            kelas: resolvedKelas,
            token: normalizedToken,
            deviceId: resolvedDeviceId,
            deviceType: meta.deviceType,
            osName: meta.osName,
            browserName: meta.browserName,
            screenResolution: meta.screenResolution,
          }),
        });
        const loginData = await parseResponseJsonSafe(loginRes);
        if (loginRes.status === 403 || loginRes.status === 401) {
          setErrorMsg(
            loginData?.message ||
              'Akses masuk peserta ditolak. Periksa status keaktifan peserta atau token ujian.'
          );
          return;
        }
        if (loginData?.studentSessionToken) {
          setStudentExamSessionToken(loginData.studentSessionToken);
        }
      } catch {
        // Do not block student login if audit logging fails transiently
      }

      onLoginSuccess({
        role: 'student',
        name: trimmedName,
        nisn: trimmedNisn,
        kelas: resolvedKelas,
        token: normalizedToken,
        loggedInAt: Date.now(),
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleFillStudentDemo = () => {
    setErrorMsg(null);
    setStudentToken((activeTokenOptions[0]?.token || activeExamToken || '').toUpperCase());
    const firstActive = mergedParticipants.find((p) => p.status !== 'Nonaktif');
    if (firstActive) {
      setStudentName(firstActive.name);
      setStudentNisn(firstActive.nisn !== '-' ? firstActive.nisn : '');
      const k = firstActive.kelas && firstActive.kelas !== '-' ? firstActive.kelas : 'VII-A';
      setStudentKelas(k);
      setManualKelasMode(false);
      setAutoMatchedInfo(`Diambil dari Peserta Ujian (${k})`);
    } else {
      setStudentName('Ahmad Raihan Pratama');
      setStudentNisn('0089283741');
      setStudentKelas('VII-A');
    }
  };

  return (
    <div className="min-h-screen bg-[#020617] text-slate-100 flex flex-col justify-center items-center p-4 sm:p-6">
      <div className="w-full max-w-md space-y-6">
        {/* Brand Header */}
        <div className="text-center space-y-2">
          <div className="inline-flex items-center gap-2.5 px-3.5 py-1.5 rounded-2xl bg-[#0b1324] border border-slate-800 shadow-sm">
            <span className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-black text-base shadow-xs">
              S
            </span>
            <div className="text-left">
              <div className="text-sm font-extrabold tracking-tight text-white flex items-center gap-1.5">
                <span>Soalpintar.ai</span>
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-sm bg-emerald-950/80 text-emerald-400 border border-emerald-800">
                  v2.0
                </span>
              </div>
              <div className="text-[10px] text-slate-400">
                Platform AI Asesmen &amp; CBT Google Forms
              </div>
            </div>
          </div>

          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white pt-1">
            Masuk ke Portal Ujian
          </h1>
          <p className="text-xs text-slate-400">
            Pilih peran Anda: <strong>Guru Mapel</strong>, <strong>Pengawas</strong>, <strong>Admin</strong>, atau <strong>Peserta</strong>
          </p>
        </div>

        {/* Main Login Card */}
        <div className="bg-[#0b1324] border border-slate-800/90 rounded-2xl p-6 shadow-2xl space-y-5">
          {/* Role Switcher Tabs: Guru Mapel | Pengawas | Admin | Peserta */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 p-1 bg-[#0e172a] border border-slate-800 rounded-xl">
            <button
              type="button"
              onClick={() => {
                setRoleTab('guru');
                setTeacherMode('login');
                setRegRole('Guru Mapel');
                setManualTeacherEmailMode(false);
                setTeacherEmail(registeredGuruList[0]?.email || '');
                setTeacherPassword('');
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
              className={`py-2 px-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                roleTab === 'guru'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <GraduationCap className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Guru Mapel</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setRoleTab('pengawas');
                setTeacherMode('login');
                setRegRole('Pengawas');
                setManualTeacherEmailMode(false);
                setTeacherEmail(registeredPengawasList[0]?.email || '');
                setTeacherPassword('');
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
              className={`py-2 px-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                roleTab === 'pengawas'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Eye className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Pengawas</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setRoleTab('admin');
                setTeacherMode('login');
                setRegRole('Admin Sekolah');
                setTeacherEmail((prev) =>
                  mergedTeachers.some(
                    (p) =>
                      (p.role === 'Guru Mapel' || p.role === 'Pengawas') &&
                      p.email.toLowerCase() === prev.toLowerCase()
                  )
                    ? ''
                    : prev
                );
                setTeacherPassword('');
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
              className={`py-2 px-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                roleTab === 'admin'
                  ? 'bg-amber-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Admin</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setRoleTab('student');
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
              className={`py-2 px-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                roleTab === 'student'
                  ? 'bg-sky-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Users className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Peserta</span>
            </button>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-950/70 border border-rose-800/80 text-rose-300 text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3 rounded-xl bg-emerald-950/70 border border-emerald-800/80 text-emerald-300 text-xs flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {roleTab === 'guru' || roleTab === 'pengawas' || roleTab === 'admin' ? (
            <div className="space-y-4">
              {/* Sub-mode switcher: Login vs Daftar */}
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <button
                  type="button"
                  onClick={() => {
                    setTeacherMode('login');
                    setErrorMsg(null);
                    setSuccessMsg(null);
                  }}
                  className={`text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                    teacherMode === 'login'
                      ? roleTab === 'admin'
                        ? 'border-amber-500 text-amber-400'
                        : roleTab === 'pengawas'
                        ? 'border-indigo-500 text-indigo-400'
                        : 'border-emerald-500 text-emerald-400'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>
                    {roleTab === 'admin'
                      ? 'Masuk Admin Sekolah'
                      : roleTab === 'pengawas'
                      ? 'Masuk Pengawas Ujian'
                      : 'Masuk Guru Mapel'}
                  </span>
                </button>

                {roleTab !== 'admin' && (
                  <button
                    type="button"
                    onClick={() => {
                      setTeacherMode('register');
                      setRegRole(roleTab === 'pengawas' ? 'Pengawas' : 'Guru Mapel');
                      setErrorMsg(null);
                      setSuccessMsg(null);
                    }}
                    className={`text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                      teacherMode === 'register'
                        ? roleTab === 'pengawas'
                          ? 'border-indigo-500 text-indigo-400'
                          : 'border-emerald-500 text-emerald-400'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>{roleTab === 'pengawas' ? 'Daftar Pengawas' : 'Daftar Guru Mapel'}</span>
                  </button>
                )}
              </div>

              {teacherMode === 'login' ? (
                <form onSubmit={handleTeacherLogin} className="space-y-4">
                  {(roleTab === 'guru' || roleTab === 'pengawas') &&
                  activeTeacherListForTab.length > 0 &&
                  !manualTeacherEmailMode ? (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="block text-xs font-medium text-slate-300">
                          {roleTab === 'pengawas'
                            ? 'Nama Pengawas Ujian Terdaftar'
                            : 'Nama Guru Mapel Terdaftar'}
                        </label>
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border ${
                            roleTab === 'pengawas'
                              ? 'bg-indigo-950/70 text-indigo-400 border-indigo-800/70'
                              : 'bg-emerald-950/70 text-emerald-400 border-emerald-800/70'
                          }`}
                        >
                          {activeTeacherListForTab.length}{' '}
                          {roleTab === 'pengawas' ? 'Pengawas Terdaftar' : 'Guru Mapel Terdaftar'}
                        </span>
                      </div>

                      <div className="relative">
                        <User
                          className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none ${
                            roleTab === 'pengawas' ? 'text-indigo-400' : 'text-emerald-400'
                          }`}
                        />
                        <select
                          aria-label={
                            roleTab === 'pengawas'
                              ? 'Pilih Nama Pengawas Terdaftar'
                              : 'Pilih Nama Guru Mapel Terdaftar'
                          }
                          value={selectedTeacherAccount ? selectedTeacherAccount.email : ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setErrorMsg(null);
                            if (val === '__manual__') {
                              setManualTeacherEmailMode(true);
                              setTeacherEmail('');
                            } else {
                              setTeacherEmail(val);
                            }
                          }}
                          required
                          className={`w-full text-xs pl-10 pr-3.5 py-2.5 bg-[#0e172a] border rounded-xl text-white focus:outline-hidden focus:ring-2 cursor-pointer ${
                            roleTab === 'pengawas'
                              ? 'border-indigo-500/40 focus:ring-indigo-500'
                              : 'border-emerald-500/40 focus:ring-emerald-500'
                          }`}
                        >
                          <option value="">
                            {roleTab === 'pengawas'
                              ? '-- Pilih Nama Pengawas Ujian --'
                              : '-- Pilih Nama Guru Mapel --'}
                          </option>
                          {activeTeacherListForTab.map((t) => (
                            <option key={t.id || t.email} value={t.email}>
                              {t.name}
                              {t.subject ? ` · ${t.subject}` : ''}
                            </option>
                          ))}
                          <option value="__manual__">+ Ketik Email Manual...</option>
                        </select>
                      </div>

                      {selectedTeacherAccount && (
                        <div
                          className={`p-3 rounded-xl bg-[#0e172a] border flex items-center gap-3 ${
                            roleTab === 'pengawas'
                              ? 'border-indigo-800/60'
                              : 'border-emerald-800/60'
                          }`}
                        >
                          <div
                            className={`w-9 h-9 rounded-lg border flex items-center justify-center font-bold text-xs shrink-0 ${
                              roleTab === 'pengawas'
                                ? 'bg-indigo-600/20 border-indigo-500/40 text-indigo-300'
                                : 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                            }`}
                          >
                            {selectedTeacherAccount.name
                              .split(' ')
                              .filter(Boolean)
                              .slice(0, 2)
                              .map((part) => part[0]?.toUpperCase() || '')
                              .join('')}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold text-white truncate">
                              {selectedTeacherAccount.name}
                            </div>
                            <div
                              className={`text-[11px] truncate ${
                                roleTab === 'pengawas' ? 'text-indigo-400' : 'text-emerald-400'
                              }`}
                            >
                              {selectedTeacherAccount.role}
                              {selectedTeacherAccount.subject
                                ? ` · ${selectedTeacherAccount.subject}`
                                : ''}
                            </div>
                            <div className="text-[10px] text-slate-400 truncate font-mono">
                              {selectedTeacherAccount.school
                                ? `${selectedTeacherAccount.school} · `
                                : ''}
                              {selectedTeacherAccount.email}
                            </div>
                          </div>
                        </div>
                      )}

                      {selectedTeacherAccount?.hasPassword === false && (
                        <div className="p-3 rounded-xl bg-amber-950/40 border border-amber-700/50 text-amber-200 text-[11px] leading-relaxed">
                          Akun ini terdaftar lewat Google/Daftar Izin dan belum memiliki kata sandi lokal. Gunakan tombol <span className="font-semibold text-white">Masuk dengan Google (Firebase)</span> di bawah, atau klik <span className="font-semibold text-amber-300">Atur ulang via Google</span> untuk membuat kata sandi.
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="block text-xs font-medium text-slate-300">
                          {roleTab === 'admin'
                            ? 'Email Admin Sekolah'
                            : roleTab === 'pengawas'
                            ? 'Email Pengawas Ujian (Belajar.id / Gmail)'
                            : 'Email Guru Mapel (Belajar.id / Gmail)'}
                        </label>
                        {(roleTab === 'guru' || roleTab === 'pengawas') &&
                          activeTeacherListForTab.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setManualTeacherEmailMode(false);
                                setTeacherEmail(activeTeacherListForTab[0].email);
                                setErrorMsg(null);
                              }}
                              className={`text-[11px] font-medium cursor-pointer ${
                                roleTab === 'pengawas'
                                  ? 'text-indigo-400 hover:text-indigo-300'
                                  : 'text-emerald-400 hover:text-emerald-300'
                              }`}
                            >
                              Pilih dari Daftar Nama
                            </button>
                          )}
                      </div>
                      <div className="relative">
                        <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="email"
                          value={teacherEmail}
                          onChange={(e) => setTeacherEmail(e.target.value)}
                          placeholder={
                            roleTab === 'admin'
                              ? 'admin@sekolah.sch.id'
                              : roleTab === 'pengawas'
                              ? 'pengawas@sekolah.sch.id'
                              : 'guru@sekolah.sch.id'
                          }
                          required
                          className="w-full text-xs pl-10 pr-3.5 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                        />
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-medium text-slate-300">
                        Kata Sandi
                      </label>
                    </div>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={teacherPassword}
                        onChange={(e) => setTeacherPassword(e.target.value)}
                        placeholder="Masukkan kata sandi..."
                        required
                        className="w-full text-xs pl-10 pr-10 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                        title={showPassword ? 'Sembunyikan sandi' : 'Lihat sandi'}
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isLoading || isFirebaseSigningIn}
                    className={`w-full py-3 px-4 disabled:opacity-60 text-white font-semibold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-lg ${
                      roleTab === 'admin'
                        ? 'bg-amber-600 hover:bg-amber-700 active:bg-amber-800'
                        : roleTab === 'pengawas'
                        ? 'bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800'
                        : 'bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800'
                    }`}
                  >
                    <LogIn className="w-4 h-4" />
                    <span>
                      {isLoading
                        ? 'Memverifikasi Akun...'
                        : roleTab === 'admin'
                        ? 'Masuk ke Dashboard Admin Sekolah'
                        : roleTab === 'pengawas'
                        ? 'Masuk ke Ruang Pengawas Ujian'
                        : 'Masuk ke Dashboard Guru Mapel'}
                    </span>
                  </button>

                  <div className="relative flex items-center py-0.5">
                    <div className="flex-grow border-t border-slate-800" />
                    <span className="shrink mx-3 text-[10px] uppercase tracking-wider text-slate-500">
                      atau
                    </span>
                    <div className="flex-grow border-t border-slate-800" />
                  </div>

                  <button
                    type="button"
                    disabled={isLoading || isFirebaseSigningIn || isResettingViaGoogle}
                    onClick={handleGoogleTeacherLogin}
                    className="w-full py-2.5 px-4 bg-[#0e172a] hover:bg-slate-800 disabled:opacity-60 border border-slate-700 text-slate-100 font-semibold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                    <span>
                      {isFirebaseSigningIn
                        ? 'Memverifikasi Google Firebase...'
                        : 'Masuk dengan Google (Firebase)'}
                    </span>
                  </button>

                  <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                    <button
                      type="button"
                      onClick={() => {
                        setShowGoogleResetPanel((prev) => !prev);
                        setErrorMsg(null);
                      }}
                      className="text-[11px] text-amber-400 hover:text-amber-300 font-medium transition-colors cursor-pointer"
                    >
                      {showGoogleResetPanel
                        ? 'Tutup Atur Ulang Sandi'
                        : 'Lupa kata sandi? Atur ulang via Google'}
                    </button>

                    {roleTab !== 'admin' && (
                      <button
                        type="button"
                        onClick={() => {
                          setTeacherMode('register');
                          setRegRole(roleTab === 'pengawas' ? 'Pengawas' : 'Guru Mapel');
                          setErrorMsg(null);
                        }}
                        className="text-[11px] text-slate-400 hover:text-emerald-400 transition-colors cursor-pointer"
                      >
                        {roleTab === 'pengawas' ? (
                          <>
                            Belum terdaftar sebagai pengawas?{' '}
                            <span className="font-semibold underline">Daftar Pengawas Baru</span>
                          </>
                        ) : (
                          <>
                            Belum terdaftar sebagai guru mapel?{' '}
                            <span className="font-semibold underline">Daftar Guru Mapel Baru</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  {showGoogleResetPanel && (
                    <div className="p-3.5 rounded-xl bg-[#0e172a] border border-amber-800/60 space-y-2.5">
                      <div className="text-[11px] font-semibold text-amber-300">
                        Atur Ulang Kata Sandi via Akun Google Terdaftar
                      </div>
                      <p className="text-[11px] text-slate-400 leading-relaxed">
                        Masukkan kata sandi baru (minimal 8 karakter), lalu verifikasi kepemilikan email menggunakan akun Google Anda.
                      </p>
                      <input
                        type="password"
                        value={resetNewPassword}
                        onChange={(e) => setResetNewPassword(e.target.value)}
                        placeholder="Kata sandi baru (min. 8 karakter)"
                        className="w-full text-xs px-3 py-2 bg-[#080f1e] border border-slate-700 rounded-lg text-white placeholder-slate-500 focus:outline-hidden focus:ring-1 focus:ring-amber-500"
                      />
                      <input
                        type="password"
                        value={resetConfirmPassword}
                        onChange={(e) => setResetConfirmPassword(e.target.value)}
                        placeholder="Ulangi kata sandi baru"
                        className="w-full text-xs px-3 py-2 bg-[#080f1e] border border-slate-700 rounded-lg text-white placeholder-slate-500 focus:outline-hidden focus:ring-1 focus:ring-amber-500"
                      />
                      <button
                        type="button"
                        disabled={isResettingViaGoogle || isFirebaseSigningIn}
                        onClick={handleResetPasswordViaGoogle}
                        className="w-full py-2 px-3 bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                      >
                        {isResettingViaGoogle
                          ? 'Memverifikasi Google & Menyimpan...'
                          : 'Verifikasi Google & Simpan Sandi Baru'}
                      </button>
                    </div>
                  )}
                </form>
              ) : (
                <form onSubmit={handleTeacherRegister} className="space-y-3.5">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-slate-300">
                      Nama Lengkap &amp; Gelar
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={regName}
                        onChange={(e) => setRegName(e.target.value)}
                        placeholder="Contoh: Siti Rahayu, S.Pd."
                        required
                        className="w-full text-xs pl-10 pr-3.5 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-slate-300">
                      Email (Belajar.id / Gmail)
                    </label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="email"
                        value={regEmail}
                        onChange={(e) => setRegEmail(e.target.value)}
                        placeholder="nama@guru.smp.belajar.id"
                        required
                        className="w-full text-xs pl-10 pr-3.5 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>
                  </div>

                  {(roleTab === 'guru' || roleTab === 'pengawas') && (
                    <div className="px-3 py-2 rounded-xl bg-[#0e172a] border border-slate-800 text-[11px] flex items-center justify-between">
                      <span className="text-slate-400">Peran Akun Terdaftar:</span>
                      <span
                        className={`font-semibold ${
                          roleTab === 'pengawas' ? 'text-indigo-400' : 'text-emerald-400'
                        }`}
                      >
                        {roleTab === 'pengawas' ? 'Pengawas Ujian' : 'Guru Mata Pelajaran'}
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        {roleTab === 'pengawas' ? 'Tugas / Ruang' : 'Mata Pelajaran'}
                      </label>
                      <div className="relative">
                        <BookOpen className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={regSubject}
                          onChange={(e) => setRegSubject(e.target.value)}
                          placeholder={
                            roleTab === 'pengawas' ? 'Ruang 01 / Sesi 1' : 'Matematika / IPA'
                          }
                          className="w-full text-xs pl-8 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        Asal Sekolah
                      </label>
                      <div className="relative">
                        <Building2 className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={regSchool}
                          onChange={(e) => setRegSchool(e.target.value)}
                          placeholder="SMPN 1..."
                          className="w-full text-xs pl-8 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        Kata Sandi
                      </label>
                      <div className="relative">
                        <Lock className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type={showRegPassword ? 'text' : 'password'}
                          value={regPassword}
                          onChange={(e) => setRegPassword(e.target.value)}
                          placeholder="Min. 8 karakter"
                          required
                          className="w-full text-xs pl-8 pr-8 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                        />
                        <button
                          type="button"
                          onClick={() => setShowRegPassword((prev) => !prev)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                        >
                          {showRegPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        Ulangi Sandi
                      </label>
                      <div className="relative">
                        <Lock className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type={showRegPassword ? 'text' : 'password'}
                          value={regConfirmPassword}
                          onChange={(e) => setRegConfirmPassword(e.target.value)}
                          placeholder="Ulangi sandi"
                          required
                          className="w-full text-xs pl-8 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                        />
                      </div>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isLoading}
                    className={`w-full py-3 px-4 disabled:opacity-60 text-white font-semibold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-lg ${
                      roleTab === 'admin'
                        ? 'bg-amber-600 hover:bg-amber-700 active:bg-amber-800'
                        : roleTab === 'pengawas'
                        ? 'bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800'
                        : 'bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800'
                    }`}
                  >
                    <UserPlus className="w-4 h-4" />
                    <span>
                      {isLoading
                        ? 'Menyimpan Akun...'
                        : roleTab === 'admin'
                        ? 'Daftar Admin Sekolah & Masuk'
                        : roleTab === 'pengawas'
                        ? 'Daftar Pengawas Ujian & Masuk'
                        : 'Daftar Guru Mapel & Masuk'}
                    </span>
                  </button>

                  <div className="text-center pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setTeacherMode('login');
                        setErrorMsg(null);
                      }}
                      className="text-[11px] text-slate-400 hover:text-emerald-400 transition-colors cursor-pointer"
                    >
                      Sudah punya akun? <span className="font-semibold underline">Masuk di sini</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : (
            <form onSubmit={handleStudentLogin} className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-medium text-slate-300">
                    Kode Token Ujian
                  </label>
                  <button
                    type="button"
                    onClick={handleFillStudentDemo}
                    className="text-[11px] text-indigo-400 hover:text-indigo-300 font-medium flex items-center gap-1 cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>Isi Data Demo Peserta</span>
                  </button>
                </div>

                {activeTokenOptions.length > 0 && (
                  <select
                    aria-label="Pilih Token yang Aktif"
                    value={
                      activeTokenOptions.some((o) => o.token === studentToken.trim().toUpperCase())
                        ? studentToken.trim().toUpperCase()
                        : ''
                    }
                    onChange={(e) => {
                      const val = e.target.value.toUpperCase();
                      if (val) {
                        setStudentToken(val);
                        setErrorMsg(null);
                      }
                    }}
                    className="w-full text-xs bg-[#0e172a] border border-emerald-500/40 rounded-xl px-3 py-2 text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-emerald-500 cursor-pointer"
                  >
                    <option value="">
                      -- Pilih Token yang Aktif ({activeTokenOptions.length} tersedia) --
                    </option>
                    {activeTokenOptions.map((opt) => (
                      <option key={opt.token} value={opt.token}>
                        {opt.token} — {opt.quizTitle}
                        {opt.label ? ` (${opt.label})` : ''}
                      </option>
                    ))}
                  </select>
                )}

                <div className="relative">
                  <KeyRound className="w-4 h-4 text-emerald-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={studentToken}
                    onChange={(e) => setStudentToken(e.target.value.toUpperCase())}
                    placeholder="Masukkan atau pilih kode token"
                    required
                    className="w-full font-mono text-sm font-bold tracking-widest pl-10 pr-3.5 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-emerald-400 placeholder-slate-500 uppercase focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <label className="block text-xs font-medium text-slate-300">
                      Kelas / Rombel
                    </label>
                    {participantClassOptions.length > 0 && manualKelasMode && (
                      <button
                        type="button"
                        onClick={() => setManualKelasMode(false)}
                        className="text-[10px] text-indigo-400 hover:text-indigo-300 cursor-pointer"
                      >
                        Pilih Otomatis
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <BookOpen className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    {participantClassOptions.length > 0 && !manualKelasMode ? (
                      <select
                        aria-label="Pilih Kelas / Rombel dari Peserta Ujian"
                        value={
                          participantClassOptions.includes(studentKelas)
                            ? studentKelas
                            : ''
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '__manual__') {
                            setManualKelasMode(true);
                            setAutoMatchedInfo(null);
                          } else {
                            setStudentKelas(val);
                            setErrorMsg(null);
                            if (
                              val &&
                              studentName &&
                              !activeParticipantsList.some(
                                (p) => p.kelas === val && p.name === studentName
                              )
                            ) {
                              setStudentName('');
                              setStudentNisn('');
                            }
                            setAutoMatchedInfo(
                              val ? `Diambil dari Peserta Ujian (${val})` : null
                            );
                          }
                        }}
                        required
                        className="w-full text-xs pl-9 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white focus:outline-hidden focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                      >
                        <option value="">-- Pilih Kelas --</option>
                        {participantClassOptions.map((cls) => (
                          <option key={cls} value={cls}>
                            {cls}
                          </option>
                        ))}
                        <option value="__manual__">+ Ketik kelas manual...</option>
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={studentKelas}
                        onChange={(e) => {
                          setStudentKelas(e.target.value);
                          setAutoMatchedInfo(null);
                        }}
                        placeholder="Contoh: VII-A"
                        required
                        className="w-full text-xs pl-9 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                      />
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-300">
                    NISN
                  </label>
                  <div className="relative">
                    <Hash className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete="off"
                      value={studentNisn}
                      onChange={(e) => {
                        const numericVal = e.target.value.replace(/\D/g, '');
                        setStudentNisn(numericVal);
                        setErrorMsg(null);
                        const matched = numericVal
                          ? findLocalParticipant({ nisn: numericVal })
                          : undefined;
                        if (matched) {
                          if (matched.status === 'Nonaktif') {
                            setErrorMsg(
                              `Akun peserta "${matched.name}" (${matched.nisn}) sedang dinonaktifkan oleh pengawas.`
                            );
                            if (autoFilledByNisnRef.current) {
                              setStudentName('');
                              setAutoMatchedInfo(null);
                              autoFilledByNisnRef.current = false;
                            }
                          } else {
                            applyParticipantAutoFill(matched, 'nisn');
                            setManualNameMode(false);
                            autoFilledByNisnRef.current = true;
                          }
                        } else if (autoFilledByNisnRef.current) {
                          setStudentName('');
                          setAutoMatchedInfo(null);
                          autoFilledByNisnRef.current = false;
                        }
                      }}
                      onBlur={async (e) => {
                        const val = e.target.value.replace(/\D/g, '').trim();
                        if (!val || val.length < 3) return;
                        const localMatched = findLocalParticipant({ nisn: val });
                        if (localMatched) {
                          if (localMatched.status !== 'Nonaktif') {
                            applyParticipantAutoFill(localMatched, 'nisn');
                            setManualNameMode(false);
                            autoFilledByNisnRef.current = true;
                          }
                          return;
                        }
                        try {
                          const pRes = await fetch(
                            `/api/portal/participants/lookup?nisn=${encodeURIComponent(val)}`,
                            { credentials: 'include' }
                          );
                          const pData = await parseResponseJsonSafe(pRes);
                          if ((pData?.found || pRes.ok) && pData?.participant) {
                            if (pData.participant.status === 'Nonaktif') {
                              setErrorMsg(
                                `Akun peserta "${pData.participant.name}" (${val}) sedang dinonaktifkan oleh pengawas.`
                              );
                            } else {
                              applyParticipantAutoFill(pData.participant, 'nisn');
                              setManualNameMode(false);
                              autoFilledByNisnRef.current = true;
                            }
                          }
                        } catch {
                          // Ignore lookup failure
                        }
                      }}
                      placeholder="Masukkan angka NISN..."
                      required
                      className="w-full text-xs font-mono pl-9 pr-3 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-slate-300">
                    Nama Lengkap Peserta
                  </label>
                  {activeParticipantsList.length > 0 && manualNameMode && (
                    <button
                      type="button"
                      onClick={() => {
                        setManualNameMode(false);
                        setErrorMsg(null);
                      }}
                      className="text-[10px] text-indigo-400 hover:text-indigo-300 cursor-pointer"
                    >
                      Pilih dari Peserta Ujian
                    </button>
                  )}
                </div>

                {activeParticipantsList.length > 0 && !manualNameMode ? (
                  <div className="relative">
                    <User className="w-4 h-4 text-emerald-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      aria-label="Pilih Nama Lengkap Peserta dari Peserta Ujian"
                      value={
                        filteredParticipantOptions.find((p) => p.name === studentName)?.id || ''
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        autoFilledByNisnRef.current = false;
                        if (val === '__manual__') {
                          setManualNameMode(true);
                          setAutoMatchedInfo(null);
                          return;
                        }
                        const matched = findLocalParticipant({ id: val });
                        if (matched) {
                          applyParticipantAutoFill(matched, 'select');
                          setErrorMsg(null);
                        } else {
                          setStudentName('');
                        }
                      }}
                      required
                      className="w-full text-xs pl-10 pr-3.5 py-2.5 bg-[#0e172a] border border-emerald-500/40 rounded-xl text-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500 cursor-pointer"
                    >
                      <option value="">
                        -- Pilih Nama Peserta --
                      </option>
                      {filteredParticipantOptions.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                      <option value="__manual__">+ Ketik nama manual...</option>
                    </select>
                  </div>
                ) : (
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      list="peserta-nama-datalist"
                      value={studentName}
                      onChange={(e) => {
                        const val = e.target.value;
                        autoFilledByNisnRef.current = false;
                        setStudentName(val);
                        const matched = findLocalParticipant({ name: val });
                        if (matched) {
                          applyParticipantAutoFill(matched, 'name');
                        }
                      }}
                      placeholder="Nama sesuai daftar peserta ujian"
                      required
                      className="w-full text-xs pl-10 pr-3.5 py-2.5 bg-[#0e172a] border border-slate-800 rounded-xl text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                    />
                    {activeParticipantsList.length > 0 && (
                      <datalist id="peserta-nama-datalist">
                        {filteredParticipantOptions.slice(0, 100).map((p) => (
                          <option key={p.id} value={p.name} />
                        ))}
                      </datalist>
                    )}
                  </div>
                )}
              </div>

              {autoMatchedInfo && (
                <div className="text-[11px] text-emerald-400 flex items-center gap-1.5 -mt-1">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{autoMatchedInfo}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-3 px-4 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 disabled:opacity-60 text-white font-semibold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-lg"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>{isLoading ? 'Memverifikasi Token...' : 'Masuk ke Portal Peserta'}</span>
              </button>

              <div className="pt-2 border-t border-slate-800/70 flex items-center justify-center gap-1.5 text-[11px] font-mono text-slate-400">
                {deviceType === 'HP / Tablet' ? (
                  <Smartphone className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                ) : (
                  <Monitor className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                )}
                <span className="truncate">{deviceType} · Device ID: {deviceId}</span>
              </div>
            </form>
          )}
        </div>

        {/* Footer */}
        <p className="text-center text-[11px] text-slate-500">
          Soalpintar.ai · Sistem Asesmen Kurikulum Merdeka &amp; Google Forms Anti-Curang
        </p>
      </div>
    </div>
  );
};
