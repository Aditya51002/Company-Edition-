import { motion } from 'framer-motion';
import { ArrowRight } from 'lucide-react';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { Link } from 'react-router-dom';
import PageContainer from '../layouts/PageContainer.jsx';
import useAuth from '../hooks/useAuth.jsx';

const SLUG_PATTERN = /^[a-z0-9-]{3,40}$/;
const LOGIN_ID_PATTERN = /^[a-z0-9._-]{3,40}$/;

function slugify(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

const initialForm = {
  companyName: '',
  slug: '',
  ownerName: '',
  loginId: '',
  email: '',
  password: '',
  confirmPassword: '',
};

function Field({ label, hint, hintTone = 'text-secondaryText', ...inputProps }) {
  const hintId = hint ? `${inputProps.name}-hint` : undefined;
  return (
    <label className="block space-y-2">
      <span className="section-label text-primaryText">{label}</span>
      <input className="brutal-input" aria-describedby={hintId} {...inputProps} />
      {hint && (
        <span id={hintId} className={`block text-xs ${hintTone}`}>
          {hint}
        </span>
      )}
    </label>
  );
}

function CompanySignupPage() {
  const [form, setForm] = useState(initialForm);
  const [slugEdited, setSlugEdited] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const { signupCompany } = useAuth();

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((current) => {
      const next = { ...current, [name]: value };
      if (name === 'companyName' && !slugEdited) next.slug = slugify(value);
      if (name === 'slug') next.slug = value.toLowerCase();
      if (name === 'loginId') next.loginId = value.toLowerCase();
      return next;
    });
    if (name === 'slug') setSlugEdited(true);
  };

  const slugValid = SLUG_PATTERN.test(form.slug);
  const loginIdValid = LOGIN_ID_PATTERN.test(form.loginId);

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!slugValid) {
      toast.error('Workspace URL must be 3-40 lowercase letters, numbers or dashes');
      return;
    }
    if (form.password !== form.confirmPassword) {
      toast.error('Passwords do not match');
      return;
    }
    setSubmitting(true);
    try {
      await signupCompany(form);
      toast.success('Your company workspace is ready!');
      // PublicOnly redirects to /groups once the session is set.
    } catch (error) {
      toast.error(error.response?.data?.message || error.message || 'Could not create the company');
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
        className="w-full max-w-2xl rounded-md border-2 border-border bg-surface p-6 shadow-panel sm:p-8"
      >
        <p className="section-label text-groupBlue">Create your company</p>
        <h1 className="mt-4 text-2xl font-bold uppercase tracking-[0.14em] text-primaryText">New workspace</h1>
        <p className="mt-3 text-sm text-secondaryText">
          You will be the owner. After signing up, add your employees from the Admin console.
        </p>

        <form className="mt-8 grid gap-4 sm:grid-cols-2" onSubmit={handleSubmit}>
          <div className="sm:col-span-2">
            <Field label="Company name" name="companyName" value={form.companyName} onChange={handleChange} maxLength={100} required disabled={submitting} autoComplete="organization" />
          </div>
          <div className="sm:col-span-2">
            <Field
              label="Workspace URL"
              name="slug"
              value={form.slug}
              onChange={handleChange}
              required
              disabled={submitting}
              hint={form.slug && !slugValid ? '3-40 lowercase letters, numbers or dashes' : `Employees sign in to “${form.slug || 'your-company'}”`}
              hintTone={form.slug && !slugValid ? 'text-warning' : 'text-secondaryText'}
            />
          </div>
          <Field label="Your name" name="ownerName" value={form.ownerName} onChange={handleChange} maxLength={100} required disabled={submitting} autoComplete="name" />
          <Field
            label="Login ID"
            name="loginId"
            value={form.loginId}
            onChange={handleChange}
            required
            disabled={submitting}
            autoComplete="username"
            hint={form.loginId && !loginIdValid ? '3-40 lowercase letters, numbers, dots, dashes or underscores' : undefined}
            hintTone="text-warning"
          />
          <div className="sm:col-span-2">
            <Field label="Email (optional)" type="email" name="email" value={form.email} onChange={handleChange} disabled={submitting} autoComplete="email" />
          </div>
          <Field label="Password" type="password" name="password" value={form.password} onChange={handleChange} minLength={8} required disabled={submitting} autoComplete="new-password" hint="At least 8 characters" />
          <Field label="Confirm password" type="password" name="confirmPassword" value={form.confirmPassword} onChange={handleChange} minLength={8} required disabled={submitting} autoComplete="new-password" />

          <button type="submit" className="brutal-button w-full sm:col-span-2" disabled={submitting}>
            {submitting ? 'Creating...' : 'Create company'}
            <ArrowRight className="h-4 w-4" strokeWidth={2.25} />
          </button>
        </form>

        <p className="mt-6 text-sm text-secondaryText">
          Already have a workspace?{' '}
          <Link to="/login" className="font-bold uppercase tracking-[0.14em] text-groupBlue">
            Sign in
          </Link>
        </p>
      </motion.section>
    </PageContainer>
  );
}

export default CompanySignupPage;
