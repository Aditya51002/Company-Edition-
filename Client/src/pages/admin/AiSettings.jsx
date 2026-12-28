import { useState } from 'react';
import toast from 'react-hot-toast';
import orgApi from '../../api/org.api.js';

const errorMessage = (error, fallback) => error.response?.data?.message || error.message || fallback;

// Saved on its own, not with the form above: an old page saving a new name must not turn AI back on.
function AiSettings({ organization, onChange }) {
  const [busy, setBusy] = useState(false);
  const { aiEnabled } = organization.settings;

  const run = async (work, done, failed) => {
    setBusy(true);
    try {
      onChange(await work());
      toast.success(done);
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
        <button type="button" className="brutal-button" disabled={busy} onClick={toggle}>{aiEnabled ? 'Turn AI off' : 'Turn AI on'}</button>
      </div>
    </section>
  );
}

export default AiSettings;
