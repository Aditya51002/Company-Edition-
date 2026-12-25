import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import orgApi from '../../api/org.api.js';
import LoadingSpinner from '../../components/common/LoadingSpinner.jsx';

function AuditLogPage() {
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);

  useEffect(() => {
    let active = true;
    orgApi
      .auditLog({ page })
      .then((result) => active && setData(result))
      .catch((error) => toast.error(error.response?.data?.message || 'Failed to load the audit log'));
    return () => {
      active = false;
    };
  }, [page]);

  if (!data) return <LoadingSpinner label="Loading audit log" />;
  const { entries, pagination } = data;

  return (
    <div className="space-y-4">
      <header>
        <p className="section-label">Admin</p>
        <h1 className="mt-2 text-2xl font-black uppercase tracking-[0.12em] text-primaryText">Audit log</h1>
      </header>
      <div className="overflow-x-auto rounded-md border-2 border-border">
        <table className="w-full min-w-[760px] text-left text-sm">
          <caption className="sr-only">Audit log, newest first</caption>
          <thead className="bg-[#0f131b] text-xs uppercase tracking-[0.12em] text-secondaryText">
            <tr>
              {['When', 'Who', 'Action', 'Target', 'Details'].map((heading) => (
                <th key={heading} scope="col" className="px-3 py-2 font-bold">{heading}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id} className="border-t-2 border-border/30 align-top">
                <td className="whitespace-nowrap px-3 py-2 text-secondaryText">{new Date(entry.createdAt).toLocaleString()}</td>
                <td className="px-3 py-2 text-primaryText">{entry.actor ? `${entry.actor.name} (@${entry.actor.loginId})` : 'System'}</td>
                <td className="px-3 py-2 font-mono text-groupBlue">{entry.action}</td>
                <td className="px-3 py-2 text-secondaryText">{entry.targetType ? `${entry.targetType} ${entry.targetId || ''}` : '—'}</td>
                <td className="px-3 py-2 font-mono text-xs text-secondaryText">{Object.keys(entry.meta || {}).length ? JSON.stringify(entry.meta) : '—'}</td>
              </tr>
            ))}
            {!entries.length && (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center text-secondaryText">No activity yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <nav className="flex items-center justify-end gap-2" aria-label="Pagination">
        <button type="button" className="brutal-button px-3 py-1.5" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
        <span className="text-sm text-secondaryText">Page {pagination.page} of {pagination.totalPages}</span>
        <button type="button" className="brutal-button px-3 py-1.5" disabled={!pagination.hasNextPage} onClick={() => setPage((p) => p + 1)}>Next</button>
      </nav>
    </div>
  );
}

export default AuditLogPage;
