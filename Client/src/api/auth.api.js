import axiosClient from './axiosClient';

const unwrap = (response) => response.data?.data || response.data;

export const authApi = {
  signupCompany: async ({ companyName, slug, ownerName, loginId, email, password }) =>
    unwrap(await axiosClient.post('/auth/signup-company', { companyName, slug, ownerName, loginId, email: email || undefined, password })),
  login: async ({ orgSlug, loginId, password }) =>
    unwrap(await axiosClient.post('/auth/login', { orgSlug, loginId, password })),
  changePassword: async ({ currentPassword, newPassword }) =>
    unwrap(await axiosClient.post('/auth/change-password', { currentPassword, newPassword })),
  logout: async () => unwrap(await axiosClient.post('/auth/logout')),
  getMe: async () => unwrap(await axiosClient.get('/auth/me')),
  searchUsers: async ({ query, groupId }) => {
    const response = await axiosClient.get('/auth/users/search', {
      params: { q: query, groupId },
    });
    return response.data?.data?.users || response.data?.data || response.data;
  },
};

export default authApi;
