import { Archive, Pencil, Plus, Users } from 'lucide-react';
import { useCallback, useState } from 'react';
import toast from 'react-hot-toast';
import departmentsApi from '../../api/departments.api.js';
import DepartmentMembersDialog from '../../components/admin/DepartmentMembersDialog.jsx';
import LoadingSpinner from '../../components/common/LoadingSpinner.jsx';
import useDepartments from '../../hooks/useDepartments.js';

const errorMessage = (error, fallback) => error.response?.data?.message || error.message || fallback;

function DepartmentsPage() {
  const { departments, loading, reload } = useDepartments();
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState(null);
  const open = departments.find((department) => department.id === openId) || null;
  const close = useCallback(() => setOpenId(null), []); // stable, so the dialog keeps focus across reloads

  const create = async (event) => {
    event.preventDefault();
    setCreating(true);
    try {
      await departmentsApi.create(name.trim());
      toast.success(`Created ${name.trim()} and its #${name.trim()} group`);
      setName('');
      reload();
    } catch (error) {
      toast.error(errorMessage(error, 'Could not create the department'));
    } finally {
      setCreating(false);
    }
  };

  const rename = async (department) => {
    const next = window.prompt(`Rename ${department.name} to:`, department.name);
    if (!next || next.trim() === department.name) return;
    try {
      await departmentsApi.rename(department.id, next.trim());
      reload();
    } catch (error) {
      toast.error(errorMessage(error, 'Could not rename'));
    }
  };

  const archive = async (department) => {
    if (!window.confirm(`Archive ${department.name}? Its #${department.name} group is archived too.`)) return;
    try {
      await departmentsApi.archive(department.id);
      toast.success('Department archived');
      reload();
    } catch (error) {
      toast.error(errorMessage(error, 'Could not archive'));
    }
  };

  const iconButton = 'rounded-sm border-2 border-border bg-background p-1.5 text-primaryText';

  return (
    <div className="space-y-4">
      <header>
        <p className="section-label">Admin</p>
        <h1 className="mt-2 text-2xl font-black uppercase tracking-[0.12em] text-primaryText">Departments</h1>
        <p className="mt-1 text-sm text-secondaryText">Each department gets a #group its members join automatically.</p>
      </header>

      <form className="flex flex-wrap gap-2" onSubmit={create}>
        <input className="brutal-input flex-1" placeholder="New department name" aria-label="New department name" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} required disabled={creating} />
        <button type="submit" className="brutal-button" disabled={creating || !name.trim()}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          Create
        </button>
      </form>

      {loading ? (
        <LoadingSpinner label="Loading departments" />
      ) : (
        <div className="overflow-x-auto rounded-md border-2 border-border">
          <table className="w-full min-w-[640px] text-left text-sm">
            <caption className="sr-only">Departments</caption>
            <thead className="bg-[#0f131b] text-xs uppercase tracking-[0.12em] text-secondaryText">
              <tr>
                {['Name', 'Members', 'Managers', 'Actions'].map((heading) => (
                  <th key={heading} scope="col" className="px-3 py-2 font-bold">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {departments.map((department) => (
                <tr key={department.id} className="border-t-2 border-border/30">
                  <th scope="row" className="px-3 py-2 font-bold text-primaryText">{department.name}</th>
                  <td className="px-3 py-2 text-secondaryText">{department.memberCount}</td>
                  <td className="px-3 py-2 text-secondaryText">{department.managers.map((manager) => manager.name).join(', ') || '—'}</td>
                  <td className="px-3 py-2">
                    <div className="flex gap-1.5">
                      <button type="button" className={iconButton} onClick={() => setOpenId(department.id)} aria-label={`Members and managers of ${department.name}`} title="Members">
                        <Users className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button type="button" className={iconButton} onClick={() => rename(department)} aria-label={`Rename ${department.name}`} title="Rename">
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button type="button" className={iconButton} onClick={() => archive(department)} aria-label={`Archive ${department.name}`} title="Archive">
                        <Archive className="h-4 w-4 text-warning" aria-hidden="true" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {!departments.length && (
                <tr>
                  <td colSpan={4} className="px-3 py-8 text-center text-secondaryText">No departments yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <DepartmentMembersDialog department={open} onClose={close} onChanged={reload} />
    </div>
  );
}

export default DepartmentsPage;
