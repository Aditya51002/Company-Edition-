import { Activity } from 'lucide-react';
import { Link } from 'react-router-dom';
import useAuth from '../../hooks/useAuth.jsx';
import useSocket from '../../hooks/useSocket.jsx';
import UserDropdown from './UserDropdown.jsx';
import CurrentGroupDropdown from './CurrentGroupDropdown.jsx';
import NotificationBell from '../notifications/NotificationBell.jsx';

function Navbar() {
  const { isAuthenticated, organization } = useAuth();
  const { aiEnabled } = useSocket();

  return (
    <header className="border-b-2 border-border bg-[#07090d]">
      <div className="mx-auto flex w-full max-w-[1600px] items-center justify-between gap-3 px-3 py-1 md:gap-6 sm:px-4 lg:px-6">
        {/* Left: Brand */}
        <div className="min-w-0">
          <Link to={isAuthenticated ? '/groups' : '/'} className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border-2 border-border bg-aiPurple text-xl font-black uppercase text-background shadow-ai">
              C
            </div>
            <div className="min-w-0">
              <p className="whitespace-nowrap text-lg sm:text-[2rem] font-black uppercase leading-none tracking-[0.12em] text-primaryText">
                Collix <span className="text-aiPurple">AI</span>
              </p>
              <p className="truncate text-[10px] font-bold uppercase tracking-[0.24em] text-secondaryText">
                {organization?.name || 'Group-grounded collaboration'}
              </p>
            </div>
          </Link>
        </div>

        {/* Center: Group selector (compact) */}
        <div className="hidden flex-1 items-center justify-center md:flex">
          {isAuthenticated && <CurrentGroupDropdown />}
        </div>

        {/* Right: utilities */}
        <div className="flex shrink-0 items-center gap-3">
          {isAuthenticated && (
            <>
              {aiEnabled !== null && (
                <div className={`hidden items-center gap-3 rounded-md border-2 border-border bg-[#0f131b] px-3 py-2 lg:flex ${aiEnabled ? 'text-presenceGreen' : 'text-secondaryText'}`}>
                  <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em]">
                    <span className="h-2.5 w-2.5 rounded-full bg-current" />
                    {aiEnabled ? 'AI on' : 'AI off'}
                  </span>
                  <Activity className="h-4 w-4" strokeWidth={2.25} />
                </div>
              )}

              <NotificationBell />

              <UserDropdown />
            </>
          )}
        </div>
      </div>
    </header>
  );
}

export default Navbar;
