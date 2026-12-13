/** Node entry point. Browser builds use the shared entry without Node-only adapters. */
export * from './browser.js';

export {
  DEFAULT_USER_SKILL_TABLE_NAMES,
  PgUserSkillStore,
  USER_SKILL_PG_SCHEMA,
  ensureUserSkillSchema,
  type PgUserSkillStoreOptions,
  type UserSkillTableNames,
} from './skill/pg.js';

export {
  AGENT_SESSION_MATERIAL_KINDS,
  AgentSessionMaterialError,
  createMaterialId,
  isAgentSessionMaterialKind,
  MATERIAL_EXTRACTION_STATUSES,
  MAX_MATERIAL_EXTRACTION_RETRIES,
  type AgentSessionMaterial,
  type AgentSessionMaterialKind,
  type AgentSessionMaterialStore,
  type CreateAgentSessionMaterialInput,
  type ListAgentSessionMaterialsOptions,
  type MaterialExtractionStatus,
  type MaterialExtractionState,
  type MaterialExtractionStats,
  type ClaimedMaterialExtraction,
  type ClaimMaterialExtractionOptions,
  type CompleteMaterialExtractionInput,
  type MaterialExtractionFailureSettlement,
} from './material/types.js';
export {
  AGENT_SESSION_MATERIAL_PG_SCHEMA,
  DEFAULT_AGENT_SESSION_MATERIAL_TABLE_NAMES,
  PgAgentSessionMaterialStore,
  ensureAgentSessionMaterialSchema,
  type AgentSessionMaterialTableNames,
  type PgAgentSessionMaterialStoreOptions,
} from './material/pg.js';
