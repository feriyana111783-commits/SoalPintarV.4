import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, collection, getDocs, serverTimestamp, Timestamp } from 'firebase/firestore';

let testEnv: RulesTestEnvironment;

async function setup() {
  testEnv = await initializeTestEnvironment({
    projectId: 'gen-lang-client-0679528801',
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
    },
  });
}

async function runDirtyDozenTests() {
  await setup();

  try {
    const outsiderDb = testEnv
      .authenticatedContext('outsider', { email: 'stranger@gmail.com', email_verified: true })
      .firestore();
    const allowlistedDb = testEnv
      .authenticatedContext('userA', { email: 'guru.a@sekolah.sch.id', email_verified: true })
      .firestore();
    const unverifiedAdminDb = testEnv
      .authenticatedContext('attacker', { email: 'feri.yana111783@gmail.com', email_verified: false })
      .firestore();

    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'allowedAccounts', 'guru_a_sekolah_sch_id'), {
        id: 'guru_a_sekolah_sch_id',
        email: 'guru.a@sekolah.sch.id',
        displayName: 'Guru A',
        role: 'Guru Mapel',
        isActive: true,
        addedByUid: 'adminUid',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'exams', 'EXAM1'), {
        token: 'EXAM1',
        ownerId: 'userA',
        quizTitle: 'Ujian Matematika',
        subject: 'Matematika',
        grade: 'VIII',
        totalQuestions: 20,
        durationMinutes: 60,
        maxViolations: 3,
        waitingRoomEnabled: false,
        isExamStarted: true,
        isActive: true,
        status: 'active',
        expiryDateTime: '',
        googleFormUrl: '',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'exams', 'EX_DONE'), {
        token: 'EX_DONE',
        ownerId: 'userA',
        quizTitle: 'Ujian Selesai',
        subject: 'IPA',
        grade: 'IX',
        totalQuestions: 10,
        durationMinutes: 45,
        maxViolations: 3,
        waitingRoomEnabled: false,
        isExamStarted: false,
        isActive: false,
        status: 'finished',
        expiryDateTime: '',
        googleFormUrl: '',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'users', 'userB', 'private', 'info'), {
        uid: 'userB',
        email: 'user.b@sekolah.sch.id',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'activityLogs', 'log_1'), {
        id: 'log_1',
        actorUid: 'userA',
        ownerId: 'userA',
        action: 'LOGIN',
        targetCollection: 'users',
        targetId: 'userA',
        details: 'Login test',
        createdAt: Timestamp.now(),
      });
    });

    // 1. Non-allowlisted user profile creation
    await assertFails(
      setDoc(doc(outsiderDb, 'users', 'outsider'), {
        uid: 'outsider',
        displayName: 'Stranger',
        photoURL: '',
        role: 'Guru Mapel',
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // 2. Shadow / Ghost Field Injection on QuestionBank
    await assertFails(
      setDoc(doc(allowlistedDb, 'questionBanks', 'qb_ghost'), {
        id: 'qb_ghost',
        ownerId: 'userA',
        title: 'Paket Uji',
        subject: 'Matematika',
        grade: 'VII',
        topic: 'Aljabar',
        questionCount: 0,
        questions: [],
        googleFormUrl: '',
        status: 'draft',
        isApproved: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // 3. Identity Spoofing on Exam Create
    await assertFails(
      setDoc(doc(allowlistedDb, 'exams', 'SPOOFED'), {
        token: 'SPOOFED',
        ownerId: 'userB',
        quizTitle: 'Spoofed',
        subject: 'IPS',
        grade: 'VII',
        totalQuestions: 5,
        durationMinutes: 30,
        maxViolations: 3,
        waitingRoomEnabled: false,
        isExamStarted: true,
        isActive: true,
        status: 'active',
        expiryDateTime: '',
        googleFormUrl: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // 4. Unverified Email Admin Spoof
    await assertFails(
      setDoc(doc(unverifiedAdminDb, 'systemSettings', 'primary'), {
        id: 'primary',
        primaryAdminEmail: 'attacker@gmail.com',
        allowlistEnabled: true,
        migrationApproved: false,
        schoolName: 'SMP Test',
        updatedByUid: 'attacker',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // 5. Self-Assigned Admin Role Escalation
    await assertFails(
      setDoc(doc(allowlistedDb, 'users', 'userA'), {
        uid: 'userA',
        displayName: 'Guru A',
        photoURL: '',
        role: 'Admin Utama',
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // 6. Orphaned ExamResult Write
    await assertFails(
      setDoc(doc(allowlistedDb, 'examResults', 'res_orphan'), {
        id: 'res_orphan',
        examId: 'NOPE',
        ownerId: 'userA',
        studentName: 'Budi',
        nisn: '12345',
        kelas: 'VII-A',
        token: 'NOPE',
        score: 80,
        maxScore: 100,
        percentage: 80,
        statusKetuntasan: 'Tuntas',
        violations: 0,
        submittedAt: '2026-01-01',
        createdAt: serverTimestamp(),
      })
    );

    // 7. Cross-Owner Private PII Read
    await assertFails(getDoc(doc(allowlistedDb, 'users', 'userB', 'private', 'info')));

    // 8. Client-Forged Timestamp Manipulation
    await assertFails(
      setDoc(doc(allowlistedDb, 'students', 'std_ts'), {
        id: 'std_ts',
        ownerId: 'userA',
        name: 'Siti',
        nisn: '9988',
        kelas: 'VIII-A',
        ruang: '01',
        sesi: '1',
        status: 'Aktif',
        createdAt: Timestamp.fromMillis(1000),
        updatedAt: serverTimestamp(),
      })
    );

    // 9. Immutable ActivityLog Tampering
    await assertFails(updateDoc(doc(allowlistedDb, 'activityLogs', 'log_1'), { details: 'Edited' }));

    // 10. Terminal State Mutation Bypass
    await assertFails(
      updateDoc(doc(allowlistedDb, 'exams', 'EX_DONE'), {
        status: 'active',
        updatedAt: serverTimestamp(),
      })
    );

    // 11. Path Variable ID Poisoning
    await assertFails(
      setDoc(doc(allowlistedDb, 'students', 'bad$id!!'), {
        id: 'bad$id!!',
        ownerId: 'userA',
        name: 'Siti',
        nisn: '9988',
        kelas: 'VIII-A',
        ruang: '',
        sesi: '',
        status: 'Aktif',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // 12. Unscoped List Query Scraping Attempt
    await assertFails(getDocs(collection(allowlistedDb, 'questionBanks')));

    // Valid allowlisted profile creation succeeds (must include email)
    await assertSucceeds(
      setDoc(doc(allowlistedDb, 'users', 'userA'), {
        uid: 'userA',
        email: 'guru.a@sekolah.sch.id',
        displayName: 'Guru A',
        photoURL: '',
        role: 'Guru Mapel',
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // 13. Primary Admin single-UID verification & multi-device sync consistency
    const adminDevice1 = testEnv
      .authenticatedContext('primaryAdminUid', {
        email: 'feri.yana111783@gmail.com',
        email_verified: true,
      })
      .firestore();
    const adminDevice2SameUid = testEnv
      .authenticatedContext('primaryAdminUid', {
        email: 'feri.yana111783@gmail.com',
        email_verified: true,
      })
      .firestore();
    const spoofDifferentUidAdmin = testEnv
      .authenticatedContext('otherUid999', {
        email: 'feri.yana111783@gmail.com',
        email_verified: true,
      })
      .firestore();

    await assertSucceeds(
      setDoc(doc(adminDevice1, 'systemSettings', 'primary'), {
        id: 'primary',
        primaryAdminEmail: 'feri.yana111783@gmail.com',
        allowlistEnabled: true,
        migrationApproved: true,
        schoolName: 'SMPN 1 Pabedilan',
        updatedByUid: 'primaryAdminUid',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Device 2 with same UID reads & writes webAppSettings and students cleanly
    await assertSucceeds(getDoc(doc(adminDevice2SameUid, 'systemSettings', 'primary')));
    await assertSucceeds(
      setDoc(doc(adminDevice1, 'webAppSettings', 'primary'), {
        id: 'primary',
        ownerId: 'primaryAdminUid',
        webAppUrl: 'https://script.google.com/macros/s/test/exec',
        guruName: 'Admin SMPN 1 Pabedilan',
        shuffleQuestions: true,
        shuffleOptions: false,
        customCodeGs: 'function doGet() {}',
        updatedByUid: 'primaryAdminUid',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(getDoc(doc(adminDevice2SameUid, 'webAppSettings', 'primary')));

    // Different UID attempting admin settings update MUST fail
    await assertFails(getDoc(doc(spoofDifferentUidAdmin, 'systemSettings', 'primary')));
    await assertFails(
      setDoc(doc(spoofDifferentUidAdmin, 'teacherAccounts', 't_spoof'), {
        id: 't_spoof',
        ownerId: 'otherUid999',
        name: 'Fake',
        email: 'fake@sekolah.sch.id',
        subject: 'IPA',
        school: 'SMP',
        role: 'Guru Mapel',
        status: 'Aktif',
        isActive: true,
        source: 'pengaturan',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // 14. Unauthorized outsider cannot read/write examResults, rekapMeta, or schoolPreferences
    await assertFails(getDoc(doc(outsiderDb, 'webAppSettings', 'primary')));
    await assertFails(getDoc(doc(outsiderDb, 'schoolPreferences', 'primary')));
    await assertFails(getDocs(collection(outsiderDb, 'students')));
    await assertFails(getDocs(collection(outsiderDb, 'examResults')));

    // 15. RBAC Separation: Pengawas, Guru, Inactive Account & Self-Role Lock
    const pengawasDb = testEnv
      .authenticatedContext('pengawasUid', { email: 'pengawas@sekolah.sch.id', email_verified: true })
      .firestore();
    const inactiveDb = testEnv
      .authenticatedContext('inactiveUid', { email: 'inactive@sekolah.sch.id', email_verified: true })
      .firestore();

    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'allowedAccounts', 'pengawas_sekolah_sch_id'), {
        id: 'pengawas_sekolah_sch_id',
        email: 'pengawas@sekolah.sch.id',
        displayName: 'Pengawas Ujian',
        role: 'Pengawas',
        isActive: true,
        addedByUid: 'primaryAdminUid',
        primaryAdminEmail: 'feri.yana111783@gmail.com',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'users', 'pengawasUid'), {
        uid: 'pengawasUid',
        email: 'pengawas@sekolah.sch.id',
        displayName: 'Pengawas Ujian',
        role: 'pengawas',
        isActive: true,
        primaryAdminEmail: 'feri.yana111783@gmail.com',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'exams', 'EXAM_P1'), {
        token: 'EXAM_P1',
        ownerId: 'primaryAdminUid',
        primaryAdminEmail: 'feri.yana111783@gmail.com',
        sharedEmails: ['pengawas@sekolah.sch.id', 'guru.a@sekolah.sch.id'],
        quizTitle: 'Ujian Bahasa Indonesia',
        subject: 'Bahasa Indonesia',
        grade: 'VII',
        totalQuestions: 25,
        durationMinutes: 60,
        maxViolations: 3,
        waitingRoomEnabled: true,
        isExamStarted: false,
        isActive: true,
        status: 'scheduled',
        expiryDateTime: '',
        googleFormUrl: '',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'students', 'std_shared_1'), {
        id: 'std_shared_1',
        ownerId: 'primaryAdminUid',
        primaryAdminEmail: 'feri.yana111783@gmail.com',
        sharedEmails: ['pengawas@sekolah.sch.id', 'guru.a@sekolah.sch.id'],
        name: 'Ahmad',
        nisn: '0011223344',
        kelas: 'VII-A',
        ruang: '01',
        sesi: '1',
        status: 'Aktif',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'allowedAccounts', 'inactive_sekolah_sch_id'), {
        id: 'inactive_sekolah_sch_id',
        email: 'inactive@sekolah.sch.id',
        displayName: 'Akun Nonaktif',
        role: 'Guru Mapel',
        isActive: false,
        addedByUid: 'primaryAdminUid',
        primaryAdminEmail: 'feri.yana111783@gmail.com',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'users', 'inactiveUid'), {
        uid: 'inactiveUid',
        email: 'inactive@sekolah.sch.id',
        displayName: 'Akun Nonaktif',
        role: 'guru',
        isActive: false,
        primaryAdminEmail: 'feri.yana111783@gmail.com',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
    });

    // Pengawas CAN read shared exam & students, toggle exam live state, and log violation
    await assertSucceeds(getDoc(doc(pengawasDb, 'exams', 'EXAM_P1')));
    await assertSucceeds(getDoc(doc(pengawasDb, 'students', 'std_shared_1')));
    await assertSucceeds(
      updateDoc(doc(pengawasDb, 'exams', 'EXAM_P1'), {
        isExamStarted: true,
        status: 'active',
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      setDoc(doc(pengawasDb, 'violations', 'vio_p1'), {
        id: 'vio_p1',
        ownerId: 'pengawasUid',
        primaryAdminEmail: 'feri.yana111783@gmail.com',
        studentId: 'std_shared_1',
        studentName: 'Ahmad',
        nisn: '0011223344',
        kelas: 'VII-A',
        token: 'EXAM_P1',
        timestamp: 1700000000,
        type: 'KELUAR_TAB',
        penaltySeconds: 30,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Pengawas CANNOT create/delete exams, write students, write questionBanks, or read admin settings
    await assertFails(
      setDoc(doc(pengawasDb, 'exams', 'EXAM_NEW_P'), {
        token: 'EXAM_NEW_P',
        ownerId: 'pengawasUid',
        quizTitle: 'Forbidden',
        subject: 'IPA',
        grade: 'VII',
        totalQuestions: 10,
        durationMinutes: 60,
        maxViolations: 3,
        waitingRoomEnabled: false,
        isExamStarted: true,
        isActive: true,
        status: 'active',
        expiryDateTime: '',
        googleFormUrl: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(pengawasDb, 'questionBanks', 'qb_pengawas'), {
        id: 'qb_pengawas',
        ownerId: 'pengawasUid',
        title: 'Forbidden Bank',
        subject: 'IPA',
        grade: 'VII',
        topic: 'Test',
        questionCount: 0,
        questions: [],
        googleFormUrl: '',
        status: 'draft',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(getDoc(doc(pengawasDb, 'webAppSettings', 'primary')));
    await assertFails(getDoc(doc(pengawasDb, 'systemSettings', 'primary')));

    // Guru CANNOT write students or read systemSettings, nor change their own role/isActive
    await assertFails(
      setDoc(doc(allowlistedDb, 'students', 'std_guru_write'), {
        id: 'std_guru_write',
        ownerId: 'userA',
        name: 'Ditolak',
        nisn: '123456',
        kelas: 'VII-A',
        ruang: '01',
        sesi: '1',
        status: 'Aktif',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(getDoc(doc(allowlistedDb, 'systemSettings', 'primary')));
    await assertFails(
      updateDoc(doc(allowlistedDb, 'users', 'userA'), {
        role: 'admin',
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(pengawasDb, 'users', 'pengawasUid'), {
        isActive: false,
        updatedAt: serverTimestamp(),
      })
    );

    // Inactive account (`isActive: false`) CANNOT access shared exams or students
    await assertFails(getDoc(doc(inactiveDb, 'exams', 'EXAM_P1')));
    await assertFails(getDoc(doc(inactiveDb, 'students', 'std_shared_1')));

    // Primary Admin CAN list users & update role / isActive
    await assertSucceeds(getDocs(collection(adminDevice1, 'users')));
    await assertSucceeds(
      updateDoc(doc(adminDevice1, 'users', 'pengawasUid'), {
        role: 'guru',
        updatedAt: serverTimestamp(),
      })
    );
  } finally {
    await testEnv.cleanup();
  }
}

runDirtyDozenTests();
