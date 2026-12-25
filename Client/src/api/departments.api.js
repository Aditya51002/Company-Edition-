import axiosClient from './axiosClient';

const unwrap = (response) => response.data?.data || response.data;

export const departmentsApi = {
  list: async () => unwrap(await axiosClient.get('/org/departments')).departments || [],
  create: async (name) => unwrap(await axiosClient.post('/org/departments', { name })).department,
  rename: async (id, name) => unwrap(await axiosClient.patch(`/org/departments/${id}`, { name })).department,
  archive: async (id) => unwrap(await axiosClient.delete(`/org/departments/${id}`)),
  members: async (id) => unwrap(await axiosClient.get(`/org/departments/${id}/members`)).members || [],
  addMembers: async (id, userIds) => unwrap(await axiosClient.post(`/org/departments/${id}/members`, { userIds })).department,
  removeMembers: async (id, userIds) => unwrap(await axiosClient.delete(`/org/departments/${id}/members`, { data: { userIds } })).department,
  setManagers: async (id, userIds) => unwrap(await axiosClient.put(`/org/departments/${id}/managers`, { userIds })).department,
};

export default departmentsApi;
