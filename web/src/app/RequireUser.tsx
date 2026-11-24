import { Navigate, Outlet, useLocation } from 'react-router';
import { useSession } from './session';

/** The routes it wraps ask for a user: without one, they go to /signin, which then returns to the requested route. */
export function RequireUser() {
  const { user } = useSession();
  const location = useLocation();
  if (!user) return <Navigate to="/signin" replace state={{ from: location.pathname + location.search }} />;
  return <Outlet />;
}
