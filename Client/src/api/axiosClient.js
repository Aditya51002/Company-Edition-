import axios from 'axios';
import { isStaleSession } from '../utils/session.js';

const TOKEN_KEY = 'collix_token';
const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api/v1';

const axiosClient = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

axiosClient.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error),
);

export const UNAUTHORIZED_EVENT = 'collix:unauthorized';
export const PASSWORD_CHANGE_EVENT = 'collix:password-change-required';

// A wrong password on these is a normal 401, not an expired session.
const CREDENTIAL_ROUTES = ['/auth/login', '/auth/signup-company', '/auth/logout'];

axiosClient.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error.response?.status;
    const isCredentialRoute = CREDENTIAL_ROUTES.some((route) => error.config?.url?.endsWith(route));
    // The change-password request itself is exempt: its 401 means the login really has ended.
    const sentToken = error.config?.headers?.Authorization?.replace('Bearer ', '');
    const stale = !error.config?.url?.endsWith('/auth/change-password') && isStaleSession(sentToken, localStorage.getItem(TOKEN_KEY));
    if (status === 401 && !isCredentialRoute && !stale) {
      localStorage.removeItem(TOKEN_KEY);
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    } else if (status === 403 && error.response?.data?.error?.code === 'PASSWORD_CHANGE_REQUIRED') {
      window.dispatchEvent(new Event(PASSWORD_CHANGE_EVENT));
    }
    return Promise.reject(error);
  },
);

export default axiosClient;
