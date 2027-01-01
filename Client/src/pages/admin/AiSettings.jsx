import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import orgApi from '../../api/org.api.js';

const errorMessage = (error, fallback) => error.response?.data?.message || error.message || fallback;

// Says only what the code does. Change it together with what the AI service sends (graph.py, apps.py, message_index.py, rag_store.py, workspace_prompt.py).
const SENT = [
  {
    to: 'Groq, to write answers',
    items: [
      'When someone asks @AI: the question, the group\'s name and AI settings, the group\'s most recent messages, and the parts of its older messages and files that fit the question. Messages go with the sender\'s name, group role and time.',
      'With each question: the group\'s confirmed decisions, or the ones that fit best if there are many. Each goes with the names of the person who confirmed it and the person who wrote the message, both dates, the start of that message (about 300 characters), and what it replaced. If the question is about a change, also replaced and withdrawn decisions, with the reason and the name of the person who withdrew them.',
      'With each question in a group with a GitHub repo: first the question and the start of the last 5 messages, with the sender\'s name, group role and time, to find out if an issue is needed. If so, the newest issues, 20 at most, or the ones asked for by number. They go with title, state, labels, dates and the author\'s GitHub name, and an issue asked for by number also with the start of its text.',
      'When someone asks for a summary of what they missed: the group\'s messages of that time, the newest first until the limit is reached. They go with the sender\'s name, group role and time, the names of attached files if there is no text, and a mark if the message is a confirmed decision.',
      'When someone creates a group with AI settings, or changes them: those settings.',
    ],
  },
  {
    to: 'Qdrant, to search',
    items: [
      'After each chat message: its text, with the sender\'s name, group role and time, and the start of the messages around it.',
      'After each file upload: the text of the file and its name.',
      'When someone asks @AI: the question, turned into numbers for the search.',
    ],
  },
  {
    to: 'GitHub, to read issues',
    items: [
      'Only in a group with a GitHub repo, and only when a question needs it: the name of the repo, and the number of the issue or whether open or closed ones are wanted. Never the question, a message or a member\'s name.',
      'When an admin tests the connection: the names of the repos in the company\'s list.',
    ],
  },
];

// Saved on its own, not with the form above: an old page saving a new name must not turn AI back on.
function AiSettings({ organization, onChange }) {
  const [busy, setBusy] = useState(false);
  const { aiEnabled } = organization.settings;
  const { deletionPending, deletedAt } = organization.searchData;

  // Shows by itself when the server has finished.
  useEffect(() => {
    if (!deletionPending) return undefined;
    const timer = setInterval(() => orgApi.get().then(onChange).catch(() => {}), 15_000);
    return () => clearInterval(timer);
  }, [deletionPending, onChange]);

  const run = async (work, done, failed) => {
    setBusy(true);
    try {
      const updated = await work();
      onChange(updated);
      if (updated.searchData.deletionPending) toast('The deletion is not finished yet. It is tried again until it is done.');
      else toast.success(done);
    } catch (error) {
      toast.error(errorMessage(error, failed));
    } finally {
      setBusy(false);
    }
  };

  const toggle = () => {
    if (aiEnabled && !window.confirm('Turn AI off for the whole company?\n\nNobody can ask @AI questions. Chat and files keep working. New messages and files wait until AI is turned on again.')) return;
    void run(() => orgApi.update({ settings: { aiEnabled: !aiEnabled } }), aiEnabled ? 'AI is off for the whole company.' : 'AI is on. What waited is being processed.', 'Could not change the AI setting');
  };

  const deleteSearchData = () => {
    const typed = window.prompt(`Delete all search data of ${organization.name}?\n\nThis removes everything Collix AI can search: the index of all chat messages and files, in every group. The messages and files themselves stay. They are indexed again when AI is turned on.\n\nType the workspace URL "${organization.slug}" to confirm.`);
    if (typed !== organization.slug) {
      if (typed !== null) toast.error('The workspace URL did not match; nothing was deleted.');
      return;
    }
    void run(orgApi.deleteSearchData, 'The search data is deleted.', 'Could not delete the search data');
  };

  return (
    <section className="brutal-panel space-y-4" aria-labelledby="ai-heading">
      <h2 id="ai-heading" className="section-label text-primaryText">Collix AI</h2>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-sm text-primaryText">
          AI is <strong>{aiEnabled ? 'on' : 'off'}</strong> for the whole company.
          <span className="block text-xs text-secondaryText">
            {aiEnabled ? 'Members can ask @AI questions in their groups.' : 'Chat and files keep working. New messages and files wait until AI is turned on again.'}
          </span>
        </p>
        <button type="button" className="brutal-button" disabled={busy || deletionPending} onClick={toggle}>{aiEnabled ? 'Turn AI off' : 'Turn AI on'}</button>
      </div>
      <div className="space-y-2 border-t-2 border-border pt-4 text-sm text-secondaryText">
        <h3 className="font-bold text-primaryText">What Collix AI sends to other companies</h3>
        {SENT.map(({ to, items }) => (
          <div key={to}>
            <p className="text-primaryText">To {to}</p>
            <ul className="list-disc space-y-1 pl-5 text-xs leading-5">
              {items.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </div>
        ))}
        <p className="text-xs leading-5">While AI is off, no new questions, messages or files are sent to them. What waits is sent for search when AI is turned on again. Turning AI off does not delete the search data already at Qdrant; you can delete it here while AI is off.</p>
      </div>
      {!aiEnabled && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t-2 border-border pt-4">
          <p role="status" className="max-w-md text-sm text-primaryText">
            {deletionPending ? <strong className="text-warning">The search data is not deleted yet. The server keeps trying. AI can be turned on when it has finished.</strong> : 'Delete the search data of the whole company'}
            <span className="block text-xs text-secondaryText">
              {deletedAt && !deletionPending ? `Last deleted on ${new Date(deletedAt).toLocaleString()}. ` : ''}
              Messages and files themselves stay.
            </span>
          </p>
          <button type="button" className="brutal-button border-warning text-warning" disabled={busy} onClick={deleteSearchData}>{deletionPending ? 'Try again now' : 'Delete search data'}</button>
        </div>
      )}
    </section>
  );
}

export default AiSettings;
