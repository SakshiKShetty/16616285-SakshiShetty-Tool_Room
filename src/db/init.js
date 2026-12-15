import { verifyAuditChain } from './audit.js';
import { migrate } from './migrate.js';
import { getSeedCounts, seedDatabase } from './seed.js';

/**
 * Create/migrate the schema on first start, seed once if empty, and verify the
 * audit chain before the server binds its port. Both migration and seed are
 * idempotent on later starts.
 */
export function initializeDatabase(db, options = {}) {
  const migration = migrate(db);
  const seed = seedDatabase(db, { clock: options.clock, pinHasher: options.pinHasher });
  const auditChain = verifyAuditChain(db);

  if (!auditChain.ok) {
    throw new Error(
      `Audit hash chain verification failed at event ${auditChain.brokenAtId}: ${auditChain.reason}`,
    );
  }

  return {
    migration,
    seed,
    auditChain,
    counts: getSeedCounts(db),
  };
}
