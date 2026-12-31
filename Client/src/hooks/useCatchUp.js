import { useCallback, useEffect, useRef, useState } from 'react';
import catchUpApi from '../api/catchUp.api.js';

// What this person missed in one group. Kept only in memory, for as long as this group is open.
export function useCatchUp(groupId) {
  // Asked once, when the group is opened: showing the messages moves it on the server, but not here.
  const [readState, setReadState] = useState(null);
  const [isReady, setIsReady] = useState(false); // known or failed: the messages may load now
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false); // two clicks can come before the next render, and each would cost an AI request

  useEffect(() => {
    let current = true;
    catchUpApi.readState(groupId)
      .then((state) => current && setReadState(state), () => {}) // the periods still work without it
      .finally(() => current && setIsReady(true));
    return () => { current = false; };
  }, [groupId]);

  const start = useCallback(async (range) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setResult(null);
    setError(null);
    try {
      setResult(await catchUpApi.ask(groupId, range));
    } catch (err) {
      setError(err.response?.data?.message || 'Your catch-up could not be loaded. Check your connection and try again.');
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [groupId]);

  return { readState, isReady, result, error, loading, start };
}

export default useCatchUp;
