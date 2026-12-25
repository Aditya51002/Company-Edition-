import { motion } from 'framer-motion';
import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useNavigate } from 'react-router-dom';
import PageContainer from '../layouts/PageContainer.jsx';
import useAuth from '../hooks/useAuth.jsx';

const initialForm = { currentPassword: '', newPassword: '', confirmPassword: '' };

const fields = [
  ['currentPassword', 'Current password', 'current-password'],
  ['newPassword', 'New password', 'new-password'],
  ['confirmPassword', 'Confirm new password', 'new-password'],
];

function ChangePasswordPage() {
  const [form, setForm] = useState(initialForm);
  const [submitting, setSubmitting] = useState(false);
  const { changePassword, mustChangePassword, logout } = useAuth();
  const navigate = useNavigate();

  const handleChange = (event) => setForm((current) => ({ ...current, [event.target.name]: event.target.value }));

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (form.newPassword !== form.confirmPassword) {
      toast.error('Passwords do not match');
      return;
    }
    setSubmitting(true);
    try {
      await changePassword({ currentPassword: form.currentPassword, newPassword: form.newPassword });
      toast.success('Password changed');
      navigate('/groups', { replace: true });
    } catch (error) {
      toast.error(error.response?.data?.message || error.message || 'Could not change password');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PageContainer className="flex min-h-screen items-center justify-center py-12">
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18 }}
        className="w-full max-w-md rounded-md border-2 border-border bg-surface p-6 shadow-panel sm:p-8"
      >
        <p className="section-label text-warning">{mustChangePassword ? 'Action required' : 'Security'}</p>
        <h1 className="mt-4 text-2xl font-bold uppercase tracking-[0.14em] text-primaryText">Change password</h1>
        {mustChangePassword && (
          <p className="mt-3 text-sm text-secondaryText">You signed in with a temporary password. Choose a new one to continue.</p>
        )}

        <form className="mt-8 space-y-4" onSubmit={handleSubmit}>
          {fields.map(([name, label, autoComplete]) => (
            <label key={name} className="block space-y-2">
              <span className="section-label text-primaryText">{label}</span>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-secondaryText" strokeWidth={2.25} aria-hidden="true" />
                <input
                  type="password"
                  name={name}
                  value={form[name]}
                  onChange={handleChange}
                  className="brutal-input pl-11"
                  minLength={name === 'currentPassword' ? undefined : 8}
                  autoComplete={autoComplete}
                  required
                  disabled={submitting}
                />
              </div>
            </label>
          ))}
          <button type="submit" className="brutal-button w-full" disabled={submitting}>
            {submitting ? 'Saving...' : 'Change password'}
          </button>
        </form>

        <button type="button" onClick={logout} className="mt-6 text-sm font-bold uppercase tracking-[0.14em] text-secondaryText">
          Sign out instead
        </button>
      </motion.section>
    </PageContainer>
  );
}

export default ChangePasswordPage;
