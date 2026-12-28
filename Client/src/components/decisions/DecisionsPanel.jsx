import { AlertCircle, Gavel } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import decisionsApi from '../../api/decisions.api.js';
import { confirmedLine, formatWhen, MAX_DECISION_TEXT } from '../../utils/decisions.js';
import { openMessage } from '../../utils/openMessage.js';
import LoadingSpinner from '../common/LoadingSpinner.jsx';
import Modal from '../shared/Modal.jsx';

const ENDED = { replaced: 'Replaced', withdrawn: 'Withdrawn' };
const smallButton = 'border-2 border-border bg-background px-2 py-1 text-xs font-bold text-primaryText hover:border-groupBlue disabled:opacity-50';

function Decision({ decision, onWithdraw }) {
  const { statement, status, replaces, replacedBy, withdrawnBy, withdrawnAt, withdrawReason } = decision;
  const isCurrent = status === 'active';
  return (
    <li className={`px-3 py-2 ${isCurrent ? 'border-2 border-groupBlue bg-[#11161f]' : 'border border-border/40'}`}>
      {ENDED[status] && <p className="mb-1 text-[10px] font-black uppercase tracking-[0.14em] text-secondaryText">{ENDED[status]}</p>}
      <p className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${isCurrent ? 'text-sm leading-6 text-primaryText' : 'text-xs leading-5 text-secondaryText'}`}>{statement}</p>
      <div className="mt-1 space-y-1 text-xs text-secondaryText [overflow-wrap:anywhere]">
        <p>{confirmedLine(decision)}, {formatWhen(decision.confirmedAt)}</p>
        {replaces && <p>Replaces: “{replaces.statement}”</p>}
        {replacedBy && <p>Replaced by: “{replacedBy.statement}”, {formatWhen(decision.changedAt)}</p>}
        {status === 'withdrawn' && (
          <p className="whitespace-pre-wrap">Withdrawn by {withdrawnBy?.name || 'an unknown person'}, {formatWhen(withdrawnAt)}. {withdrawReason ? `Reason: ${withdrawReason}` : 'No reason given.'}</p>
        )}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={smallButton} onClick={() => openMessage(decision.groupId, decision.messageId)}>Show message</button>
        {onWithdraw && <button type="button" className={smallButton} onClick={() => onWithdraw(decision)}>Withdraw</button>}
      </div>
    </li>
  );
}

function WithdrawForm({ decision, decisions, onDone }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false); // two clicks can come before the button is disabled
  const tooLong = reason.trim().length - MAX_DECISION_TEXT;

  const withdraw = async (event) => {
    event.preventDefault();
    if (sendingRef.current || tooLong > 0) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    try {
      decisions.addDecisions([await decisionsApi.withdraw(decision.groupId, decision.id, reason.trim())]);
      toast.success('Decision withdrawn');
      onDone();
    } catch (err) {
      setError(err.response?.data?.message || 'The decision could not be withdrawn. Please try again');
      if (err.response?.status === 409) void decisions.reload();
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <form onSubmit={withdraw} className="space-y-3">
      <h3 className="text-sm font-bold text-primaryText">Withdraw this decision?</h3>
      <p className="whitespace-pre-wrap border-2 border-border bg-[#11161f] px-3 py-2 text-sm text-primaryText [overflow-wrap:anywhere]">{decision.statement}</p>
      <p className="text-xs text-secondaryText">It moves to the history and stays readable there. This cannot be undone.</p>
      <div>
        <label htmlFor="withdraw-reason" className="section-label">Reason (optional)</label>
        <textarea id="withdraw-reason" autoFocus className="brutal-input mt-2 min-h-20" value={reason} onChange={(event) => setReason(event.target.value)} aria-invalid={tooLong > 0} aria-describedby="withdraw-reason-help" />
        <p id="withdraw-reason-help" role="status" className={`mt-1 text-xs ${tooLong > 0 ? 'font-bold text-warning' : 'text-secondaryText'}`}>
          {tooLong > 0 ? `Too long by ${tooLong} characters. Please shorten it` : 'All group members can see the reason.'}
        </p>
      </div>
      {error && <p role="alert" className="border-2 border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-400">{error}</p>}
      <div className="flex flex-wrap justify-end gap-3">
        <button type="button" className="brutal-button" onClick={onDone}>Back</button>
        <button type="submit" className="brutal-button border-warning text-warning disabled:opacity-50" disabled={sending || tooLong > 0}>{sending ? 'Withdrawing...' : 'Withdraw'}</button>
      </div>
    </form>
  );
}

function DecisionsPanel({ decisions, canManage, onClose }) {
  const [withdrawing, setWithdrawing] = useState(null);
  const listRef = useRef(null);
  const { active, past, hasMore, loading, loadingMore, error, reload, loadMore } = decisions;
  const isEmpty = !active.length && !past.length;

  const backToList = useCallback(() => {
    setWithdrawing(null);
    requestAnimationFrame(() => listRef.current?.focus()); // the button that had the focus is gone
  }, []);

  const section = (title, status, items, empty) => (
    <section aria-label={title}>
      <h3 className="section-label">{title}</h3>
      {items.length > 0
        ? <ul className="mt-2 space-y-2">{items.map((decision) => <Decision key={decision.id} decision={decision} onWithdraw={canManage && status === 'active' ? setWithdrawing : null} />)}</ul>
        : <p className="mt-2 text-sm text-secondaryText">{empty}</p>}
      {hasMore[status] && <button type="button" className={`mt-2 ${smallButton}`} disabled={loadingMore} onClick={() => loadMore(status)}>{loadingMore ? 'Loading...' : 'Show more'}</button>}
    </section>
  );

  return (
    <Modal isOpen onClose={onClose} title="Decisions" subtitle="What this group has decided">
      {withdrawing ? <WithdrawForm decision={withdrawing} decisions={decisions} onDone={backToList} /> : (
        <div ref={listRef} tabIndex={-1} className="space-y-5 outline-none">
          {error && (
            <div role="alert" className="flex flex-wrap items-center gap-3 border-2 border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-400">
              <AlertCircle className="h-4 w-4" aria-hidden="true" /> {error}
              <button type="button" className={smallButton} onClick={reload}>Try again</button>
            </div>
          )}
          {isEmpty && loading && <LoadingSpinner label="Loading decisions" />}
          {isEmpty && !loading && !error && (
            <div className="border-2 border-dashed border-border px-4 py-6 text-center text-sm text-secondaryText">
              <Gavel className="mx-auto h-6 w-6" aria-hidden="true" />
              <p className="mt-2 font-bold text-primaryText">No decisions yet</p>
              <p className="mt-1">{canManage ? 'Choose “Mark as decision” on a message in the chat.' : 'The group’s owner or an admin can mark a message as a decision.'}</p>
            </div>
          )}
          {!isEmpty && section('Current', 'active', active, 'No decision is current.')}
          {!isEmpty && section('History', 'past', past, 'Nothing was replaced or withdrawn.')}
        </div>
      )}
    </Modal>
  );
}

export default DecisionsPanel;
