import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SCHEMA_VERSION = 1;

const SCHEMA_PATH = fileURLToPath(new URL('./schema.sql', import.meta.url));

function readUserVersion(db) {
  const row = db.prepare('PRAGMA user_version').get();
  return Number(row.user_version);
}

/**
 * Apply schema v1 once. PRAGMA user_version is the schema-version marker.
 * Schema creation and the version bump commit together, so a power cut during
 * first start leaves either an empty database (retried next start) or a fully
 * migrated one.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrate(db) {
  const previousVersion = readUserVersion(db);

  if (previousVersion > SCHEMA_VERSION) {
    throw new Error(
      `Database schema version ${previousVersion} is newer than this application supports (${SCHEMA_VERSION})`,
    );
  }

  if (previousVersion === SCHEMA_VERSION) {
    return { schemaVersion: SCHEMA_VERSION, previousVersion, applied: false };
  }

  if (previousVersion !== 0) {
    throw new Error(
      `Unsupported database schema version ${previousVersion}; this build only migrates a new database to v${SCHEMA_VERSION}`,
    );
  }

  const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');

  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(schemaSql);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Preserve the original migration error.
    }
    throw error;
  }

  return { schemaVersion: SCHEMA_VERSION, previousVersion, applied: true };
}
