export const ROLES = Object.freeze(['keeper', 'supervisor', 'quality']);

/**
 * Permission names come from ASSUMPTIONS A-11 / BR-21. Business routes are not
 * implemented yet, but the permission matrix and server-side guards are ready
 * for them and are exercised by tests now.
 */
export const PERMISSIONS = Object.freeze({
  WINDOW_OPERATE: 'window.operate',
  CALIBRATION_SEND: 'calibration.send',
  CALIBRATION_RECORD: 'calibration.record',
  VIEW_OPERATIONS: 'view.operations',
  OVERRIDE_EXPIRY: 'override.expiry',
});

// Keep in sync with the role matrix in ASSUMPTIONS.md §A-11:
//   Keeper: window operations, send for calibration, shared views.
//   Supervisor: same as keeper (backup window operator).
//   Quality: send for calibration, record PASS/FAIL, shared views.
//   No role can override an expired-gauge block.
const ROLE_PERMISSIONS = Object.freeze({
  keeper: Object.freeze([
    PERMISSIONS.WINDOW_OPERATE,
    PERMISSIONS.CALIBRATION_SEND,
    PERMISSIONS.VIEW_OPERATIONS,
  ]),
  supervisor: Object.freeze([
    PERMISSIONS.WINDOW_OPERATE,
    PERMISSIONS.CALIBRATION_SEND,
    PERMISSIONS.VIEW_OPERATIONS,
  ]),
  quality: Object.freeze([
    PERMISSIONS.CALIBRATION_SEND,
    PERMISSIONS.CALIBRATION_RECORD,
    PERMISSIONS.VIEW_OPERATIONS,
  ]),
});

export function isRole(role) {
  return ROLES.includes(role);
}

export function permissionsForRole(role) {
  return [...(ROLE_PERMISSIONS[role] ?? [])];
}

export function roleHasPermission(role, permission) {
  return permissionsForRole(role).includes(permission);
}

/**
 * Server-side authorization decision for a route. A route may require a
 * permission (preferred) and/or an explicit list of roles. Unknown or missing
 * roles are always denied.
 */
export function isAuthorized(user, { permission = null, roles = null } = {}) {
  if (!user || !isRole(user.role)) return false;
  if (permission !== null && !roleHasPermission(user.role, permission)) return false;
  if (roles !== null && !roles.includes(user.role)) return false;
  return true;
}
