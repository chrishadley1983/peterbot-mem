/**
 * SupersedeConfig - Configuration for supersede detection
 *
 * Defines rules for when new observations should supersede (replace) old ones.
 * Different categories have different supersede strategies:
 * - semantic: Use vector similarity to find related observations
 * - exact-title: Match on exact title (e.g., relationship person names)
 * - category-only: Latest in category wins (e.g., emotional state)
 * - none: Never supersede (e.g., technical accumulates)
 */

export interface SupersedeRule {
  category: string;
  enabled: boolean;
  strategy: 'semantic' | 'exact-title' | 'category-only' | 'none';
  threshold?: number; // For semantic matching (0.85 = 85% similarity)
}

/**
 * Supersede rules for each category
 *
 * Rules:
 * - identity: Semantic supersede - new facts about user replace old contradicting ones
 * - preference: Semantic supersede - preferences can change/update
 * - relationship: Exact title match - updates about a person replace previous about same person
 * - emotional: Category-only - only the most recent emotional state matters
 * - project-active: Semantic supersede - project status changes
 * - goal: Semantic supersede - goals evolve
 * - constraint: Semantic supersede - constraints can change
 * - technical: No supersede - technical knowledge accumulates
 */
export const SUPERSEDE_RULES: SupersedeRule[] = [
  { category: 'identity', enabled: true, strategy: 'semantic', threshold: 0.85 },
  { category: 'preference', enabled: true, strategy: 'semantic', threshold: 0.85 },
  { category: 'relationship', enabled: true, strategy: 'exact-title' }, // Match person name in title
  { category: 'emotional', enabled: true, strategy: 'category-only' }, // Latest always wins
  { category: 'project-active', enabled: true, strategy: 'semantic', threshold: 0.85 },
  { category: 'goal', enabled: true, strategy: 'semantic', threshold: 0.85 },
  { category: 'constraint', enabled: true, strategy: 'semantic', threshold: 0.85 },
  { category: 'technical', enabled: false, strategy: 'none' }, // Technical accumulates
];

/**
 * Get supersede rule for a category
 */
export function getSupersedRule(category: string): SupersedeRule {
  return SUPERSEDE_RULES.find(r => r.category === category)
    || { category, enabled: false, strategy: 'none' };
}
