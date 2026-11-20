import { Navigate, Outlet, useLocation } from 'react-router';
import { useSession } from './session';

/** Las rutas que envuelve piden un usuario: sin usuario, van a /signin, que después vuelve a la ruta pedida. */
export function RequireUser() {
  const { user } = useSession();
  const location = useLocation();
  if (!user) return <Navigate to="/signin" replace state={{ from: location.pathname + location.search }} />;
  return <Outlet />;
}
