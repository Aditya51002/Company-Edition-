import { Building2, Lock, Plus, Users } from 'lucide-react';
import { useState } from 'react';
import toast from 'react-hot-toast';
import groupsApi from '../../api/groups.api.js';
import useAuth from '../../hooks/useAuth.jsx';
import useDepartments from '../../hooks/useDepartments.js';
import { ADMIN_ROLES } from '../../lib/orgRoles.js';
import AIConfigStep from './AIConfigStep.jsx';

const VISIBILITY_OPTIONS = [
  { value: 'private', label: 'Private', description: 'Only people you add can join.', icon: Lock, iconClass: 'text-groupBlue' },
  { value: 'department', label: 'Department', description: 'Members of one department can find and join.', icon: Users, iconClass: 'text-warning' },
  { value: 'org', label: 'Company-wide', description: 'Anyone in your company can find and join.', icon: Building2, iconClass: 'text-presenceGreen' },
];

function CreateGroupForm({ onGroupCreated, onCancel }) {
  const [groupName, setGroupName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState('private');
  const [departmentId, setDepartmentId] = useState('');
  const { user, orgRole } = useAuth();
  const { departments } = useDepartments();
  // Mirrors the server: admins pick any department, managers the ones they manage, employees their own.
  const allowedDepartments = departments.filter((department) => {
    if (ADMIN_ROLES.includes(orgRole)) return true;
    if (orgRole === 'dept_manager') return department.managers.some((manager) => manager.id === user?.id);
    return (user?.departmentIds || []).includes(department.id);
  });
  const [aiConfig, setAiConfig] = useState({
    workspaceDomain: 'general',
    persona: 'mentor',
    responseStyle: 'balanced',
    defaultMode: 'hybrid',
    creativity: 'medium',
    additionalInstructions: '',
    capabilities: { documentQA: true, brainstorming: true },
  });
  const [submitting, setSubmitting] = useState(false);

  const handleCreateGroup = async () => {
    const trimmedName = groupName.trim();

    if (!trimmedName) {
      toast.error('Enter a group name.');
      return;
    }
    if (visibility === 'department' && !departmentId) {
      toast.error('Choose a department.');
      return;
    }

    setSubmitting(true);
    try {
      const group = await groupsApi.create({
        name: trimmedName,
        description: description.trim(),
        visibility,
        departmentId: visibility === 'department' ? departmentId : undefined,
        aiConfiguration: aiConfig,
      });
      toast.success(`Created group: ${group.name || trimmedName}`);
      setGroupName('');
      setDescription('');
      setVisibility('private');
      onGroupCreated?.(group);
    } catch (error) {
      console.error('Group creation error:', error);
      const message = error.response?.data?.message || error.message || 'Failed to create group';
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Plus className="h-5 w-5 text-groupBlue" strokeWidth={2.25} />
        <div>
          <p className="section-label text-groupBlue">Create Group</p>
          <h3 className="mt-1 text-sm font-bold uppercase tracking-[0.08em] text-primaryText">Start a new group</h3>
        </div>
      </div>

      <p className="text-sm leading-6 text-secondaryText">
        Enter details to create a collaboration space. You will automatically be set as the group owner.
      </p>

      <div className="grid gap-3">
        <div>
          <label className="block text-xs font-bold uppercase tracking-[0.12em] text-secondaryText mb-1">
            Group Name
          </label>
          <input
            type="text"
            className="brutal-input w-full"
            placeholder="e.g. Frontend Engineering"
            value={groupName}
            onChange={(event) => setGroupName(event.target.value)}
            disabled={submitting}
          />
        </div>

        <div>
          <label className="block text-xs font-bold uppercase tracking-[0.12em] text-secondaryText mb-1">
            Description
          </label>
          <input
            type="text"
            className="brutal-input w-full"
            placeholder="Short description (optional)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={submitting}
          />
        </div>

        <div className="mt-2 space-y-2">
          <label className="block text-xs font-bold uppercase tracking-[0.12em] text-secondaryText">
            Visibility
          </label>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Visibility">
            {VISIBILITY_OPTIONS.map(({ value, label, description, icon: Icon, iconClass }) => {
              const disabled = value === 'department' && !allowedDepartments.length;
              return (
              <label
                key={value}
                className={`flex items-start gap-3 rounded-sm border-2 p-3 transition-colors ${
                  disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
                } ${visibility === value ? 'border-groupBlue bg-[#0f131b]' : 'border-border bg-background'}`}
              >
                <input
                  type="radio"
                  name="visibility"
                  value={value}
                  checked={visibility === value}
                  onChange={() => setVisibility(value)}
                  className="mt-0.5 accent-groupBlue"
                  disabled={submitting || disabled}
                />
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 font-bold uppercase text-xs text-primaryText">
                    <Icon className={`h-3.5 w-3.5 ${iconClass}`} aria-hidden="true" />
                    <span>{label}</span>
                  </div>
                  <p className="text-[11px] leading-4 text-secondaryText">{description}</p>
                </div>
              </label>
              );
            })}
          </div>
        </div>

        {visibility === 'department' && (
          <label className="block space-y-1">
            <span className="block text-xs font-bold uppercase tracking-[0.12em] text-secondaryText">Department</span>
            <select className="brutal-input w-full" value={departmentId} onChange={(event) => setDepartmentId(event.target.value)} disabled={submitting} required>
              <option value="">Choose a department…</option>
              {allowedDepartments.map((department) => (
                <option key={department.id} value={department.id}>{department.name}</option>
              ))}
            </select>
          </label>
        )}

        <AIConfigStep value={aiConfig} onChange={setAiConfig} disabled={submitting} />
      </div>

      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          type="button"
          className="rounded-md border-2 border-border bg-background px-4 py-2 text-sm font-bold uppercase tracking-[0.08em]"
          onClick={onCancel}
          disabled={submitting}
        >
          Cancel
        </button>
        <button
          type="button"
          className="brutal-button"
          onClick={handleCreateGroup}
          disabled={submitting}
        >
          {submitting ? 'Creating...' : 'Create'}
        </button>
      </div>
    </div>
  );
}

export default CreateGroupForm;
