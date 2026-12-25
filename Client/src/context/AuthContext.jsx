import { createContext, useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import authApi from '../api/auth.api.js';
import { PASSWORD_CHANGE_EVENT, UNAUTHORIZED_EVENT } from '../api/axiosClient.js';

export const AuthContext = createContext(null);
const TOKEN_KEY = 'collix_token';
export const LAST_ORG_KEY = 'collix_last_org';

export function AuthProvider({ children }) {
  const navigate = useNavigate();
  const [user, setUser] = useState(null);
  const [organization, setOrganization] = useState(null);
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_KEY));
  const [loading, setLoading] = useState(true);

  const clearSession = useCallback(() => {
    localStorage.removeItem(TOKEN_KEY);
    setUser(null);
    setOrganization(null);
    setToken(null);
  }, []);

  // Stores the token, then loads the user and company from /auth/me.
  const applySession = useCallback(async (jwtToken) => {
    localStorage.setItem(TOKEN_KEY, jwtToken);
    setToken(jwtToken);
    const me = await authApi.getMe();
    setUser(me.user);
    setOrganization(me.organization);
    return me.user;
  }, []);

  useEffect(() => {
    let isMounted = true;
    if (!localStorage.getItem(TOKEN_KEY)) {
      setLoading(false);
      return undefined;
    }

    authApi
      .getMe()
      .then((data) => {
        if (!isMounted) return;
        setUser(data.user);
        setOrganization(data.organization);
      })
      .catch((error) => {
        console.error('Session restoration failed:', error.message || error);
        if (isMounted) clearSession();
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [clearSession]);

  // PrivateRoute sends a cleared session to /login.
  useEffect(() => {
    const onUnauthorized = () => clearSession();
    const onPasswordChange = () => navigate('/change-password', { replace: true });
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    window.addEventListener(PASSWORD_CHANGE_EVENT, onPasswordChange);
    return () => {
      window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
      window.removeEventListener(PASSWORD_CHANGE_EVENT, onPasswordChange);
    };
  }, [clearSession, navigate]);

  const login = useCallback(async ({ orgSlug, loginId, password }) => {
    const data = await authApi.login({ orgSlug, loginId, password });
    localStorage.setItem(LAST_ORG_KEY, orgSlug.trim().toLowerCase());
    return applySession(data.token);
  }, [applySession]);

  const signupCompany = useCallback(async (form) => {
    const data = await authApi.signupCompany(form);
    localStorage.setItem(LAST_ORG_KEY, data.organization.slug);
    return applySession(data.token);
  }, [applySession]);

  const changePassword = useCallback(async ({ currentPassword, newPassword }) => {
    const data = await authApi.changePassword({ currentPassword, newPassword });
    return applySession(data.token);
  }, [applySession]);

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch {
      // The session is cleared locally either way.
    }
    clearSession();
  }, [clearSession]);

  const value = useMemo(
    () => ({
      user,
      organization,
      orgRole: user?.orgRole || null,
      mustChangePassword: Boolean(user?.mustChangePassword),
      token,
      loading,
      login,
      signupCompany,
      changePassword,
      logout,
      isAuthenticated: Boolean(user && token),
    }),
    [user, organization, token, loading, login, signupCompany, changePassword, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
