import type Database from 'better-sqlite3';

import { openAndMigrate } from '../migrate.js';
import { PROJECT_APPLICATION_ID, PROJECT_MIGRATIONS } from './schema.js';

/** Opens a project's `.catdb`, creating and migrating it as needed. */
export function openProjectDb(path: string): Database.Database {
  return openAndMigrate(path, {
    applicationId: PROJECT_APPLICATION_ID,
    migrations: PROJECT_MIGRATIONS,
  });
}

export { PROJECT_APPLICATION_ID, PROJECT_MIGRATIONS } from './schema.js';
export * from './project.js';
export * from './files.js';
export * from './segments.js';
export * from './edit-target.js';
export * from './tm-refs.js';
export * from './pretranslate.js';
export * from './confirm.js';
export * from './confirm-target.js';
export * from './revisions.js';
export * from './revision-errors.js';
export * from './restructure.js';
export * from './glossary-refs.js';
export * from './qa-settings.js';
export * from './qa-mode.js';
export * from './concordance.js';
export * from './memory-units.js';
export * from './find-replace.js';
export * from './reference-files.js';
export * from './fuzzy-settings.js';
export * from './qa-issues.js';
export * from './export.js';
export * from './portal-client.js';
export * from './client-price.js';
export * from './engine-override.js';
export * from './draft-suggestions.js';
export * from './draft.js';
export * from './draft-accept.js';
export * from './ai-usage.js';
export * from './ai-limits.js';
export * from './style-guide.js';
