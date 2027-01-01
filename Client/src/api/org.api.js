import axiosClient from './axiosClient';

const unwrap = (response) => response.data?.data || response.data;

export const orgApi = {
  get: async () => unwrap(await axiosClient.get('/org')).organization,
  update: async ({ name, settings }) => unwrap(await axiosClient.patch('/org', { name, settings })).organization,
  deleteSearchData: async () => unwrap(await axiosClient.delete('/org/search-data')).organization,
  listUsers: async ({ q, role, status, departmentId, page = 1, limit = 20 } = {}) =>
    unwrap(await axiosClient.get('/org/users', {
      params: { q: q || undefined, role: role || undefined, status: status || undefined, departmentId: departmentId || undefined, page, limit },
    })),
  getUser: async (id) => unwrap(await axiosClient.get(`/org/users/${id}`)).user,
  // Response includes temporaryPassword exactly once.
  createUser: async (payload) => unwrap(await axiosClient.post('/org/users', payload)),
  // Per-row results; created rows carry their temporaryPassword exactly once.
  bulkCreateUsers: async (users) => unwrap(await axiosClient.post('/org/users/bulk', { users })),
  updateUser: async (id, changes) => unwrap(await axiosClient.patch(`/org/users/${id}`, changes)).user,
  resetPassword: async (id) => unwrap(await axiosClient.post(`/org/users/${id}/reset-password`)),
  deactivate: async (id) => unwrap(await axiosClient.post(`/org/users/${id}/deactivate`)).user,
  reactivate: async (id) => unwrap(await axiosClient.post(`/org/users/${id}/reactivate`)).user,
  transferOwnership: async (userId) => unwrap(await axiosClient.post('/org/transfer-ownership', { userId })),
  // The gateway's connection to GitHub. version: of the connection the admin saw, so a change by someone else is not overwritten.
  github: {
    get: async () => unwrap(await axiosClient.get('/org/integrations/github')),
    connect: async ({ token, repos, version }) => unwrap(await axiosClient.put('/org/integrations/github', { token, repos, version })).connection,
    changeRepos: async ({ repos, version }) => unwrap(await axiosClient.patch('/org/integrations/github', { repos, version })).connection,
    test: async () => unwrap(await axiosClient.post('/org/integrations/github/test')).results,
    disconnect: async () => unwrap(await axiosClient.delete('/org/integrations/github')).connection,
  },
  auditLog: async ({ page = 1, limit = 50 } = {}) => unwrap(await axiosClient.get('/org/audit-log', { params: { page, limit } })),
};

export default orgApi;
