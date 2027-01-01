import { useCallback, useId, useState } from 'react';
import { CircleDot } from 'lucide-react';
import toast from 'react-hot-toast';
import groupsApi from '../../api/groups.api.js';
import useAuth from '../../hooks/useAuth.jsx';
import { ADMIN_ROLES } from '../../lib/orgRoles.js';
import Modal from '../shared/Modal.jsx';

// Shown only where the company has apps: the server leaves githubRepo out otherwise.
export default function GithubRepoCard({ groupId, repo, onChange }) {
  const { orgRole } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const inputId = useId();
  const close = useCallback(() => setIsOpen(false), []);

  const run = async (work, done) => {
    setBusy(true);
    try {
      onChange(await work());
      toast.success(done);
      close();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not change the GitHub repo');
    } finally {
      setBusy(false);
    }
  };

  const save = (event) => {
    event.preventDefault();
    void run(() => groupsApi.setGithubRepo(groupId, value), 'GitHub repo connected');
  };

  const remove = () => {
    if (window.confirm(`Remove ${repo} from this group? @AI can then no longer read its issues.`)) void run(() => groupsApi.removeGithubRepo(groupId), 'GitHub repo removed');
  };

  return (
    <section className="space-y-2 rounded-sm border-2 border-border bg-[#0f131b] p-3" aria-label="GitHub">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-black uppercase tracking-[0.12em] text-groupBlue">
          <CircleDot className="h-4 w-4" strokeWidth={2.25} aria-hidden="true" />
          <span>GitHub issues</span>
        </div>
        {ADMIN_ROLES.includes(orgRole) && (
          <button
            type="button"
            onClick={() => { setValue(repo || ''); setIsOpen(true); }}
            className="rounded-sm border border-border bg-background px-2 py-0.5 text-[10px] font-black uppercase tracking-[0.08em] text-primaryText hover:border-groupBlue"
          >
            {repo ? 'Change' : 'Connect'}
          </button>
        )}
      </div>
      <p className="text-xs text-primaryText [overflow-wrap:anywhere]">{repo ? <>@AI can read the issues of <strong>{repo}</strong>.</> : 'No GitHub repo is connected.'}</p>

      <Modal isOpen={isOpen} onClose={close} size="md" sectionLabel="GitHub" title="GitHub repo of this group">
        <form onSubmit={save} className="space-y-4">
          <div>
            <label htmlFor={inputId} className="text-sm font-bold text-primaryText">Repo</label>
            <input id={inputId} className="brutal-input mt-1 w-full" value={value} onChange={(event) => setValue(event.target.value)} placeholder="owner/name" autoComplete="off" spellCheck={false} maxLength={140} required disabled={busy} />
          </div>
          <p className="text-xs leading-5 text-secondaryText">
            Everyone in this group, also people who join later, can ask @AI about the issues of this repo, even if they have no access to it on GitHub. What fits a question is sent to Groq. Only a company owner or admin can change this. The repo must also be allowed in the gateway.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            {repo && <button type="button" className="brutal-button border-warning text-warning" disabled={busy} onClick={remove}>Remove</button>}
            <button type="submit" className="brutal-button" disabled={busy}>Save</button>
          </div>
        </form>
      </Modal>
    </section>
  );
}
