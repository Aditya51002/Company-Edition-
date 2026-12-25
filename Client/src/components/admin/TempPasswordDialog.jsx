import { Copy, TriangleAlert } from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '../shared/Modal.jsx';

// Shows a temporary password exactly once; it is not stored anywhere in the client.
function TempPasswordDialog({ credentials, onClose }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(credentials.temporaryPassword);
      toast.success('Password copied');
    } catch {
      toast.error('Copy failed — select the password and copy it manually');
    }
  };

  return (
    <Modal isOpen={Boolean(credentials)} onClose={onClose} size="md" sectionLabel="Temporary password" title={credentials?.name || 'New password'}>
      {credentials && (
        <div className="space-y-4">
          <p className="text-sm text-secondaryText">
            Give these sign-in details to <span className="font-bold text-primaryText">{credentials.name}</span>. They must choose a new password when they first sign in.
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="section-label">Login ID</dt>
            <dd className="font-mono text-primaryText">{credentials.loginId}</dd>
            <dt className="section-label">Password</dt>
            <dd className="flex items-center gap-2">
              <code className="select-all rounded-sm border-2 border-border bg-background px-2 py-1 font-mono text-primaryText" aria-label="Temporary password">
                {credentials.temporaryPassword}
              </code>
              <button type="button" className="brutal-button px-2 py-1.5" onClick={copy} aria-label="Copy password">
                <Copy className="h-4 w-4" aria-hidden="true" />
              </button>
            </dd>
          </dl>
          <p role="alert" className="flex items-center gap-2 rounded-sm border-2 border-warning bg-warning/10 px-3 py-2 text-xs font-bold uppercase tracking-[0.12em] text-warning">
            <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            This will not be shown again
          </p>
          <div className="flex justify-end">
            <button type="button" className="brutal-button" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

export default TempPasswordDialog;
