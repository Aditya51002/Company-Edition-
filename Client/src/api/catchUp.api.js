import axiosClient from './axiosClient';

export const catchUpApi = {
  // The messages wait for this, so it must not take long.
  readState: async (groupId) => (await axiosClient.get(`/groups/${groupId}/read-state`, { timeout: 5000 })).data.data,
  // range: { after: messageId } or { period: '24h' | '7d' | 'all' }. The server gives the AI 30 seconds.
  ask: async (groupId, range) => (await axiosClient.post(`/groups/${groupId}/catch-up`, { ...range, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }, { timeout: 60000 })).data.data,
};

export default catchUpApi;
