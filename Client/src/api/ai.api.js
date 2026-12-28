import axiosClient from './axiosClient';

export const aiApi = {
  ask: async ({ groupId, question, stream, requestId, clientMessageId }) => {
    if (!groupId || !question) return null;
    const response = await axiosClient.post('/ai/ask', {
      groupId,
      question,
      stream,
      requestId,
      clientMessageId,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    return response.data?.data || response.data;
  },
};

export default aiApi;
