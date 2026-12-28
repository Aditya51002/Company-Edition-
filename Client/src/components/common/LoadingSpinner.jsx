import { LoaderCircle } from 'lucide-react';

function LoadingSpinner({ label = 'Loading' }) {
  return (
    <div role="status" className="flex min-h-[240px] items-center justify-center">
      <div className="brutal-panel flex items-center gap-3 px-6 py-4">
        <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" />
        <span className="section-label text-primaryText">{label}</span>
      </div>
    </div>
  );
}

export default LoadingSpinner;
