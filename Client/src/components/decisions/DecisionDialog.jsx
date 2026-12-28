import { useRef, useState } from 'react';
import toast from 'react-hot-toast';
import decisionsApi from '../../api/decisions.api.js';
import { confirmedLine, formatWhen, statementProblem } from '../../utils/decisions.js';
import Modal from '../shared/Modal.jsx';

// Turns one message into a decision, or into the replacement of an earlier one. The server checks everything again.
function DecisionDialog({ groupId, message, decisions, onClose }) {
  const [statement, setStatement] = useState(message.message);
  const [replacing, setReplacing] = useState(false);
  const [chosenId, setChosenId] = useState(null);
  const [error, setError] = useState(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false); // two clicks can come before the button is disabled

  // Someone else may have replaced or withdrawn the chosen one meanwhile.
  const chosen = replacing ? decisions.active.find(({ id }) => id === chosenId) : null;
  const textProblem = statementProblem(statement);
  const problem = textProblem || (replacing && !chosen ? 'Choose the decision this one replaces' : null);

  const save = async (event) => {
    event.preventDefault();
    if (sendingRef.current || problem) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    try {
      const body = { messageId: message.id, statement: statement.trim() };
      if (chosen) {
        const { decision, replaced } = await decisionsApi.replace(groupId, chosen.id, body);
        decisions.addDecisions([decision, replaced]);
      } else {
        const { decision, isNew } = await decisionsApi.confirm(groupId, body);
        decisions.addDecisions([decision]);
        if (!isNew && decision.statement !== body.statement) {
          setError(`This message is already a decision: “${decision.statement}”. ${confirmedLine(decision)}. Your wording was not saved.`);
          return;
        }
      }
      toast.success('Decision saved');
      onClose();
    } catch (err) {
      setError(err.response?.data?.message || 'The decision could not be saved. Please try again');
      if (err.response?.status === 409) void decisions.reload();
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} title="Mark as decision">
      <form onSubmit={save} className="space-y-4">
        <figure className="border-2 border-border bg-[#11161f] px-3 py-2">
          <figcaption className="text-xs font-black uppercase tracking-[0.1em] text-groupBlue">
            Message by {message.author?.name || 'an unknown person'}
            <span className="ml-2 font-bold text-secondaryText">{formatWhen(message.ts)}</span>
          </figcaption>
          <blockquote className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap text-sm leading-6 text-primaryText [overflow-wrap:anywhere]" tabIndex={0} aria-label="Original message">{message.message}</blockquote>
        </figure>

        <div>
          <label htmlFor="decision-statement" className="section-label">What was decided</label>
          <textarea
            id="decision-statement"
            className="brutal-input mt-2 min-h-28"
            value={statement}
            onChange={(event) => setStatement(event.target.value)}
            aria-invalid={Boolean(textProblem)}
            aria-describedby="decision-statement-help"
          />
          <p id="decision-statement-help" role="status" className={`mt-1 text-xs ${textProblem ? 'font-bold text-warning' : 'text-secondaryText'}`}>
            {textProblem || 'It cannot be changed later, only replaced or withdrawn.'}
          </p>
        </div>

        <label className="flex items-center gap-2 text-sm text-primaryText">
          <input type="checkbox" checked={replacing} onChange={(event) => setReplacing(event.target.checked)} />
          This replaces an earlier decision
        </label>
        {replacing && (
          <fieldset className="border-2 border-border p-2">
            <legend className="px-1 text-xs font-bold text-secondaryText">Which decision does it replace?</legend>
            <div className="max-h-56 space-y-1 overflow-y-auto">
              {decisions.active.map((decision) => (
                <label key={decision.id} className="flex items-start gap-2 px-2 py-1.5 text-sm text-primaryText hover:bg-groupBlue/10">
                  <input type="radio" name="replaced-decision" className="mt-1" checked={chosenId === decision.id} onChange={() => setChosenId(decision.id)} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {decision.statement}
                    <span className="block text-xs text-secondaryText">{confirmedLine(decision)}, {formatWhen(decision.confirmedAt)}</span>
                  </span>
                </label>
              ))}
              {!decisions.active.length && !decisions.error && <p className="px-2 text-sm text-secondaryText">{decisions.loading ? 'Loading decisions...' : 'There is no current decision to replace.'}</p>}
              {decisions.hasMore.active && !decisions.error && (
                <button type="button" className="px-2 py-1 text-xs font-bold uppercase text-groupBlue underline" disabled={decisions.loadingMore} onClick={() => decisions.loadMore('active')}>
                  {decisions.loadingMore ? 'Loading...' : 'Show more decisions'}
                </button>
              )}
              {decisions.error && (
                <p role="alert" className="px-2 text-sm text-red-400">
                  {decisions.error} <button type="button" className="font-bold underline" onClick={decisions.reload}>Try again</button>
                </p>
              )}
            </div>
          </fieldset>
        )}

        {error && <p role="alert" className="border-2 border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-400 [overflow-wrap:anywhere]">{error}</p>}
        <div className="flex flex-wrap items-center justify-end gap-3">
          {problem && !textProblem && <p role="status" className="text-xs font-bold text-warning">{problem}</p>}
          <button type="button" className="brutal-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="brutal-button bg-groupBlue disabled:opacity-50" disabled={sending || Boolean(problem)}>{sending ? 'Saving...' : 'Save decision'}</button>
        </div>
      </form>
    </Modal>
  );
}

export default DecisionDialog;
