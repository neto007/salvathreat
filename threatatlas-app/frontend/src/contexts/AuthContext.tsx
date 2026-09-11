import { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import i18n from '@/i18n';
import { api, authApi } from '@/lib/api';

interface User {
  id: number;
  email: string;
  username: string;
  full_name: string | null;
  is_active: boolean;
  role: 'admin' | 'standard' | 'read_only';
  locale: string;
  created_at: string;
  mfa_enabled: boolean;
}

/** `login`'s outcome: either it completed (token+user are set) or the
 *  account has MFA enabled and a `POST /auth/mfa/verify` with the returned
 *  challenge is needed to finish — see `verifyMfa`. */
export type LoginOutcome =
  | { mfaRequired: false }
  | { mfaRequired: true; challenge: string };

interface AuthContextType {
  user: User | null;
  token: string | null;
  login: (email: string, password: string) => Promise<LoginOutcome>;
  loginWithToken: (accessToken: string) => Promise<void>;
  verifyMfa: (challenge: string, code: string) => Promise<void>;
  logout: () => void;
  isAuthenticated: boolean;
  isLoading: boolean;
  isAdmin: boolean;
  canWrite: boolean;
  setLocale: (locale: string) => Promise<void>;
  /** Re-fetches `/auth/me` and replaces `user` — call after anything that
   *  changes fields `/auth/me` returns but this context doesn't otherwise
   *  update locally (e.g. MFA enable/disable). */
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/** Applies a resolved locale to the running app and remembers it for the
 * pre-login screens (i18next's own localStorage cache handles that part). */
function applyLocale(locale: string | null | undefined) {
  if (locale && i18n.language !== locale) {
    i18n.changeLanguage(locale);
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(localStorage.getItem('token'));
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (token) {
      fetchCurrentUser();
    } else {
      setIsLoading(false);
    }
  }, [token]);

  const fetchCurrentUser = async () => {
    try {
      const response = await api.get('/auth/me', {
        headers: { Authorization: `Bearer ${token}` }
      });
      setUser(response.data);
      applyLocale(response.data.locale);
    } catch (error) {
      console.error('Failed to fetch user:', error);
      logout();
    } finally {
      setIsLoading(false);
    }
  };

  const login = async (email: string, password: string): Promise<LoginOutcome> => {
    const response = await api.post('/auth/login', { email, password });
    if (response.data.mfa_required) {
      return { mfaRequired: true, challenge: response.data.mfa_challenge };
    }

    const { access_token } = response.data;
    localStorage.setItem('token', access_token);
    setToken(access_token);

    // Fetch user data immediately after login
    try {
      const userResponse = await api.get('/auth/me', {
        headers: { Authorization: `Bearer ${access_token}` }
      });
      setUser(userResponse.data);
      applyLocale(userResponse.data.locale);
    } catch (error) {
      console.error('Failed to fetch user after login:', error);
      // Clean up on failure
      localStorage.removeItem('token');
      setToken(null);
      throw error;
    }
    return { mfaRequired: false };
  };

  /** Completes a login that returned `{mfaRequired: true}` — the code may be a 6-digit TOTP or a recovery code. */
  const verifyMfa = async (challenge: string, code: string) => {
    const response = await authApi.mfaVerify(challenge, code);
    if (response.status !== 200) {
      const detail = (response.data as { detail?: unknown })?.detail;
      throw new Error(typeof detail === 'string' ? detail : 'Invalid code');
    }
    await loginWithToken(response.data.access_token);
  };

  const loginWithToken = async (accessToken: string) => {
    localStorage.setItem('token', accessToken);
    setToken(accessToken);

    try {
      const userResponse = await api.get('/auth/me', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      setUser(userResponse.data);
      applyLocale(userResponse.data.locale);
    } catch (error) {
      localStorage.removeItem('token');
      setToken(null);
      throw error;
    }
  };

  const logout = () => {
    localStorage.removeItem('token');
    setToken(null);
    setUser(null);
  };

  /** Persists the chosen language to the user's profile (so it follows them
   * across devices) and switches the running app immediately. */
  const setLocale = async (locale: string) => {
    i18n.changeLanguage(locale);
    if (user) {
      const response = await api.put('/users/me', { locale });
      setUser(response.data);
    }
  };

  const isAdmin = user?.role === 'admin';
  const canWrite = user?.role === 'admin' || user?.role === 'standard';

  return (
    <AuthContext.Provider value={{
      user,
      token,
      login,
      loginWithToken,
      verifyMfa,
      logout,
      isAuthenticated: !!user,
      isLoading,
      isAdmin,
      canWrite,
      setLocale,
      refreshUser: fetchCurrentUser,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
};
