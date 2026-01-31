/**
 * Store observation function
 * Extracted from SessionStore.ts for modular organization
 */

import { Database } from 'bun:sqlite';
import { logger } from '../../../utils/logger.js';
import type { ObservationInput, StoreObservationResult } from './types.js';
import type { ChromaSync } from '../../sync/ChromaSync.js';
import { checkAndSupersede } from './supersede.js';

/**
 * Store an observation (from SDK parsing)
 * Assumes session already exists (created by hook)
 *
 * @param db - Database instance
 * @param memorySessionId - Session ID
 * @param project - Project name
 * @param observation - Observation input data
 * @param promptNumber - Optional prompt number
 * @param discoveryTokens - Token count for discovery
 * @param overrideTimestampEpoch - Optional timestamp override
 * @param chromaSync - Optional ChromaSync for supersede detection
 */
export function storeObservation(
  db: Database,
  memorySessionId: string,
  project: string,
  observation: ObservationInput,
  promptNumber?: number,
  discoveryTokens: number = 0,
  overrideTimestampEpoch?: number,
  chromaSync?: ChromaSync | null
): StoreObservationResult {
  // Use override timestamp if provided (for processing backlog messages with original timestamps)
  const timestampEpoch = overrideTimestampEpoch ?? Date.now();
  const timestampIso = new Date(timestampEpoch).toISOString();

  const stmt = db.prepare(`
    INSERT INTO observations
    (memory_session_id, project, type, category, title, subtitle, facts, narrative, concepts,
     files_read, files_modified, prompt_number, discovery_tokens, created_at, created_at_epoch, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const result = stmt.run(
    memorySessionId,
    project,
    observation.type,
    observation.category || 'technical',
    observation.title,
    observation.subtitle,
    JSON.stringify(observation.facts),
    observation.narrative,
    JSON.stringify(observation.concepts),
    JSON.stringify(observation.files_read),
    JSON.stringify(observation.files_modified),
    promptNumber || null,
    discoveryTokens,
    timestampIso,
    timestampEpoch,
    1 // is_active = true by default
  );

  const newId = Number(result.lastInsertRowid);
  const category = observation.category || 'technical';

  // Check for supersede (async, don't block the main storage path)
  // Technical observations don't supersede, so skip the check
  if (category !== 'technical') {
    checkAndSupersede(db, chromaSync || null, {
      id: newId,
      category: category,
      title: observation.title || '',
      project
    }).then(supersedeResult => {
      if (supersedeResult.supersededIds.length > 0) {
        logger.info('STORE', `Observation ${newId} superseded ${supersedeResult.supersededIds.length} older observations`, {
          strategy: supersedeResult.strategy,
          category
        });
      }
    }).catch(err => {
      logger.error('STORE', 'Supersede check failed (non-blocking)', { newId, category }, err as Error);
    });
  }

  return {
    id: newId,
    createdAtEpoch: timestampEpoch
  };
}
