import { Navigate } from 'react-router-dom';
import useAuth from '../../hooks/useAuth.jsx';

// Use inside PrivateRoute: anyone whose company role is not allowed goes back to /groups.
function RoleRoute({ allow, children }) {
  const { orgRole } = useAuth();
  if (!allow.includes(orgRole)) return <Navigate to="/groups" replace />;
  return children;
}

export default RoleRoute;
