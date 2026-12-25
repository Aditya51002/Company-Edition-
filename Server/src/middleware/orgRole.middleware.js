import { hasOrgPermission } from '../constants/permissions.js';
import { AuthorizationError } from '../utils/AppError.js';

// Must run after authenticate (needs req.auth and req.organization).
export function requireOrgPermission(permission) {
	return (req, _res, next) => {
		if (!hasOrgPermission({ orgRole: req.auth?.orgRole, organization: req.organization }, permission)) {
			return next(new AuthorizationError('You do not have permission to perform this action'));
		}
		return next();
	};
}

export default requireOrgPermission;
