import { motion } from 'framer-motion';
import { ArrowRight, Building2, FileText, LogIn, ShieldCheck, Sparkles, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import PageContainer from '../layouts/PageContainer.jsx';

const features = [
  { icon: Users, accent: 'text-groupBlue', title: 'Department groups', body: 'Every team gets its own space for chat and shared files.' },
  { icon: FileText, accent: 'text-presenceGreen', title: 'Shared documents', body: 'Upload PDFs and docs once; the whole group can find them.' },
  { icon: Sparkles, accent: 'text-aiPurple', title: 'Ask AI', body: 'Answers grounded in your group’s own documents, with sources.' },
  { icon: ShieldCheck, accent: 'text-warning', title: 'Company-only', body: 'Your workspace is isolated. Only accounts your admins create can sign in.' },
];

function LandingPage() {
  return (
    <PageContainer className="flex min-h-screen flex-col justify-center gap-8 py-12">
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18 }}
        className="rounded-md border-2 border-border bg-surface p-6 shadow-panel sm:p-10"
      >
        <p className="section-label text-groupBlue">Collix for companies</p>
        <h1 className="mt-4 max-w-3xl text-3xl font-bold uppercase tracking-[0.14em] text-primaryText sm:text-5xl">
          Your company’s private workspace for chat, documents and AI
        </h1>
        <p className="mt-5 max-w-2xl text-sm leading-7 text-secondaryText sm:text-base">
          Create a workspace for your company, add your employees, and give every department a group with shared
          documents and an AI assistant that answers from them.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link to="/signup" className="brutal-button">
            <Building2 className="h-4 w-4" strokeWidth={2.25} />
            Create your company
            <ArrowRight className="h-4 w-4" strokeWidth={2.25} />
          </Link>
          <Link
            to="/login"
            className="inline-flex items-center gap-2 rounded-md border-2 border-border bg-background px-4 py-2 text-sm font-bold uppercase tracking-[0.12em] text-primaryText"
          >
            <LogIn className="h-4 w-4" strokeWidth={2.25} />
            Sign in
          </Link>
        </div>
      </motion.section>

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Features">
        {features.map(({ icon: Icon, accent, title, body }) => (
          <div key={title} className="rounded-md border-2 border-border bg-background p-4">
            <Icon className={`h-5 w-5 ${accent}`} strokeWidth={2.25} aria-hidden="true" />
            <p className={`section-label mt-3 ${accent}`}>{title}</p>
            <p className="mt-2 text-sm text-secondaryText">{body}</p>
          </div>
        ))}
      </section>
    </PageContainer>
  );
}

export default LandingPage;
