import { motion } from 'framer-motion';
import { ArrowRight, Building2, KeyRound, UserRound } from 'lucide-react';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { Link, useSearchParams } from 'react-router-dom';
import PageContainer from '../layouts/PageContainer.jsx';
import useAuth from '../hooks/useAuth.jsx';
import { LAST_ORG_KEY } from '../context/AuthContext.jsx';

function LoginPage() {
  const [searchParams] = useSearchParams();
  const [formData, setFormData] = useState(() => ({
    orgSlug: searchParams.get('org') || localStorage.getItem(LAST_ORG_KEY) || '',
    loginId: '',
    password: '',
  }));
  const [submitting, setSubmitting] = useState(false);
  const { login } = useAuth();

  const handleChange = (event) => {
    const { name, value } = event.target;
    setFormData((current) => ({
      ...current,
      [name]: value,
    }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    try {
      await login(formData);
      toast.success('Logged in successfully!');
      // PublicOnly redirects to the page the user came from (or /groups) once the session is set.
    } catch (error) {
      const message = error.response?.data?.message || error.message || 'Login failed';
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PageContainer className="flex min-h-screen items-center justify-center py-12">
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18 }}
        className="grid w-full max-w-5xl gap-6 lg:grid-cols-[1.1fr_0.9fr]"
      >
        <section className="rounded-md border-2 border-border bg-surface p-6 shadow-panel sm:p-8">
          <p className="section-label text-groupBlue">Company workspace</p>
          <h1 className="mt-4 text-3xl font-bold uppercase tracking-[0.14em] text-primaryText sm:text-5xl">
            Sign In To Your Company
          </h1>
          <p className="mt-5 max-w-xl text-sm leading-7 text-secondaryText sm:text-base">
            Use the workspace name, login ID and password your administrator gave you. New accounts must change their temporary password on first sign-in.
          </p>
          <div className="mt-8 grid gap-4 sm:grid-cols-2">
            <div className="rounded-md border-2 border-border bg-background p-4">
              <p className="section-label text-aiPurple">AI Accent</p>
              <p className="mt-3 text-sm text-secondaryText">Reserved for grounded AI surfaces only.</p>
            </div>
            <div className="rounded-md border-2 border-border bg-background p-4">
              <p className="section-label text-presenceGreen">Presence</p>
              <p className="mt-3 text-sm text-secondaryText">Reserved for member status and typing signals.</p>
            </div>
          </div>
        </section>

        <section className="rounded-md border-2 border-border bg-surface p-6 shadow-panel sm:p-8">
          <p className="section-label">01 Login</p>
          <h2 className="mt-4 text-2xl font-bold uppercase tracking-[0.14em] text-primaryText">
            Enter Credentials
          </h2>

          <form className="mt-8 space-y-4" onSubmit={handleSubmit}>
            <label className="block space-y-2">
              <span className="section-label text-primaryText">Workspace</span>
              <div className="relative">
                <Building2 className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-secondaryText" strokeWidth={2.25} aria-hidden="true" />
                <input
                  type="text"
                  name="orgSlug"
                  value={formData.orgSlug}
                  onChange={handleChange}
                  className="brutal-input pl-11"
                  placeholder="your-company"
                  autoCapitalize="none"
                  autoComplete="organization"
                  required
                  disabled={submitting}
                />
              </div>
            </label>

            <label className="block space-y-2">
              <span className="section-label text-primaryText">Login ID</span>
              <div className="relative">
                <UserRound className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-secondaryText" strokeWidth={2.25} aria-hidden="true" />
                <input
                  type="text"
                  name="loginId"
                  value={formData.loginId}
                  onChange={handleChange}
                  className="brutal-input pl-11"
                  placeholder="your login ID"
                  autoCapitalize="none"
                  autoComplete="username"
                  required
                  disabled={submitting}
                />
              </div>
            </label>

            <label className="block space-y-2">
              <span className="section-label text-primaryText">Password</span>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-secondaryText" strokeWidth={2.25} />
                <input
                  type="password"
                  name="password"
                  value={formData.password}
                  onChange={handleChange}
                  className="brutal-input pl-11"
                  placeholder="Enter password"
                  autoComplete="current-password"
                  required
                  disabled={submitting}
                />
              </div>
            </label>

            <button type="submit" className="brutal-button w-full" disabled={submitting}>
              {submitting ? 'Logging in...' : 'Login'}
              <ArrowRight className="h-4 w-4" strokeWidth={2.25} />
            </button>
          </form>

          <p className="mt-6 text-sm text-secondaryText">
            New company?{' '}
            <Link to="/signup" className="font-bold uppercase tracking-[0.14em] text-groupBlue">
              Create your company
            </Link>
          </p>
        </section>
      </motion.div>
    </PageContainer>
  );
}

export default LoginPage;
