import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import orgApi from '../../api/org.api.js';
import LoadingSpinner from '../../components/common/LoadingSpinner.jsx';
import useAuth from '../../hooks/useAuth.jsx';
import AiSettings from './AiSettings.jsx';

const errorMessage = (error, fallback) => error.response?.data?.message || error.message || fallback;

function OrgSettingsPage() {
  const { user, orgRole, logout } = useAuth();
  const [form, setForm] = useState(null);
  const [organization, setOrganization] = useState(null);
  const [saving, setSaving] = useState(false);
  const [candidates, setCandidates] = useState([]);
  const [newOwnerId, setNewOwnerId] = useState('');
  const isOwner = orgRole === 'org_owner';

  useEffect(() => {
    orgApi
      .get()
      .then((loaded) => {
        setOrganization(loaded);
        setForm({ name: loaded.name, slug: loaded.slug, allowEmployeeGroupCreation: loaded.settings.allowEmployeeGroupCreation });
      })
      .catch((error) => toast.error(errorMessage(error, 'Failed to load company settings')));
    if (isOwner) {
      // shortcut: first 100 active users only; add search here if companies get larger
      orgApi
        .listUsers({ status: 'active', limit: 100 })
        .then(({ users }) => setCandidates(users.filter((candidate) => candidate.id !== user?.id)))
        .catch(() => setCandidates([]));
    }
  }, [isOwner, user?.id]);

  if (!form) return <LoadingSpinner label="Loading settings" />;

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      await orgApi.update({ name: form.name.trim(), settings: { allowEmployeeGroupCreation: form.allowEmployeeGroupCreation } });
      toast.success('Settings saved. Everyone sees the new name the next time the app loads.');
    } catch (error) {
      toast.error(errorMessage(error, 'Could not save settings'));
    } finally {
      setSaving(false);
    }
  };

  const transfer = async () => {
    const target = candidates.find((candidate) => candidate.id === newOwnerId);
    if (!target) return;
    const typed = window.prompt(`Make ${target.name} the owner of ${form.name}? You will become an admin and be signed out.\n\nType the workspace URL "${form.slug}" to confirm.`);
    if (typed !== form.slug) {
      if (typed !== null) toast.error('The workspace URL did not match; nothing changed.');
      return;
    }
    try {
      await orgApi.transferOwnership(target.id);
      toast.success('Ownership transferred. Please sign in again.');
      await logout();
    } catch (error) {
      toast.error(errorMessage(error, 'Could not transfer ownership'));
    }
  };

  return (
    <div className="max-w-2xl space-y-6">
      <header>
        <p className="section-label">Admin</p>
        <h1 className="mt-2 text-2xl font-black uppercase tracking-[0.12em] text-primaryText">Company settings</h1>
      </header>

      <form className="brutal-panel space-y-4" onSubmit={save}>
        <label className="block space-y-1.5">
          <span className="section-label text-primaryText">Company name</span>
          <input className="brutal-input" value={form.name} maxLength={100} required onChange={(event) => setForm({ ...form, name: event.target.value })} disabled={saving} />
        </label>
        <p className="text-sm text-secondaryText">
          Workspace URL: <span className="font-mono text-primaryText">{form.slug}</span>
        </p>
        <label className="flex items-start gap-3 text-sm text-primaryText">
          <input
            type="checkbox"
            className="mt-1 accent-groupBlue"
            checked={form.allowEmployeeGroupCreation}
            onChange={(event) => setForm({ ...form, allowEmployeeGroupCreation: event.target.checked })}
            disabled={saving}
          />
          <span>
            Employees can create groups
            <span className="block text-xs text-secondaryText">Admins and department managers can always create groups.</span>
          </span>
        </label>
        <div className="flex justify-end">
          <button type="submit" className="brutal-button" disabled={saving}>{saving ? 'Saving...' : 'Save'}</button>
        </div>
      </form>

      <AiSettings organization={organization} onChange={setOrganization} />

      {isOwner && (
        <section className="brutal-panel space-y-3 border-warning" aria-labelledby="transfer-heading">
          <h2 id="transfer-heading" className="section-label text-warning">Transfer ownership</h2>
          <p className="text-sm text-secondaryText">The new owner gets full control. You become an admin. You will both be signed out.</p>
          <div className="flex flex-wrap gap-2">
            <select className="brutal-input flex-1" aria-label="New owner" value={newOwnerId} onChange={(event) => setNewOwnerId(event.target.value)}>
              <option value="">Choose an employee…</option>
              {candidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>{candidate.name} (@{candidate.loginId})</option>
              ))}
            </select>
            <button type="button" className="brutal-button" disabled={!newOwnerId} onClick={transfer}>Transfer</button>
          </div>
        </section>
      )}
    </div>
  );
}

export default OrgSettingsPage;
