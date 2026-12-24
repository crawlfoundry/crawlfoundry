// This serialized rule set is also checked by PostgreSQL on every transaction. A mixed release fails closed.
export const policy = JSON.stringify({
  read: ['owner', 'admin', 'manage', 'edit', 'read'],
  start: ['owner', 'admin', 'manage', 'edit'],
})
