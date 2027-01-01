import { Building2, Plug, ScrollText, Settings, Users } from 'lucide-react';
import { NavLink, Outlet } from 'react-router-dom';
import useAuth from '../../hooks/useAuth.jsx';

const NAV = [
  { to: '/admin/employees', label: 'Employees', icon: Users },
  { to: '/admin/departments', label: 'Departments', icon: Building2 },
  { to: '/admin/integrations', label: 'Integrations', icon: Plug },
  { to: '/admin/settings', label: 'Settings', icon: Settings },
  { to: '/admin/audit-log', label: 'Audit log', icon: ScrollText },
];

const itemClass = 'flex items-center gap-3 rounded-sm px-3 py-2 text-sm font-bold uppercase tracking-[0.12em]';

function AdminLayout() {
  const { organization } = useAuth();
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 lg:flex-row">
      <nav aria-label="Admin" className="brutal-panel h-fit shrink-0 lg:w-60">
        <p className="section-label text-groupBlue">Admin console</p>
        <p className="mt-1 truncate text-sm font-black uppercase tracking-[0.08em] text-primaryText">{organization?.name}</p>
        <ul className="mt-4 space-y-1">
          {NAV.map(({ to, label, icon: Icon }) => (
            <li key={label}>
              {to ? (
                <NavLink
                  to={to}
                  className={({ isActive }) => `${itemClass} ${isActive ? 'bg-groupBlue text-primaryText' : 'text-secondaryText hover:bg-white/5 hover:text-primaryText'}`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {label}
                </NavLink>
              ) : (
                <span className={`${itemClass} cursor-not-allowed text-secondaryText/50`} aria-disabled="true">
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {label}
                </span>
              )}
            </li>
          ))}
        </ul>
      </nav>
      <section className="min-h-0 min-w-0 flex-1 overflow-y-auto scroll-panel">
        <Outlet />
      </section>
    </div>
  );
}

export default AdminLayout;
