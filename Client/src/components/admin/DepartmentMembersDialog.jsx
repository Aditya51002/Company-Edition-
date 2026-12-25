import { UserMinus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import departmentsApi from '../../api/departments.api.js';
import orgApi from '../../api/org.api.js';
import Modal from '../shared/Modal.jsx';

const errorMessage = (error, fallback) => error.response?.data?.message || error.message || fallback;

// Members (add via search, remove) and managers (checkboxes over current members) of one department.
function DepartmentMembersDialog({ department, onClose, onChanged }) {
  const [members, setMembers] = useState([]);
  const [managerIds, setManagerIds] = useState([]);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [selected, setSelected] = useState([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!department) return;
    try {
      setMembers(await departmentsApi.members(department.id));
      setManagerIds(department.managers.map((manager) => manager.id));
    } catch (error) {
      toast.error(errorMessage(error, 'Failed to load members'));
    }
  }, [department]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (query.trim().length < 2) {
      setResults([]);
      return undefined;
    }
    const timer = setTimeout(() => {
      orgApi
        .listUsers({ q: query.trim(), status: 'active', limit: 10 })
        .then(({ users }) => setResults(users.filter((user) => !members.some((member) => member.id === user.id))))
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [query, members]);

  const run = async (action, success) => {
    setBusy(true);
    try {
      await action();
      toast.success(success);
      await load();
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error, 'Update failed'));
    } finally {
      setBusy(false);
    }
  };

  const addSelected = () =>
    run(async () => {
      await departmentsApi.addMembers(department.id, selected);
      setSelected([]);
      setQuery('');
    }, 'Members added');

  const toggle = (list, setList, id) => setList(list.includes(id) ? list.filter((item) => item !== id) : [...list, id]);

  return (
    <Modal isOpen={Boolean(department)} onClose={onClose} size="lg" sectionLabel="Department" title={department?.name || ''}>
      {department && (
        <div className="space-y-6">
          <section aria-labelledby="dept-add-heading" className="space-y-2">
            <h3 id="dept-add-heading" className="section-label text-primaryText">Add employees</h3>
            <input className="brutal-input" placeholder="Search by name or login ID" aria-label="Search employees to add" value={query} onChange={(event) => setQuery(event.target.value)} />
            {results.length > 0 && (
              <ul className="max-h-40 space-y-1 overflow-y-auto scroll-panel">
                {results.map((user) => (
                  <li key={user.id}>
                    <label className="flex items-center gap-2 text-sm text-primaryText">
                      <input type="checkbox" className="accent-groupBlue" checked={selected.includes(user.id)} onChange={() => toggle(selected, setSelected, user.id)} />
                      {user.name} <span className="text-secondaryText">@{user.loginId}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            <button type="button" className="brutal-button" disabled={busy || !selected.length} onClick={addSelected}>
              Add {selected.length || ''} selected
            </button>
          </section>

          <section aria-labelledby="dept-members-heading" className="space-y-2">
            <h3 id="dept-members-heading" className="section-label text-primaryText">Members ({members.length})</h3>
            <ul className="max-h-64 space-y-1 overflow-y-auto scroll-panel">
              {members.map((member) => (
                <li key={member.id} className="flex items-center justify-between gap-3 rounded-sm border-2 border-border/40 px-2 py-1.5">
                  <span className="min-w-0 truncate text-sm text-primaryText">
                    {member.name} <span className="text-secondaryText">@{member.loginId}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    <label className="flex items-center gap-1.5 text-xs uppercase tracking-[0.12em] text-secondaryText">
                      <input type="checkbox" className="accent-groupBlue" checked={managerIds.includes(member.id)} onChange={() => toggle(managerIds, setManagerIds, member.id)} disabled={busy} />
                      Manager
                    </label>
                    <button
                      type="button"
                      className="rounded-sm border-2 border-border bg-background p-1"
                      onClick={() => run(() => departmentsApi.removeMembers(department.id, [member.id]), 'Member removed')}
                      disabled={busy}
                      aria-label={`Remove ${member.name} from ${department.name}`}
                    >
                      <UserMinus className="h-4 w-4 text-warning" aria-hidden="true" />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <button type="button" className="brutal-button" disabled={busy} onClick={() => run(() => departmentsApi.setManagers(department.id, managerIds), 'Managers saved')}>
              Save managers
            </button>
            <p className="text-xs text-secondaryText">Managers can create groups for this department and change its members. Only company admins choose managers.</p>
          </section>
        </div>
      )}
    </Modal>
  );
}

export default DepartmentMembersDialog;
