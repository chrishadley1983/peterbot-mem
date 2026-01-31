/**
 * TieredRetrieval - Intelligent multi-tier observation retrieval
 *
 * Implements 4-tier retrieval strategy:
 * 1. Core: Always include (identity, preference, relationship)
 * 2. Active: Recent within time window (project-active, goal, emotional, constraint)
 * 3. Semantic: Vector search matches on current query
 * 4. Recent: Fill remaining slots with most recent
 */

import { Database } from 'bun:sqlite';
import { TierConfig, PETERBOT_TIERS } from './TierConfig.js';
import type { ChromaSync } from '../sync/ChromaSync.js';
import { logger } from '../../utils/logger.js';

export interface RetrievedObservation {
  id: number;
  type: string;
  category: string;
  title: string | null;
  subtitle: string | null;
  narrative: string | null;
  facts: string[];
  created_at_epoch: number;
  tier: 'core' | 'active' | 'semantic' | 'recent';
}

// Raw row from database (facts stored as JSON string)
interface ObservationRow {
  id: number;
  type: string;
  category: string;
  title: string | null;
  subtitle: string | null;
  narrative: string | null;
  facts: string;
  created_at_epoch: number;
}

/**
 * Main tiered retrieval function
 * Returns observations organized by tier with deduplication
 */
export async function retrieveObservationsTiered(
  db: Database,
  project: string,
  chromaSync: ChromaSync | null,
  currentQuery?: string,
  config: TierConfig = PETERBOT_TIERS
): Promise<RetrievedObservation[]> {
  const results: RetrievedObservation[] = [];
  const seenIds = new Set<number>();

  // TIER 1: Core (always include, no time limit)
  const coreObs = queryCoreObservations(db, project, config.core, seenIds);
  for (const obs of coreObs) {
    results.push({ ...obs, tier: 'core' });
    seenIds.add(obs.id);
  }
  logger.debug('TIERED_RETRIEVAL', `Core tier: ${coreObs.length} observations`, { project });

  // TIER 2: Active (recent within maxAgeDays)
  const activeObs = queryActiveObservations(db, project, config.active, seenIds);
  for (const obs of activeObs) {
    results.push({ ...obs, tier: 'active' });
    seenIds.add(obs.id);
  }
  logger.debug('TIERED_RETRIEVAL', `Active tier: ${activeObs.length} observations`, { project });

  // TIER 3: Semantic (if query provided and ChromaDB available)
  if (config.semantic.enabled && currentQuery && chromaSync) {
    try {
      const semanticObs = await querySemanticObservations(
        db,
        chromaSync,
        project,
        currentQuery,
        config.semantic,
        seenIds
      );
      for (const obs of semanticObs) {
        results.push({ ...obs, tier: 'semantic' });
        seenIds.add(obs.id);
      }
      logger.debug('TIERED_RETRIEVAL', `Semantic tier: ${semanticObs.length} observations`, { project, query: currentQuery.substring(0, 50) });
    } catch (error) {
      logger.warn('TIERED_RETRIEVAL', 'Semantic tier failed, continuing', { error: String(error) });
    }
  }

  // TIER 4: Recent (fill remaining slots)
  const recentObs = queryRecentObservations(db, project, config.recent, seenIds);
  for (const obs of recentObs) {
    results.push({ ...obs, tier: 'recent' });
    seenIds.add(obs.id);
  }
  logger.debug('TIERED_RETRIEVAL', `Recent tier: ${recentObs.length} observations`, { project });

  logger.info('TIERED_RETRIEVAL', `Retrieved ${results.length} total observations`, {
    project,
    core: coreObs.length,
    active: activeObs.length,
    semantic: config.semantic.enabled ? results.filter(r => r.tier === 'semantic').length : 0,
    recent: recentObs.length
  });

  return results;
}

/**
 * Parse observation row from database, parsing JSON facts
 */
function parseObservationRow(row: ObservationRow): Omit<RetrievedObservation, 'tier'> {
  let facts: string[] = [];
  try {
    facts = JSON.parse(row.facts || '[]');
  } catch {
    facts = [];
  }
  return {
    id: row.id,
    type: row.type,
    category: row.category,
    title: row.title,
    subtitle: row.subtitle,
    narrative: row.narrative,
    facts,
    created_at_epoch: row.created_at_epoch
  };
}

/**
 * TIER 1: Core observations
 * Categories: identity, preference, relationship
 * No time limit - these are persistent facts about the user
 */
function queryCoreObservations(
  db: Database,
  project: string,
  config: TierConfig['core'],
  excludeIds: Set<number>
): Omit<RetrievedObservation, 'tier'>[] {
  if (config.categories.length === 0 || config.maxCount === 0) {
    return [];
  }

  const placeholders = config.categories.map(() => '?').join(',');
  const excludeClause = excludeIds.size > 0
    ? `AND id NOT IN (${[...excludeIds].join(',')})`
    : '';

  const stmt = db.prepare(`
    SELECT id, type, category, title, subtitle, narrative, facts, created_at_epoch
    FROM observations
    WHERE project = ?
      AND category IN (${placeholders})
      AND is_active = 1
      ${excludeClause}
    ORDER BY created_at_epoch DESC
    LIMIT ?
  `);

  const rows = stmt.all(project, ...config.categories, config.maxCount) as ObservationRow[];
  return rows.map(parseObservationRow);
}

/**
 * TIER 2: Active observations
 * Categories: project-active, goal, emotional, constraint
 * Filtered by maxAgeDays - these are time-sensitive
 */
function queryActiveObservations(
  db: Database,
  project: string,
  config: TierConfig['active'],
  excludeIds: Set<number>
): Omit<RetrievedObservation, 'tier'>[] {
  if (config.categories.length === 0 || config.maxCount === 0) {
    return [];
  }

  const placeholders = config.categories.map(() => '?').join(',');
  const cutoffEpoch = Date.now() - (config.maxAgeDays * 24 * 60 * 60 * 1000);
  const excludeClause = excludeIds.size > 0
    ? `AND id NOT IN (${[...excludeIds].join(',')})`
    : '';

  const stmt = db.prepare(`
    SELECT id, type, category, title, subtitle, narrative, facts, created_at_epoch
    FROM observations
    WHERE project = ?
      AND category IN (${placeholders})
      AND is_active = 1
      AND created_at_epoch > ?
      ${excludeClause}
    ORDER BY created_at_epoch DESC
    LIMIT ?
  `);

  const rows = stmt.all(project, ...config.categories, cutoffEpoch, config.maxCount) as ObservationRow[];
  return rows.map(parseObservationRow);
}

/**
 * TIER 3: Semantic observations
 * Uses ChromaDB vector search to find relevant observations
 * Then fetches full details from SQLite
 */
async function querySemanticObservations(
  db: Database,
  chromaSync: ChromaSync,
  project: string,
  query: string,
  config: TierConfig['semantic'],
  excludeIds: Set<number>
): Promise<Omit<RetrievedObservation, 'tier'>[]> {
  // Query ChromaDB for semantically similar observations
  // Request more than needed to account for exclusions and threshold filtering
  const results = await chromaSync.queryChroma(
    query,
    config.maxCount * 2,
    {
      project: project,
      is_active: 1,
      doc_type: 'observation'
    }
  );

  if (results.ids.length === 0) {
    return [];
  }

  // Convert minSimilarity to maxDistance threshold
  // similarity 0.7 means maxDistance 0.3
  const maxDistance = 1 - config.minSimilarity;

  // Filter by distance threshold and exclusions
  const validIds = results.ids
    .map((id, i) => ({ id, distance: results.distances[i] }))
    .filter(r => !excludeIds.has(r.id))
    .filter(r => r.distance <= maxDistance)
    .slice(0, config.maxCount)
    .map(r => r.id);

  if (validIds.length === 0) {
    return [];
  }

  // Fetch full observation data from SQLite
  const placeholders = validIds.map(() => '?').join(',');
  const stmt = db.prepare(`
    SELECT id, type, category, title, subtitle, narrative, facts, created_at_epoch
    FROM observations
    WHERE id IN (${placeholders})
      AND is_active = 1
    ORDER BY created_at_epoch DESC
  `);

  const rows = stmt.all(...validIds) as ObservationRow[];
  return rows.map(parseObservationRow);
}

/**
 * TIER 4: Recent observations
 * Fill remaining slots with most recent active observations
 * No category filter - catches everything else
 */
function queryRecentObservations(
  db: Database,
  project: string,
  config: TierConfig['recent'],
  excludeIds: Set<number>
): Omit<RetrievedObservation, 'tier'>[] {
  if (config.maxCount === 0) {
    return [];
  }

  const excludeClause = excludeIds.size > 0
    ? `AND id NOT IN (${[...excludeIds].join(',')})`
    : '';

  const stmt = db.prepare(`
    SELECT id, type, category, title, subtitle, narrative, facts, created_at_epoch
    FROM observations
    WHERE project = ?
      AND is_active = 1
      ${excludeClause}
    ORDER BY created_at_epoch DESC
    LIMIT ?
  `);

  const rows = stmt.all(project, config.maxCount) as ObservationRow[];
  return rows.map(parseObservationRow);
}
