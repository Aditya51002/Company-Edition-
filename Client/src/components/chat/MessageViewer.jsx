import { useCallback, useEffect, useRef, useState } from 'react';
import messagesApi from '../../api/messages.api.js';
import { OPEN_MESSAGE } from '../../utils/openMessage.js';
import Modal from '../shared/Modal.jsx';

// Mounted once, in the layout. Anything opens it with openMessage(groupId, messageId).
function MessageViewer() {
  const [target, setTarget] = useState(null);
  const [result, setResult] = useState(null);
  const highlightRef = useRef(null);
  // Stable, or the dialog would take the focus back on every render.
  const close = useCallback(() => setTarget(null), []);

  useEffect(() => {
    const open = (event) => {
      setResult(null);
      setTarget(event.detail);
    };
    window.addEventListener(OPEN_MESSAGE, open);
    return () => window.removeEventListener(OPEN_MESSAGE, open);
  }, []);

  useEffect(() => {
    if (!target) return undefined;
    let current = true;
    messagesApi.context(target).then(
      (messages) => current && setResult({ messages }),
      (error) => current && setResult({ error: error.response?.data?.message || 'This message could not be opened' }),
    );
    return () => { current = false; };
  }, [target]);

  useEffect(() => {
    highlightRef.current?.focus();
    highlightRef.current?.scrollIntoView({ block: 'center' });
  }, [result]);

  return (
    <Modal isOpen={Boolean(target)} onClose={close} size="lg" title="Message in the chat">
      {!result && <p role="status" className="text-sm text-secondaryText">Loading the message...</p>}
      {result?.error && <p role="alert" className="text-sm text-red-400">{result.error}</p>}
      <ul className="space-y-2">
        {result?.messages?.map((message) => {
          const cited = message.id === target?.messageId;
          return (
            <li
              key={message.id}
              ref={cited ? highlightRef : null}
              tabIndex={cited ? -1 : undefined}
              aria-current={cited ? 'true' : undefined}
              className={`rounded-sm border-2 px-3 py-2 ${cited ? 'border-warning bg-warning/10' : 'border-border bg-[#11161f]'}`}
            >
              {cited && <span className="sr-only">Opened message. </span>}
              <p className="text-xs font-black uppercase tracking-[0.1em] text-groupBlue">
                {message.author?.name || 'User'}
                <span className="ml-2 font-bold text-secondaryText">{new Date(message.ts).toLocaleString()}</span>
              </p>
              <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-primaryText" style={{ overflowWrap: 'anywhere' }}>{message.message}</p>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}

export default MessageViewer;
