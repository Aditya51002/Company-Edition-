import axiosClient from './axiosClient';

export const groupsApi = {
  list: async () => {
    const response = await axiosClient.get('/groups');
    return response.data?.data?.groups || response.data?.data || response.data;
  },

  browse: async () => {
    const response = await axiosClient.get('/groups/browse');
    return response.data?.data?.groups || response.data?.data || response.data;
  },

  getById: async (groupId) => {
    const response = await axiosClient.get(`/groups/${groupId}`);
    return response.data?.data || response.data;
  },

  create: async ({ name, description, visibility = 'private', departmentId, aiConfiguration }) => {
    const response = await axiosClient.post('/groups', { name, description, visibility, departmentId, aiConfiguration });
    return response.data?.data?.group || response.data?.data || response.data;
  },

  getAIConfig: async (groupId) => {
    const response = await axiosClient.get(`/groups/${groupId}/ai/configuration`);
    return response.data?.data || response.data;
  },

  updateAIConfig: async (groupId, aiConfiguration) => {
    const response = await axiosClient.post(`/groups/${groupId}/ai/configure`, { aiConfiguration });
    return response.data?.data || response.data;
  },

  setGithubRepo: async (groupId, repo) => {
    const response = await axiosClient.put(`/groups/${groupId}/github-repo`, { repo });
    return response.data.data.githubRepo;
  },

  removeGithubRepo: async (groupId) => {
    await axiosClient.delete(`/groups/${groupId}/github-repo`);
    return null;
  },

  join: async (groupId) => {
    const response = await axiosClient.post(`/groups/${groupId}/join`);
    return response.data?.data || response.data;
  },

  leave: async (groupId) => {
    const response = await axiosClient.post(`/groups/${groupId}/leave`);
    return response.data;
  },

  addMember: async ({ groupId, userId, role = 'member' }) => {
    const response = await axiosClient.post(`/groups/${groupId}/members`, { userId, role });
    return response.data?.data?.member || response.data?.data || response.data;
  },
};

export default groupsApi;
