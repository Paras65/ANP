import axios from 'axios';

// In-Memory Token Cache (Backed by storage for seamless tab / page reloads)
let inMemoryToken: string | null = null;
let inMemorySuperAdminToken: string | null = null;

export function setAuthToken(token: string | null) {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  if (inMemoryToken) return inMemoryToken;
  const stored =
    sessionStorage.getItem('anp_admin_token') ||
    localStorage.getItem('anp_admin_token') ||
    getSuperAdminToken();
  if (stored) {
    inMemoryToken = stored;
    return stored;
  }
  return null;
}

export function setSuperAdminToken(token: string | null) {
  inMemorySuperAdminToken = token;
}

export function clearAllAuthTokens() {
  inMemoryToken = null;
  inMemorySuperAdminToken = null;
  sessionStorage.removeItem('anp_admin_token');
  localStorage.removeItem('anp_admin_token');
  sessionStorage.removeItem('anp_admin_auth');
  localStorage.removeItem('anp_admin_auth');
  sessionStorage.removeItem('anp_super_admin_token');
  localStorage.removeItem('anp_super_admin_token');
  sessionStorage.removeItem('anp_super_admin_auth');
  localStorage.removeItem('anp_super_admin_auth');
}

export function persistAuthToken(kind: 'admin' | 'super_admin', token: string, remember: boolean) {
  const tokenKey = kind === 'super_admin' ? 'anp_super_admin_token' : 'anp_admin_token';
  const authKey = kind === 'super_admin' ? 'anp_super_admin_auth' : 'anp_admin_auth';
  if (kind === 'super_admin') {
    setSuperAdminToken(token);
  } else {
    setAuthToken(token);
  }
  if (remember) {
    localStorage.setItem(tokenKey, token);
    localStorage.setItem(authKey, 'true');
    sessionStorage.removeItem(tokenKey);
    sessionStorage.removeItem(authKey);
  } else {
    sessionStorage.setItem(tokenKey, token);
    sessionStorage.setItem(authKey, 'true');
    localStorage.removeItem(tokenKey);
    localStorage.removeItem(authKey);
  }
}

export function getSuperAdminToken(): string | null {
  if (inMemorySuperAdminToken) return inMemorySuperAdminToken;
  const stored = sessionStorage.getItem('anp_super_admin_token') || localStorage.getItem('anp_super_admin_token');
  if (stored) {
    inMemorySuperAdminToken = stored;
    return stored;
  }
  return null;
}

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || 'https://anp-n2e6.onrender.com/api',
  timeout: 35000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Automatically attach authenticated JWT token (memory first, fallback to storage)
api.interceptors.request.use((config) => {
  if (config.url?.includes('/ai/')) {
    config.timeout = 60000; // 60s for AI generation & Render container spin-up
  }

  if (config.url?.startsWith('/super-admin')) {
    const sToken = inMemorySuperAdminToken || sessionStorage.getItem('anp_super_admin_token') || localStorage.getItem('anp_super_admin_token');
    if (sToken) {
      config.headers.Authorization = `Bearer ${sToken}`;
    }
  } else {
    const aToken = getAuthToken();
    if (aToken) {
      config.headers.Authorization = `Bearer ${aToken}`;
    }
  }
  return config;
});

// Handle 401 Unauthorized globally: purge stale tokens & notify active portals
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const reqUrl = String(error.config?.url || '');
    const isAuthChallenge =
      reqUrl.includes('/auth/verify-admin') ||
      reqUrl.includes('/auth/verify-2fa') ||
      reqUrl.includes('/super-admin/auth/login') ||
      reqUrl.includes('/super-admin/auth/verify-2fa');

    if (error.response?.status === 401 && !isAuthChallenge) {
      clearAllAuthTokens();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('anp:auth-expired'));
      }
    }
    return Promise.reject(error);
  }
);

export default api;
