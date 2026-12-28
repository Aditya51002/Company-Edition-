import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import orgApi from '../../api/org.api.js';

const errorMessage = (error, fallback) => error.response?.data?.message || error.message || fallback;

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
