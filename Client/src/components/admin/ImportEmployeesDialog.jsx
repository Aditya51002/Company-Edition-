import { Download, TriangleAlert, Upload } from 'lucide-react';
import { useState } from 'react';
import toast from 'react-hot-toast';
import orgApi from '../../api/org.api.js';
import { parseEmployeeCsv, toCsv } from '../../utils/csv.js';
import Modal from '../shared/Modal.jsx';

const cellClass = 'px-2 py-1.5 align-top';

// Preview -> import -> one-time credentials download. Passwords live only in this dialog's state.
function ImportEmployeesDialog({ isOpen, onClose, onImported }) {
  const [parsed, setParsed] = useState(null);
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const [downloaded, setDownloaded] = useState(false);

  const close = () => {
    if (results?.some((r) => r.temporaryPassword) && !downloaded && !window.confirm('Close without downloading the credentials? The passwords cannot be shown again.')) return;
    setParsed(null);
    setResults(null);
    setDownloaded(false);
    onClose();
  };

  const readFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setResults(null);
    setParsed(parseEmployeeCsv(await file.text()));
  };

  const validRows = parsed?.rows?.filter((row) => !row.errors.length) || [];

  const runImport = async () => {
    setBusy(true);
    try {
      const response = await orgApi.bulkCreateUsers(validRows.map(({ name, loginId, email, orgRole, departments }) => ({ name, loginId, email: email || undefined, orgRole, departments })));
      // The server numbers submitted rows from 1; map back to file lines.
      setResults(response.results.map((result) => ({ ...result, line: validRows[result.row - 1].line })));
      onImported();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Import failed');
    } finally {
      setBusy(false);
    }
  };

  const downloadCredentials = () => {
    const created = results.filter((r) => r.temporaryPassword);
    const blob = new Blob([toCsv([['loginId', 'temporaryPassword'], ...created.map((r) => [r.loginId, r.temporaryPassword])])], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'collix-credentials.csv';
    link.click();
    URL.revokeObjectURL(url);
    setDownloaded(true);
  };

  const createdCount = results?.filter((r) => r.status === 'created').length || 0;

  return (
    <Modal isOpen={isOpen} onClose={close} size="xl" sectionLabel="Employees" title="Import CSV">
      <div className="space-y-4">
        {!results && (
          <>
            <p className="text-sm text-secondaryText">
              Header row: <code className="font-mono text-primaryText">name,loginId,email,orgRole,departments</code>. Separate departments with <code className="font-mono">;</code>. Missing departments are created. Up to 500 rows.
            </p>
            <label className="brutal-button cursor-pointer">
              <Upload className="h-4 w-4" aria-hidden="true" />
              Choose CSV file
              <input type="file" accept=".csv,text/csv" className="sr-only" onChange={readFile} />
            </label>
          </>
        )}

        {parsed?.error && <p role="alert" className="text-sm font-bold text-warning">{parsed.error}</p>}

        {parsed?.rows && !results && (
          <>
            <p className="text-sm text-primaryText">
              {validRows.length} of {parsed.rows.length} rows are ready to import{validRows.length < parsed.rows.length ? '; rows with problems are skipped.' : '.'}
            </p>
            <div className="max-h-80 overflow-auto rounded-md border-2 border-border scroll-panel">
              <table className="w-full text-left text-xs">
                <caption className="sr-only">Import preview</caption>
                <thead className="sticky top-0 bg-[#0f131b] uppercase tracking-[0.12em] text-secondaryText">
                  <tr>{['Line', 'Name', 'Login ID', 'Email', 'Role', 'Departments', 'Check'].map((h) => <th key={h} scope="col" className={cellClass}>{h}</th>)}</tr>
                </thead>
                <tbody>
                  {parsed.rows.map((row) => (
                    <tr key={row.line} className="border-t border-border/30">
                      <td className={cellClass}>{row.line}</td>
                      <td className={cellClass}>{row.name}</td>
                      <td className={`${cellClass} font-mono`}>{row.loginId}</td>
                      <td className={cellClass}>{row.email}</td>
                      <td className={cellClass}>{row.orgRole}</td>
                      <td className={cellClass}>{row.departments.join(', ')}</td>
                      <td className={`${cellClass} ${row.errors.length ? 'text-warning' : 'text-presenceGreen'}`}>{row.errors.join('; ') || 'OK'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex justify-end">
              <button type="button" className="brutal-button" disabled={busy || !validRows.length} onClick={runImport}>
                {busy ? 'Importing...' : `Import ${validRows.length} employees`}
              </button>
            </div>
          </>
        )}

        {results && (
          <>
            <p className="text-sm text-primaryText">{createdCount} of {results.length} employees created.</p>
            <div className="max-h-80 overflow-auto rounded-md border-2 border-border scroll-panel">
              <table className="w-full text-left text-xs">
                <caption className="sr-only">Import results</caption>
                <thead className="sticky top-0 bg-[#0f131b] uppercase tracking-[0.12em] text-secondaryText">
                  <tr>{['Line', 'Login ID', 'Result'].map((h) => <th key={h} scope="col" className={cellClass}>{h}</th>)}</tr>
                </thead>
                <tbody>
                  {results.map((result) => (
                    <tr key={result.line} className="border-t border-border/30">
                      <td className={cellClass}>{result.line}</td>
                      <td className={`${cellClass} font-mono`}>{result.loginId}</td>
                      <td className={`${cellClass} ${result.status === 'created' ? 'text-presenceGreen' : 'text-warning'}`}>{result.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {createdCount > 0 && (
              <div className="space-y-2">
                <p role="alert" className="flex items-center gap-2 rounded-sm border-2 border-warning bg-warning/10 px-3 py-2 text-xs font-bold uppercase tracking-[0.12em] text-warning">
                  <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Download the credentials now. They will not be shown again.
                </p>
                <button type="button" className="brutal-button" onClick={downloadCredentials}>
                  <Download className="h-4 w-4" aria-hidden="true" />
                  Download credentials CSV
                </button>
              </div>
            )}
            <div className="flex justify-end">
              <button type="button" className="rounded-md border-2 border-border bg-background px-4 py-2 text-sm font-bold uppercase tracking-[0.08em]" onClick={close}>
                Done
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

export default ImportEmployeesDialog;
