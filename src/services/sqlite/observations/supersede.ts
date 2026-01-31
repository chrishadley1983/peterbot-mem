/**
 * Supersede Detection Logic
 *
 * Checks if a new observation should supersede (mark as inactive) older observations.
 * This prevents duplicate/contradictory information in the context.
 */

import { Database } from 'bun:sqlite';
import type { ChromaSync } from '../../sync/ChromaSync.js';
import { getSupersedRule } from './SupersedeConfig.js';
import { logger } from '../../../utils/logger.js';

export interface SupersedeResult {
  supersededIds: number[];
  strategy: string;
}

export interface NewObservationInfo {
  id: number;
  category: string;
  title: string;
  project: string;
}

/**
 * Check if a new observation should supersede older ones, and mark them if so
 *
 * This runs asynchronously after storing a new observation to avoid
 * blocking the main storage path.
 */
export async function checkAndSupersede(
  db: Database,
  chromaSync: ChromaSync | null,
  newObservation: NewObservationInfo
): Promise<SupersedeResult> {
  const rule = getSupersedRule(newObservation.category);

  if (!rule.enabled) {
    return { supersededIds: [], strategy: 'disabled' };
  }

  let supersededIds: number[] = [];

  try {
    switch (rule.strategy) {
      case 'category-only':
        // Supersede ALL active observations in this category (emotional)
        supersededIds = findByCategoryOnly(db, newObservation);
        break;

      case 'exact-title':
        // Supersede observations with exact title match (relationship - person name)
        supersededIds = findByExactTitle(db, newObservation);
        break;

      case 'semantic':
        // Supersede semantically similar observations
        if (chromaSync && rule.threshold) {
          supersededIds = await findBySemantic(chromaSync, newObservation, rule.threshold);
        }
        break;

      case 'none':
      default:
        return { supersededIds: [], strategy: 'none' };
    }

    // Mark as superseded in SQLite
    if (supersededIds.length > 0) {
      markSuperseded(db, supersededIds, newObservation.id);

      // Update ChromaDB metadata
      if (chromaSync) {
        await chromaSync.markSuperseded(supersededIds);
      }

      logger.info('SUPERSEDE', `Superseded ${supersededIds.length} observations`, {
        newId: newObservation.id,
        category: newObservation.category,
        strategy: rule.strategy,
        supersededIds
      });
    }
  } catch (error) {
    logger.error('SUPERSEDE', 'Supersede check failed', {
      newId: newObservation.id,
      category: newObservation.category,
      strategy: rule.strategy
    }, error as Error);
    return { supersededIds: [], strategy: `error: ${rule.strategy}` };
  }

  return { supersededIds, strategy: rule.strategy };
}

/**
 * Find all active observations in the same category to supersede
 * Used for 'emotional' category where only the latest state matters
 */
function findByCategoryOnly(
  db: Database,
  newObs: NewObservationInfo
): number[] {
  const stmt = db.prepare(`
    SELECT id FROM observations
    WHERE project = ?
      AND category = ?
      AND is_active = 1
      AND id != ?
  `);

  const rows = stmt.all(newObs.project, newObs.category, newObs.id) as { id: number }[];
  return rows.map(r => r.id);
}

/**
 * Find observations with exact title match to supersede
 * Used for 'relationship' category where title contains person name
 */
function findByExactTitle(
  db: Database,
  newObs: NewObservationInfo
): number[] {
  if (!newObs.title) {
    return [];
  }

  const stmt = db.prepare(`
    SELECT id FROM observations
    WHERE project = ?
      AND category = ?
      AND title = ?
      AND is_active = 1
      AND id != ?
  `);

  const rows = stmt.all(newObs.project, newObs.category, newObs.title, newObs.id) as { id: number }[];
  return rows.map(r => r.id);
}

/**
 * Find semantically similar observations to supersede
 * Uses ChromaDB vector search to find related observations
 */
async function findBySemantic(
  chromaSync: ChromaSync,
  newObs: NewObservationInfo,
  threshold: number
): Promise<number[]> {
  if (!newObs.title) {
    return [];
  }

  try {
    // Query ChromaDB for similar observations in the same category
    const results = await chromaSync.queryChroma(
      newObs.title,
      10, // Check top 10 similar
      {
        project: newObs.project,
        category: newObs.category,
        is_active: 1,
        doc_type: 'observation'
      }
    );

    // Convert threshold to maxDistance (threshold 0.85 = maxDistance 0.15)
    const maxDistance = 1 - threshold;

    // Filter by distance threshold and exclude the new observation itself
    return results.ids
      .filter((id, i) => results.distances[i] <= maxDistance)
      .filter(id => id !== newObs.id);
  } catch (error) {
    logger.error('SUPERSEDE', 'Semantic supersede check failed', {
      newId: newObs.id,
      title: newObs.title
    }, error as Error);
    return [];
  }
}

/**
 * Mark observations as superseded in SQLite
 */
function markSuperseded(db: Database, ids: number[], supersededBy: number): void {
  if (ids.length === 0) return;

  const placeholders = ids.map(() => '?').join(',');
  const stmt = db.prepare(`
    UPDATE observations
    SET is_active = 0, superseded_by = ?
    WHERE id IN (${placeholders})
  `);

  stmt.run(supersededBy, ...ids);
}
