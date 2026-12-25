import { useState } from 'react';
import useAuth from '../../hooks/useAuth.jsx';
import { assignableRoles, ORG_ROLE_LABELS } from '../../lib/orgRoles.js';

const LOGIN_ID_PATTERN = /^[a-z0-9._-]{3,40}$/;

// Create (employee = null) or edit an employee. onSubmit receives only the changed/required fields.
function EmployeeForm({ employee = null, departments = [], onSubmit, onCancel, submitting = false }) {
  const { orgRole } = useAuth();
  const isEdit = Boolean(employee);
  const [form, setForm] = useState({
    name: employee?.name || '',
    loginId: employee?.loginId || '',
    email: employee?.email || '',
    orgRole: employee?.orgRole || 'employee',
    departmentIds: employee?.departmentIds || [],
    passwordMode: 'generate',
    tempPassword: '',
  });

  const roles = assignableRoles(orgRole);
  const set = (field) => (event) => setForm((current) => ({ ...current, [field]: event.target.value }));
  const loginIdValid = LOGIN_ID_PATTERN.test(form.loginId);

  const handleSubmit = (event) => {
    event.preventDefault();
    const payload = { name: form.name.trim(), loginId: form.loginId.trim().toLowerCase(), email: form.email.trim() || (isEdit ? null : undefined) };
    if (!isEdit || form.orgRole !== employee.orgRole) payload.orgRole = form.orgRole;
    payload.departmentIds = form.departmentIds;
    if (!isEdit && form.passwordMode === 'set') payload.tempPassword = form.tempPassword;
    onSubmit(payload);
  };

  const field = 'block space-y-1.5';
  const label = 'section-label text-primaryText';

  return (
    <form className="grid gap-4 sm:grid-cols-2" onSubmit={handleSubmit}>
      <label className={field}>
        <span className={label}>Name</span>
        <input className="brutal-input" value={form.name} onChange={set('name')} maxLength={100} required disabled={submitting} />
      </label>
      <label className={field}>
        <span className={label}>Login ID</span>
        <input
          className="brutal-input"
          value={form.loginId}
          onChange={(event) => setForm((current) => ({ ...current, loginId: event.target.value.toLowerCase() }))}
          required
          disabled={submitting}
          autoCapitalize="none"
          aria-describedby="loginId-hint"
        />
        {form.loginId && !loginIdValid && (
          <span id="loginId-hint" className="block text-xs text-warning">3-40 lowercase letters, numbers, dots, dashes or underscores</span>
        )}
      </label>
      <label className={field}>
        <span className={label}>Email (optional)</span>
        <input type="email" className="brutal-input" value={form.email} onChange={set('email')} disabled={submitting} />
      </label>
      <label className={field}>
        <span className={label}>Company role</span>
        <select className="brutal-input" value={form.orgRole} onChange={set('orgRole')} disabled={submitting}>
          {/* Keep the current role visible even if this admin could not assign it. */}
          {[...new Set([...roles, form.orgRole])].map((role) => (
            <option key={role} value={role} disabled={!roles.includes(role)}>
              {ORG_ROLE_LABELS[role]}
            </option>
          ))}
        </select>
      </label>

      {departments.length > 0 && (
        <fieldset className="space-y-2 sm:col-span-2">
          <legend className={label}>Departments</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-primaryText">
            {departments.map((department) => (
              <label key={department.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="accent-groupBlue"
                  checked={form.departmentIds.includes(department.id)}
                  onChange={() => setForm((current) => ({
                    ...current,
                    departmentIds: current.departmentIds.includes(department.id)
                      ? current.departmentIds.filter((id) => id !== department.id)
                      : [...current.departmentIds, department.id],
                  }))}
                  disabled={submitting}
                />
                {department.name}
              </label>
            ))}
          </div>
          {!isEdit && <p className="text-xs text-secondaryText">New employees always join General as well.</p>}
        </fieldset>
      )}

      {!isEdit && (
        <fieldset className="space-y-2 sm:col-span-2">
          <legend className={label}>Password</legend>
          <div className="flex flex-wrap gap-4 text-sm text-primaryText">
            {[['generate', 'Generate password'], ['set', 'Set password']].map(([value, text]) => (
              <label key={value} className="flex items-center gap-2">
                <input type="radio" name="passwordMode" value={value} checked={form.passwordMode === value} onChange={set('passwordMode')} className="accent-groupBlue" disabled={submitting} />
                {text}
              </label>
            ))}
          </div>
          {form.passwordMode === 'set' && (
            <label className={field}>
              <span className="sr-only">Temporary password</span>
              <input type="text" className="brutal-input" value={form.tempPassword} onChange={set('tempPassword')} minLength={8} required placeholder="At least 8 characters" disabled={submitting} autoComplete="off" />
            </label>
          )}
          <p className="text-xs text-secondaryText">The employee must change it when they first sign in.</p>
        </fieldset>
      )}

      <div className="flex justify-end gap-2 sm:col-span-2">
        <button type="button" className="rounded-md border-2 border-border bg-background px-4 py-2 text-sm font-bold uppercase tracking-[0.08em]" onClick={onCancel} disabled={submitting}>
          Cancel
        </button>
        <button type="submit" className="brutal-button" disabled={submitting || !loginIdValid}>
          {submitting ? 'Saving...' : isEdit ? 'Save' : 'Add employee'}
        </button>
      </div>
    </form>
  );
}

export default EmployeeForm;
