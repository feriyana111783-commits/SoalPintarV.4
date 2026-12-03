import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  RefreshCw,
  WifiOff,
  Radio,
} from 'lucide-react';
import type { CloudSyncState } from '../contexts/FirebaseContext';

interface CloudSyncStatusBadgeProps {
  isFirebaseSignedIn: boolean;
  isFirebaseSigningIn: boolean;
  syncState: CloudSyncState;
  syncStatusLabel: string;
  syncError: string | null;
  lastSyncNotice: string | null;
  lastConfirmedSyncAt: string | null;
  pendingOutboxCount: number;
  isPrimaryAdmin?: boolean;
  userEmail?: string | null;
  onSignInGoogle: () => void;
  onRetryVerify?: () => void;
}

export const CloudSyncStatusBadge: React.FC<CloudSyncStatusBadgeProps> = ({
  isFirebaseSignedIn,
  isFirebaseSigningIn,
  syncState,
  syncStatusLabel,
  syncError,
  lastSyncNotice,
  lastConfirmedSyncAt,
  pendingOutboxCount,
  isPrimaryAdmin,
  userEmail,
  onSignInGoogle,
  onRetryVerify,
}) => {
  const badgeStyle = (() => {
    if (!isFirebaseSignedIn) {
      return {
        container:
          'bg-amber-950/35 border-amber-800/70 text-amber-100',
        pill: 'bg-amber-950/90 border-amber-700/80 text-amber-300',
        dot: 'bg-amber-400',
        Icon: Cloud,
      };
    }
    switch (syncState) {
      case 'offline':
        return {
          container: 'bg-amber-950/45 border-amber-800/80 text-amber-100',
          pill: 'bg-amber-950/90 border-amber-700/80 text-amber-300',
          dot: 'bg-amber-400',
          Icon: WifiOff,
        };
      case 'error':
        return {
          container: 'bg-rose-950/50 border-rose-800/80 text-rose-100',
          pill: 'bg-rose-950/90 border-rose-700/80 text-rose-300',
          dot: 'bg-rose-400',
          Icon: AlertTriangle,
        };
      case 'syncing':
        return {
          container: 'bg-sky-950/40 border-sky-800/70 text-sky-100',
          pill: 'bg-sky-950/90 border-sky-700/80 text-sky-300',
          dot: 'bg-sky-400 animate-pulse',
          Icon: RefreshCw,
        };
      case 'success':
        return {
          container: 'bg-emerald-950/35 border-emerald-800/70 text-emerald-100',
          pill: 'bg-emerald-950/90 border-emerald-700/80 text-emerald-300',
          dot: 'bg-emerald-400',
          Icon: CheckCircle2,
        };
      case 'connected':
      default:
        return {
          container: 'bg-slate-900/80 border-slate-800 text-slate-200',
          pill: 'bg-emerald-950/80 border-emerald-800/70 text-emerald-300',
          dot: 'bg-emerald-400 animate-pulse',
          Icon: Radio,
        };
    }
  })();

  const Icon = badgeStyle.Icon;

  return (
    <div
      className={`mb-5 rounded-xl border px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 text-xs transition-colors ${badgeStyle.container}`}
    >
      <div className="flex items-start sm:items-center gap-2.5 min-w-0 flex-wrap">
        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-semibold shrink-0 ${badgeStyle.pill}`}
        >
          <span className={`w-2 h-2 rounded-full ${badgeStyle.dot}`} />
          <Icon
            className={`w-3.5 h-3.5 shrink-0 ${
              syncState === 'syncing' && isFirebaseSignedIn ? 'animate-spin' : ''
            }`}
          />
          <span>
            {isFirebaseSignedIn
              ? syncStatusLabel
              : syncState === 'offline'
              ? 'Perangkat sedang offline'
              : 'Belum terhubung Google Firebase'}
          </span>
        </span>

        <span className="text-[11px] opacity-90 leading-relaxed min-w-0">
          {!isFirebaseSignedIn ? (
            pendingOutboxCount > 0 ? (
              `Ada ${pendingOutboxCount} perubahan tertunda. Hubungkan akun Google Anda untuk menyinkronkan ke Cloud Firestore.`
            ) : (
              'Sinkronisasi Cloud Firestore lintas perangkat belum aktif di browser ini.'
            )
          ) : syncState === 'offline' ? (
            pendingOutboxCount > 0 ? (
              `Koneksi internet terputus. ${pendingOutboxCount} perubahan ditahan di antrean lokal & akan tersinkron saat online.`
            ) : (
              'Koneksi internet terputus. Perubahan akan ditahan sementara dan disinkronkan saat tersambung kembali.'
            )
          ) : syncState === 'error' ? (
            syncError || 'Terjadi kendala saat menyimpan atau membaca Cloud Firestore.'
          ) : syncState === 'syncing' ? (
            'Mengirim dan memverifikasi perubahan data ke Cloud Firestore...'
          ) : (
            <>
              {lastSyncNotice ? lastSyncNotice : 'Cloud Firestore menjadi sumber data utama aktif.'}
              {userEmail ? (
                <span className="ml-1.5 text-slate-400">
                  ({isPrimaryAdmin ? 'Admin Utama' : 'Diizinkan'}: {userEmail}
                  {lastConfirmedSyncAt
                    ? ` · ${new Date(lastConfirmedSyncAt).toLocaleTimeString('id-ID')}`
                    : ''}
                  )
                </span>
              ) : null}
            </>
          )}
        </span>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {pendingOutboxCount > 0 && isFirebaseSignedIn && syncState !== 'offline' && (
          <span className="px-2 py-1 rounded-md bg-amber-950/70 border border-amber-800/70 text-amber-300 text-[10px] font-semibold">
            {pendingOutboxCount} antrean pending
          </span>
        )}

        {isFirebaseSignedIn && (syncState === 'error' || syncState === 'offline') && onRetryVerify && (
          <button
            type="button"
            onClick={onRetryVerify}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 font-semibold transition-colors cursor-pointer"
          >
            Cek Koneksi Cloud
          </button>
        )}

        {!isFirebaseSignedIn && (
          <button
            type="button"
            disabled={isFirebaseSigningIn}
            onClick={onSignInGoogle}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-semibold transition-colors cursor-pointer"
          >
            {isFirebaseSigningIn ? 'Menghubungkan...' : 'Hubungkan Google Firebase'}
          </button>
        )}
      </div>
    </div>
  );
};
