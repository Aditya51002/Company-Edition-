import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import decisionsApi from '../api/decisions.api.js';
import { decisionFinder, mergeDecisions, offerFinder } from '../utils/decisions.js';
import useSocket from './useSocket.jsx';

// shortcut: after a lost connection the newest 50 of each list are loaded again, raise it if more than 50 decisions ever change while someone is offline.
const PAGE_SIZE = 50;

// The group's decisions, kept live. Call reload() after joining the group's live room: what changed before is loaded, what comes later is announced.
export function useDecisions(groupId) {
  const { socket } = useSocket();
  const [decisions, setDecisions] = useState([]);
  const [hasMore, setHasMore] = useState({ active: false, past: false });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(null);
  // Message id: offered or not. Kept apart from the messages, because the news can come before the message.
  const [offerChanges, setOfferChanges] = useState({});
  const loadRef = useRef(0);
  const newsRef = useRef([]); // what changed while a load was on its way: its answer may be older

  const addDecisions = useCallback((changed) => {
    newsRef.current.push(...changed);
    setDecisions((current) => mergeDecisions(current, changed));
  }, []);

  const reload = useCallback(async () => {
    const load = ++loadRef.current;
    newsRef.current = [];
    setLoading(true);
    setError(null);
    try {
      const [active, past] = await Promise.all(['active', 'past'].map((status) => decisionsApi.list(groupId, { status, page: 1, limit: PAGE_SIZE })));
      if (load !== loadRef.current) return;
      setDecisions(mergeDecisions([...active.decisions, ...past.decisions], newsRef.current));
      setHasMore({ active: active.hasNextPage, past: past.hasNextPage });
    } catch (err) {
      if (load === loadRef.current) setError(err.response?.data?.message || 'The decisions could not be loaded');
    } finally {
      if (load === loadRef.current) setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!socket) return undefined;
    const onChange = (payload) => {
      if (payload?.groupId === groupId) addDecisions(payload.decisions);
    };
    // Sent to owners and admins only.
    const onOffer = (payload) => {
      if (payload?.groupId === groupId) setOfferChanges((current) => ({ ...current, [payload.messageId]: payload.offered }));
    };
    socket.on('decision:changed', onChange);
    socket.on('decision:offer', onOffer);
    return () => {
      socket.off('decision:changed', onChange);
      socket.off('decision:offer', onOffer);
    };
  }, [socket, groupId, addDecisions]);

  const { active, past, isDecision } = useMemo(() => ({
    active: decisions.filter(({ status }) => status === 'active'),
    past: decisions.filter(({ status }) => status !== 'active'),
    isDecision: decisionFinder(decisions),
  }), [decisions]);

  const isOffered = useMemo(() => offerFinder(isDecision, offerChanges), [isDecision, offerChanges]);

  // Hidden at once, and shown again if the server refuses.
  const dismissOffer = async (messageId) => {
    setOfferChanges((current) => ({ ...current, [messageId]: false }));
    try {
      await decisionsApi.dismissOffer(groupId, messageId);
    } catch (err) {
      setOfferChanges((current) => ({ ...current, [messageId]: true }));
      toast.error(err.response?.data?.message || 'The offer could not be dismissed');
    }
  };

  // status: active or past. The page is counted from what is here, so a list that changed meanwhile has no gap.
  const loadMore = async (status) => {
    const load = loadRef.current;
    const count = (status === 'active' ? active : past).length;
    setLoadingMore(true);
    setError(null);
    try {
      const result = await decisionsApi.list(groupId, { status, page: Math.floor(count / PAGE_SIZE) + 1, limit: PAGE_SIZE });
      if (load !== loadRef.current) return;
      setDecisions((current) => mergeDecisions(current, result.decisions));
      setHasMore((current) => ({ ...current, [status]: result.hasNextPage }));
    } catch (err) {
      if (load === loadRef.current) setError(err.response?.data?.message || 'More decisions could not be loaded');
    } finally {
      setLoadingMore(false);
    }
  };

  return { active, past, isDecision, isOffered, dismissOffer, hasMore, loading, loadingMore, error, reload, loadMore, addDecisions };
}

export default useDecisions;
