import { FileUp, KeyRound, Pencil, Plus, Power, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import orgApi from '../../api/org.api.js';
import EmployeeForm from '../../components/admin/EmployeeForm.jsx';
import ImportEmployeesDialog from '../../components/admin/ImportEmployeesDialog.jsx';
import TempPasswordDialog from '../../components/admin/TempPasswordDialog.jsx';
import LoadingSpinner from '../../components/common/LoadingSpinner.jsx';
import Modal from '../../components/shared/Modal.jsx';
import useAuth from '../../hooks/useAuth.jsx';
import useDepartments from '../../hooks/useDepartments.js';
import { canManage, ORG_ROLE_LABELS } from '../../lib/orgRoles.js';

const errorMessage = (error, fallback) => error.response?.data?.message || error.message || fallback;

function formatDate(value) {
  return value ? new Date(value).toLocaleString() : 'Never';
}

function EmployeesPage() {
  const { user } = useAuth();
  const { departments } = useDepartments();
  const departmentName = (id) => departments.find((department) => department.id === id)?.name;
  const [filters, setFilters] = useState({ q: '', role: '', status: '', departmentId: '' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ users: [], pagination: { totalPages: 1, total: 0 } });
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // null = closed, {} = create, employee = edit
  const [saving, setSaving] = useState(false);
  const [credentials, setCredentials] = useState(null);
  const [importOpen, setImportOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await orgApi.listUsers({ ...filters, page }));
    } catch (error) {
      toast.error(errorMessage(error, 'Failed to load employees'));
    } finally {
      setLoading(false);
    }
  }, [filters, page]);

  useEffect(() => {
    load();
  }, [load]);

  const setFilter = (field) => (event) => {
    setPage(1);
    setFilters((current) => ({ ...current, [field]: event.target.value }));
  };

  const handleSave = async (payload) => {
    setSaving(true);
    try {
      if (editing?.id) {
        await orgApi.updateUser(editing.id, payload);
        toast.success('Employee updated');
      } else {
        const result = await orgApi.createUser(payload);
        setCredentials({ name: result.user.name, loginId: result.user.loginId, temporaryPassword: result.temporaryPassword });
      }
      setEditing(null);
      load();
    } catch (error) {
      toast.error(errorMessage(error, 'Could not save the employee'));
    } finally {
      setSaving(false);
    }
  };

  const resetPassword = async (employee) => {
    if (!window.confirm(`Reset the password for ${employee.name}? They will be signed out everywhere.`)) return;
    try {
      const result = await orgApi.resetPassword(employee.id);
      setCredentials({ name: employee.name, loginId: employee.loginId, temporaryPassword: result.temporaryPassword });
    } catch (error) {
      toast.error(errorMessage(error, 'Could not reset the password'));
    }
  };

  const toggleActive = async (employee) => {
    const deactivating = employee.accountStatus === 'active';
    if (deactivating && !window.confirm(`Deactivate ${employee.name}? They are signed out at once and their groups move to a group admin or to you.`)) return;
    try {
      await (deactivating ? orgApi.deactivate(employee.id) : orgApi.reactivate(employee.id));
      toast.success(deactivating ? 'Employee deactivated' : 'Employee reactivated');
      load();
    } catch (error) {
      toast.error(errorMessage(error, 'Could not update the account'));
    }
  };

  const { users, pagination } = data;
  const iconButton = 'rounded-sm border-2 border-border bg-background p-1.5 text-primaryText disabled:cursor-not-allowed disabled:opacity-30';

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="section-label">Admin</p>
          <h1 className="mt-2 text-2xl font-black uppercase tracking-[0.12em] text-primaryText">Employees</h1>
          <p className="mt-1 text-sm text-secondaryText">{pagination.total} accounts</p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="brutal-button" onClick={() => setImportOpen(true)}>
            <FileUp className="h-4 w-4" aria-hidden="true" />
            Import CSV
          </button>
          <button type="button" className="brutal-button" onClick={() => setEditing({})}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add employee
          </button>
        </div>
      </header>

      <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto_auto]">
        <input className="brutal-input" placeholder="Search name, login ID or email" aria-label="Search employees" value={filters.q} onChange={setFilter('q')} />
        <select className="brutal-input" aria-label="Filter by role" value={filters.role} onChange={setFilter('role')}>
          <option value="">All roles</option>
          {Object.entries(ORG_ROLE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <select className="brutal-input" aria-label="Filter by status" value={filters.status} onChange={setFilter('status')}>
          <option value="">Any status</option>
          <option value="active">Active</option>
          <option value="deactivated">Deactivated</option>
        </select>
        <select className="brutal-input" aria-label="Filter by department" value={filters.departmentId} onChange={setFilter('departmentId')}>
          <option value="">All departments</option>
          {departments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}
        </select>
      </div>

      {loading ? (
        <LoadingSpinner label="Loading employees" />
      ) : (
        <div className="overflow-x-auto rounded-md border-2 border-border">
          <table className="w-full min-w-[860px] text-left text-sm">
            <caption className="sr-only">Employees</caption>
            <thead className="bg-[#0f131b] text-xs uppercase tracking-[0.12em] text-secondaryText">
              <tr>
                {['Name', 'Login ID', 'Email', 'Role', 'Departments', 'Status', 'Last login', 'Actions'].map((heading) => (
                  <th key={heading} scope="col" className="px-3 py-2 font-bold">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {users.map((employee) => {
                const manageable = canManage(user, employee);
                const active = employee.accountStatus === 'active';
                return (
                  <tr key={employee.id} className="border-t-2 border-border/30">
                    <th scope="row" className="px-3 py-2 font-bold text-primaryText">{employee.name}</th>
                    <td className="px-3 py-2 font-mono text-secondaryText">{employee.loginId}</td>
                    <td className="px-3 py-2 text-secondaryText">{employee.email || '—'}</td>
                    <td className="px-3 py-2 text-primaryText">{ORG_ROLE_LABELS[employee.orgRole]}</td>
                    <td className="px-3 py-2 text-secondaryText">{(employee.departmentIds || []).map(departmentName).filter(Boolean).join(', ') || '—'}</td>
                    <td className={`px-3 py-2 font-bold uppercase text-xs ${active ? 'text-presenceGreen' : 'text-warning'}`}>{employee.accountStatus}</td>
                    <td className="px-3 py-2 text-secondaryText">{formatDate(employee.lastLoginAt)}</td>
                    <td className="px-3 py-2">
                      <div className="flex gap-1.5">
                        <button type="button" className={iconButton} disabled={!manageable} onClick={() => setEditing(employee)} aria-label={`Edit ${employee.name}`} title="Edit">
                          <Pencil className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button type="button" className={iconButton} disabled={!manageable} onClick={() => resetPassword(employee)} aria-label={`Reset password for ${employee.name}`} title="Reset password">
                          <KeyRound className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className={iconButton}
                          disabled={!manageable}
                          onClick={() => toggleActive(employee)}
                          aria-label={`${active ? 'Deactivate' : 'Reactivate'} ${employee.name}`}
                          title={active ? 'Deactivate' : 'Reactivate'}
                        >
                          {active ? <Power className="h-4 w-4 text-warning" aria-hidden="true" /> : <RefreshCw className="h-4 w-4 text-presenceGreen" aria-hidden="true" />}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!users.length && (
                <tr>
                  <td colSpan={8} className="px-3 py-8 text-center text-sm text-secondaryText">No employees match these filters.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <nav className="flex items-center justify-end gap-2" aria-label="Pagination">
        <button type="button" className="brutal-button px-3 py-1.5" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
        <span className="text-sm text-secondaryText">Page {page} of {pagination.totalPages}</span>
        <button type="button" className="brutal-button px-3 py-1.5" disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)}>Next</button>
      </nav>

      <Modal
        isOpen={Boolean(editing)}
        onClose={() => setEditing(null)}
        size="lg"
        sectionLabel="Employees"
        title={editing?.id ? `Edit ${editing.name}` : 'Add employee'}
      >
        {editing && (
          <EmployeeForm key={editing.id || 'new'} employee={editing.id ? editing : null} departments={departments} onSubmit={handleSave} onCancel={() => setEditing(null)} submitting={saving} />
        )}
      </Modal>

      <TempPasswordDialog credentials={credentials} onClose={() => setCredentials(null)} />
      <ImportEmployeesDialog isOpen={importOpen} onClose={() => setImportOpen(false)} onImported={load} />
    </div>
  );
}

export default EmployeesPage;
