import axiosClient from './axiosClient';

export const aiApi = {
  ask: async ({ groupId, question, stream, requestId }) => {
    if (!groupId || !question) return null;
    const response = await axiosClient.post('/ai/ask', {
      groupId,
      question,
      stream,
      requestId,
    });
    return response.data?.data || response.data;
  },
};

export default aiApi;
