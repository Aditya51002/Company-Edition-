import { AlertCircle, Lock, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { catchUpChoices, coverageNotes, notShown, taskLine } from '../../utils/catchUp.js';
import { confirmedLine, formatWhen } from '../../utils/decisions.js';
import { openMessage } from '../../utils/openMessage.js';
import LoadingSpinner from '../common/LoadingSpinner.jsx';
import Modal from '../shared/Modal.jsx';

const smallButton = 'border-2 border-border bg-background px-2 py-1 text-xs font-bold text-primaryText hover:border-groupBlue';
const wrap = 'whitespace-pre-wrap [overflow-wrap:anywhere]';
const DECISION_LABELS = { made: 'New decision', replaced: 'Replaces an earlier decision', withdrawn: 'Withdrawn' };

// Who really wrote it, when, and in which words.
function Source({ groupId, source }) {
  return (
    <div className="mt-2 border-l-2 border-border/40 pl-3 text-xs leading-5 text-secondaryText">
      <p><span className="font-bold text-primaryText">{source.senderName}</span>, {formatWhen(source.sentAt)}</p>
      <blockquote className={wrap}>{source.snippet ? `“${source.snippet}”` : 'A file without text'}</blockquote>
      <button type="button" className={`mt-1 ${smallButton}`} aria-label={`Open the message by ${source.senderName}, ${formatWhen(source.sentAt)}`} onClick={() => openMessage(groupId, source.messageId)}>Open message</button>
    </div>
  );
}

function Section({ title, items, empty, note, children }) {
  return (
    <section aria-label={title}>
      <h3 className="section-label">{title} ({items.length})</h3>
      {items.length ? <ul className="mt-2 space-y-2">{items.map(children)}</ul> : <p className="mt-2 text-sm text-secondaryText">{empty}</p>}
      {note && <p className="mt-2 text-xs font-bold text-warning">{note}</p>}
    </section>
  );
}

const itemStyle = 'border border-border/40 bg-[#11161f] px-3 py-2';

// One thing the AI found. Its text is shown as plain text only.
function Found({ groupId, item, line }) {
  return (
    <li className={itemStyle}>
      {line && <p className="text-xs font-bold text-groupBlue [overflow-wrap:anywhere]">{line}</p>}
      {item.unconfirmed && (
        <p className="mb-1 flex items-center gap-1 text-xs font-bold text-warning"><TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> Not confirmed: there is no recorded decision about this</p>
      )}
      <p className={`text-sm leading-6 text-primaryText ${wrap}`}>{item.text}</p>
      {item.sources.map((source) => <Source key={source.messageId} groupId={groupId} source={source} />)}
    </li>
  );
}

function Decision({ groupId, decision }) {
  const { change, statement, replaces, withdrawnBy, withdrawnAt, withdrawReason, source } = decision;
  return (
    <li className={itemStyle}>
      <p className="text-xs font-bold text-groupBlue">{DECISION_LABELS[change]}</p>
      <p className={`text-sm leading-6 text-primaryText ${wrap}`}>{statement}</p>
      <div className={`text-xs leading-5 text-secondaryText ${wrap}`}>
        <p>{confirmedLine(decision)}, {formatWhen(decision.confirmedAt)}</p>
        {replaces && <p>Before: “{replaces.statement}”</p>}
        {change === 'withdrawn' && <p>Withdrawn by {withdrawnBy?.name || 'an unknown person'}, {formatWhen(withdrawnAt)}. {withdrawReason ? `Reason: ${withdrawReason}` : 'No reason given.'}</p>}
      </div>
      {source && <Source groupId={groupId} source={source} />}
    </li>
  );
}

function Result({ groupId, result }) {
  const { decisions, decisionsNotShown, mentions, mentionsNotShown, messages, nothingNew, range, summary } = result;
  const notes = summary.status === 'ready' ? coverageNotes(summary) : [];
  return (
    <div className="space-y-5">
      <p className="text-xs text-secondaryText">
        {range.from ? `From ${formatWhen(range.from)} to ${formatWhen(range.to)}` : `Everything until ${formatWhen(range.to)}`}: {messages.fromOthers.toLocaleString('en')} {messages.fromOthers === 1 ? 'message' : 'messages'} from others
      </p>
      {summary.status === 'missing' && (
        <div className="border-2 border-warning px-3 py-2 text-sm text-primaryText">
          <p className="font-bold text-warning">There is no summary this time</p>
          <p className="mt-1">{summary.message}</p>
          <p className="mt-1 text-xs text-secondaryText">Decisions and mentions come from the group’s records, so they are here anyway.</p>
        </div>
      )}
      {nothingNew ? (
        <p className="border-2 border-dashed border-border px-4 py-6 text-center text-sm font-bold text-primaryText">Nothing new. Nobody else wrote anything in this time, and no decision changed.</p>
      ) : (
        <>
          <Section title="Decisions" items={decisions} empty="No decision was made, replaced or withdrawn." note={notShown(decisionsNotShown, 'decision')}>
            {(decision) => <Decision key={decision.id} groupId={groupId} decision={decision} />}
          </Section>
          <Section title="Mentions of you" items={mentions} empty="Nobody mentioned you." note={notShown(mentionsNotShown, 'mention')}>
            {(source) => <li key={source.messageId} className={itemStyle}><Source groupId={groupId} source={source} /></li>}
          </Section>
          {summary.status === 'nothing_new' && <p className="text-sm text-secondaryText">Nobody else wrote a message in this time, so there is nothing to summarize.</p>}
          {summary.status === 'ready' && (
            <div className="space-y-5 border-t-2 border-aiPurple pt-4">
              <div className="text-xs leading-5 text-secondaryText">
                <p className="font-bold text-primaryText">AI wrote the summary below and can make mistakes. Check the original words before you rely on it.</p>
                {notes.map((note) => <p key={note} className="font-bold text-warning">{note}</p>)}
              </div>
              <Section title="Tasks" items={summary.tasks} empty="No tasks found.">
                {(task, index) => <Found key={index} groupId={groupId} item={task} line={taskLine(task)} />}
              </Section>
              <Section title="Open questions" items={summary.questions} empty="No open questions found.">
                {(question, index) => <Found key={index} groupId={groupId} item={question} />}
              </Section>
              <Section title="Other points" items={summary.points} empty="Nothing else found.">
                {(point, index) => <Found key={index} groupId={groupId} item={point} />}
              </Section>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// Opened by the person, and it asks the server only after the button is pressed: every summary costs an AI request.
function CatchUpPanel({ groupId, catchUp, aiEnabled, onClose }) {
  const { readState, result, error, loading, start } = catchUp;
  const { intro, choices } = catchUpChoices(readState);
  // By name, not position: the choices change when the read state comes in late.
  const [chosenLabel, setChosenLabel] = useState(null);
  const chosen = choices.find(({ label }) => label === chosenLabel) || choices[0];
  const resultRef = useRef(null);
  const wasLoadingRef = useRef(false);

  // The answer comes after a wait, so someone using the keyboard or a screen reader is taken to it.
  useEffect(() => {
    if (wasLoadingRef.current && !loading) resultRef.current?.focus();
    wasLoadingRef.current = loading;
  }, [loading]);

  return (
    <Modal isOpen onClose={onClose} title="What did I miss?" subtitle={<span className="flex items-center gap-2"><Lock className="h-4 w-4 shrink-0" aria-hidden="true" /> Only you can see this</span>}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void start(chosen.range);
        }}
      >
        <p className="text-sm text-primaryText">{intro}</p>
        <fieldset className="mt-3 flex flex-wrap gap-x-5">
          <legend className="sr-only">From when?</legend>
          {choices.map((choice) => (
            <label key={choice.label} className="flex min-h-9 items-center gap-2 text-sm text-primaryText">
              <input type="radio" name="catch-up-range" checked={choice === chosen} onChange={() => setChosenLabel(choice.label)} /> {choice.label}
            </label>
          ))}
        </fieldset>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <button type="submit" className="brutal-button bg-groupBlue tracking-[0.1em]" aria-disabled={loading}>{loading ? 'Working...' : 'Show what I missed'}</button>
          <p className="text-xs text-secondaryText">{aiEnabled === false ? 'Your company has turned AI off, so you get decisions and mentions without a summary.' : 'This can use one of your AI questions.'}</p>
        </div>
      </form>
      {(loading || error || result) && (
        <div ref={resultRef} tabIndex={-1} aria-label="What you missed" role="region" className="mt-5 border-t-2 border-border pt-4 outline-none">
          {loading && <LoadingSpinner label="Reading the messages" />}
          {error && <p role="alert" className="flex items-center gap-2 border-2 border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-400"><AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" /> {error}</p>}
          {result && <Result groupId={groupId} result={result} />}
        </div>
      )}
    </Modal>
  );
}

export default CatchUpPanel;
