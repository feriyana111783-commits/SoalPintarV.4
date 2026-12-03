import { auth } from '../firebase';

let inMemoryStudentExamSessionToken: string | null = null;
let interceptorInstalled = false;

export function setStudentExamSessionToken(token: string | null): void {
  const clean = typeof token === 'string' ? token.trim() : '';
  inMemoryStudentExamSessionToken = clean || null;
}

export function getStudentExamSessionToken(): string | null {
  return inMemoryStudentExamSessionToken;
}

/**
 * Memasang interceptor fetch ringan khusus permintaan same-origin ke `/api/*`
 * untuk menyertakan:
 * - `credentials: 'include'` (cookie teacher_session)
 * - `X-Requested-With: SoalPintar` (anti-CSRF)
 * - `Authorization: Bearer <Firebase ID Token>` jika user Google Sign-In aktif
 * - `X-Student-Session: <token>` jika sesi ujian siswa aktif di memori
 */
export function installApiAuthInterceptor(): void {
  if (typeof window === 'undefined' || interceptorInstalled) {
    return;
  }
  interceptorInstalled = true;

  const nativeFetch = window.fetch ? window.fetch.bind(window) : globalThis.fetch.bind(globalThis);

  const patchedFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input instanceof Request
            ? input.url
            : '';

    let isSameOriginApi = false;
    try {
      const resolved = new URL(rawUrl, window.location.origin);
      isSameOriginApi =
        resolved.origin === window.location.origin && resolved.pathname.startsWith('/api/');
    } catch {
      isSameOriginApi = false;
    }

    if (!isSameOriginApi) {
      return nativeFetch(input, init);
    }

    const mergedHeaders = new Headers(
      input instanceof Request ? input.headers : undefined
    );
    if (init?.headers) {
      const initHeaders = new Headers(init.headers);
      initHeaders.forEach((value, key) => {
        mergedHeaders.set(key, value);
      });
    }

    if (!mergedHeaders.has('X-Requested-With')) {
      mergedHeaders.set('X-Requested-With', 'SoalPintar');
    }

    if (!mergedHeaders.has('Authorization') && auth.currentUser) {
      try {
        const idToken = await auth.currentUser.getIdToken();
        if (idToken) {
          mergedHeaders.set('Authorization', `Bearer ${idToken}`);
        }
      } catch {
        // Biarkan tetap berjalan menggunakan cookie teacher_session jika offline/token gagal
      }
    }

    if (!mergedHeaders.has('X-Student-Session') && inMemoryStudentExamSessionToken) {
      mergedHeaders.set('X-Student-Session', inMemoryStudentExamSessionToken);
    }

    const nextInit: RequestInit = {
      ...init,
      credentials: init?.credentials ?? 'include',
      headers: mergedHeaders,
    };

    const res = await nativeFetch(input, nextInit);
    if (res.status === 401 && auth.currentUser) {
      try {
        const freshToken = await auth.currentUser.getIdToken(true);
        if (freshToken) {
          const retryHeaders = new Headers(mergedHeaders);
          retryHeaders.set('Authorization', `Bearer ${freshToken}`);
          return nativeFetch(input, { ...nextInit, headers: retryHeaders });
        }
      } catch {
        // Return original 401 response if forced refresh fails
      }
    }
    return res;
  };

  try {
    Object.defineProperty(window, 'fetch', {
      value: patchedFetch,
      writable: true,
      configurable: true,
    });
  } catch (err) {
    console.warn('Failed to define window.fetch property via Object.defineProperty:', err);
  }
}
