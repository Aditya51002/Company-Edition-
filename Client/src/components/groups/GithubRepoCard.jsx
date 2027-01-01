import { useCallback, useId, useState } from 'react';
import { CircleDot } from 'lucide-react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import groupsApi from '../../api/groups.api.js';
import orgApi from '../../api/org.api.js';
import useAuth from '../../hooks/useAuth.jsx';
import { ADMIN_ROLES } from '../../lib/orgRoles.js';
import Modal from '../shared/Modal.jsx';

const INACTIVE = {
  not_connected: 'GitHub is not connected',
  not_listed: 'this repo is no longer in the list of the company',
};
const errorMessage = (error, fallback) => error.response?.data?.message || fallback;

// Shown only where apps are set up: the server leaves githubRepo out otherwise.
export default function GithubRepoCard({ groupId, repo, status, onChange }) {
  const { orgRole } = useAuth();
  const isAdmin = ADMIN_ROLES.includes(orgRole);
  const [isOpen, setIsOpen] = useState(false);
  const [choice, setChoice] = useState(null); // the company's repos, or why they cannot be shown
  const [busy, setBusy] = useState(false);
  const selectId = useId();
  const close = useCallback(() => setIsOpen(false), []);

  const open = async () => {
    setChoice(null);
    setIsOpen(true);
    try {
      const { connection } = await orgApi.github.get();
      setChoice({ repos: connection?.status === 'connected' ? connection.repos : [] });
    } catch (error) {
      setChoice({ repos: [], error: errorMessage(error, 'The repos of your company could not be loaded.') });
    }
  };

  const run = async (work, done) => {
    setBusy(true);
    try {
      onChange(await work());
      toast.success(done);
      close();
    } catch (error) {
      toast.error(errorMessage(error, 'Could not change the GitHub repo'));
    } finally {
      setBusy(false);
    }
  };

  const save = (event) => {
    event.preventDefault();
    const chosen = new FormData(event.currentTarget).get('repo');
    void run(async () => ({ githubRepo: await groupsApi.setGithubRepo(groupId, chosen), githubStatus: 'active' }), 'GitHub repo connected');
  };

  const remove = () => {
    if (window.confirm(`Remove ${repo} from this group? @AI can then no longer read its issues.`)) void run(async () => ({ githubRepo: await groupsApi.removeGithubRepo(groupId), githubStatus: undefined }), 'GitHub repo removed');
  };

  const current = choice?.repos.find((name) => name === repo?.toLowerCase()) || '';

  return (
    <section className="space-y-2 rounded-sm border-2 border-border bg-[#0f131b] p-3" aria-label="GitHub">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-black uppercase tracking-[0.12em] text-groupBlue">
          <CircleDot className="h-4 w-4" strokeWidth={2.25} aria-hidden="true" />
          <span>GitHub issues</span>
        </div>
        {isAdmin && (
          <button
            type="button"
            onClick={open}
            className="rounded-sm border border-border bg-background px-2 py-0.5 text-[10px] font-black uppercase tracking-[0.08em] text-primaryText hover:border-groupBlue"
          >
            {repo ? 'Change' : 'Connect'}
          </button>
        )}
      </div>
      {repo && INACTIVE[status] ? (
        <p className="text-xs text-warning [overflow-wrap:anywhere]">
          <strong>{repo}</strong> is not active: {INACTIVE[status]}. {isAdmin ? <Link to="/admin/integrations" className="font-bold underline">Open Integrations</Link> : 'A company owner or admin can change that.'}
        </p>
      ) : (
        <p className="text-xs text-primaryText [overflow-wrap:anywhere]">{repo ? <>@AI can read the issues of <strong>{repo}</strong>.</> : 'No GitHub repo is connected.'}</p>
      )}

      <Modal isOpen={isOpen} onClose={close} size="md" sectionLabel="GitHub" title="GitHub repo of this group">
        {!choice && <p role="status" className="text-sm text-secondaryText">Loading the repos of your company...</p>}
        {choice && (
          <form onSubmit={save} className="space-y-4">
            {choice.repos.length > 0 ? (
              <>
                <div>
                  <label htmlFor={selectId} className="text-sm font-bold text-primaryText">Repo</label>
                  <select id={selectId} name="repo" className="brutal-input mt-1" defaultValue={current} required autoFocus disabled={busy}>
                    <option value="" disabled>Choose a repo</option>
                    {choice.repos.map((name) => <option key={name} value={name}>{name}</option>)}
                  </select>
                </div>
                <p className="text-xs leading-5 text-secondaryText">
                  Everyone in this group, also people who join later, can ask @AI about the issues of this repo, even if they have no access to it on GitHub. What fits a question is sent to Groq. Only a company owner or admin can change this.
                </p>
              </>
            ) : (
              <p role={choice.error ? 'alert' : 'status'} className="text-sm text-primaryText">{choice.error || 'GitHub is not connected for your company.'}</p>
            )}
            <p className="text-xs text-secondaryText">The list comes from <Link to="/admin/integrations" className="font-bold text-primaryText underline">Integrations</Link> in the admin console.</p>
            <div className="flex flex-wrap justify-end gap-2">
              {repo && <button type="button" className="brutal-button border-warning text-warning" disabled={busy} onClick={remove}>Remove</button>}
              {choice.repos.length > 0 && <button type="submit" className="brutal-button" disabled={busy}>Save</button>}
            </div>
          </form>
        )}
      </Modal>
    </section>
  );
}
