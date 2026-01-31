/**
 * TierConfig - Configuration for tiered memory retrieval
 * 
 * Defines how observations are prioritized for context injection:
 * - Core: Always included (identity, preference, relationship)
 * - Active: Recent within time window (project-active, goal, emotional, constraint)
 * - Semantic: Vector search matches on current query
 * - Recent: Fill remaining slots with most recent
 */

export interface TierConfig {
  core: {
    categories: string[];
    maxCount: number;
  };
  active: {
    categories: string[];
    maxAgeDays: number;
    maxCount: number;
  };
  semantic: {
    enabled: boolean;
    maxCount: number;
    minSimilarity: number;  // 0-1, where 1 is exact match
  };
  recent: {
    maxCount: number;
  };
}

/**
 * Default tier configuration for Peterbot personal assistant
 * Total max: 15 + 15 + 10 + 10 = 50 observations
 */
export const PETERBOT_TIERS: TierConfig = {
  core: {
    // Always include - these define who the user is
    categories: ['identity', 'preference', 'relationship'],
    maxCount: 15
  },
  active: {
    // Include if recent - these are time-sensitive
    categories: ['project-active', 'goal', 'emotional', 'constraint'],
    maxAgeDays: 14,
    maxCount: 15
  },
  semantic: {
    // Include if relevant to current query
    enabled: true,
    maxCount: 10,
    minSimilarity: 0.7  // Chroma distance <= 0.3
  },
  recent: {
    // Fill remaining slots with most recent technical observations
    maxCount: 10
  }
};

/**
 * Code-focused tier configuration (legacy behavior)
 * For projects that want traditional "most recent N" behavior
 */
export const CODE_TIERS: TierConfig = {
  core: {
    categories: [],
    maxCount: 0
  },
  active: {
    categories: [],
    maxAgeDays: 0,
    maxCount: 0
  },
  semantic: {
    enabled: false,
    maxCount: 0,
    minSimilarity: 0
  },
  recent: {
    maxCount: 50
  }
};
