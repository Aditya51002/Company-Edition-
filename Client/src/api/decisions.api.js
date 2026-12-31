import axiosClient from './axiosClient';

const base = (groupId) => `/groups/${groupId}/decisions`;

export const decisionsApi = {
  // status: active or past
  list: async (groupId, { status, page, limit }) => (await axiosClient.get(base(groupId), { params: { status, page, limit } })).data.data,
  // isNew is false when somebody had already confirmed this message: the decision then has their wording.
  confirm: async (groupId, body) => {
    const { status, data } = await axiosClient.post(base(groupId), body);
    return { decision: data.data.decision, isNew: status === 201 };
  },
  dismissOffer: (groupId, messageId) => axiosClient.delete(`/groups/${groupId}/messages/${messageId}/decision-offer`),
  replace: async (groupId, decisionId, body) => (await axiosClient.post(`${base(groupId)}/${decisionId}/replace`, body)).data.data,
  withdraw: async (groupId, decisionId, reason) => (await axiosClient.post(`${base(groupId)}/${decisionId}/withdraw`, { reason })).data.data.decision,
};

export default decisionsApi;
