-- =============================================================================
-- Migration 002: Sprint 3 Normalized Durable Persistence & Strict RLS
-- Covers: Tokens, One-Time Stream Tickets, Settings Quarantine,
--         Workspaces, Blueprint Nodes/Edges, Roadmap, Collaborators,
--         Node Claims (TTL), Hash-Chained Ledger, and Collab Snapshots.
-- =============================================================================

CREATE TABLE IF NOT EXISTS tokens (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  user_id TEXT,
  role TEXT NOT NULL,
  base_role TEXT NOT NULL,
  auth_type TEXT NOT NULL DEFAULT 'api-key',
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  last_used_at TEXT,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, token_hash)
);

CREATE INDEX IF NOT EXISTS idx_tokens_tenant_user ON tokens (tenant_id, user_id);
CREATE INDEX IF NOT EXISTS idx_tokens_tenant_hash ON tokens (tenant_id, token_hash);

CREATE TABLE IF NOT EXISTS stream_tickets (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  ticket_hash TEXT NOT NULL,
  channel TEXT NOT NULL,
  resource_id TEXT,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  base_role TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  used_at TEXT,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, ticket_hash)
);

CREATE INDEX IF NOT EXISTS idx_stream_tickets_lookup ON stream_tickets (tenant_id, ticket_hash, channel);

CREATE TABLE IF NOT EXISTS settings_quarantine (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  reason TEXT NOT NULL,
  raw_payload TEXT NOT NULL,
  version_detected INTEGER NOT NULL,
  detected_at TEXT NOT NULL,
  recovered_at TEXT,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS workspaces (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  root_path TEXT NOT NULL,
  toolchain TEXT NOT NULL,
  budget_json TEXT NOT NULL,
  version BIGINT NOT NULL DEFAULT 1,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS blueprint_nodes (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS blueprint_edges (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  from_node TEXT NOT NULL,
  to_node TEXT NOT NULL,
  role TEXT NOT NULL,
  description TEXT,
  PRIMARY KEY (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workspace_roadmap (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  target_node_ids_json TEXT NOT NULL,
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workspace_collaborators (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  user_color TEXT NOT NULL,
  status TEXT NOT NULL,
  active_node_id TEXT,
  last_seen BIGINT NOT NULL,
  client_type TEXT NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, user_id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS node_claims (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  user_color TEXT NOT NULL,
  claimed_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  agent_type TEXT NOT NULL,
  notes TEXT,
  PRIMARY KEY (tenant_id, workspace_id, node_id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_node_claims_expires ON node_claims (tenant_id, expires_at);

CREATE TABLE IF NOT EXISTS workspace_ledger (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  seq BIGINT NOT NULL,
  id TEXT NOT NULL,
  timestamp BIGINT NOT NULL,
  author_json TEXT NOT NULL,
  type TEXT NOT NULL,
  node_id TEXT,
  payload_json TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  integrity_hash TEXT NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, seq),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS collab_snapshots (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workspace_key TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  content TEXT NOT NULL,
  ydoc_state_base64 TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (tenant_id, workspace_key, doc_id)
);

-- =============================================================================
-- Strict Row-Level Security (RLS) Isolation Policies on All Sprint 3 Tables
-- =============================================================================

ALTER TABLE tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE tokens FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_tokens ON tokens;
CREATE POLICY tenant_isolation_tokens ON tokens
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE stream_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE stream_tickets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_stream_tickets ON stream_tickets;
CREATE POLICY tenant_isolation_stream_tickets ON stream_tickets
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE settings_quarantine ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings_quarantine FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_settings_quarantine ON settings_quarantine;
CREATE POLICY tenant_isolation_settings_quarantine ON settings_quarantine
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspaces FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_workspaces ON workspaces;
CREATE POLICY tenant_isolation_workspaces ON workspaces
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE blueprint_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE blueprint_nodes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_blueprint_nodes ON blueprint_nodes;
CREATE POLICY tenant_isolation_blueprint_nodes ON blueprint_nodes
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE blueprint_edges ENABLE ROW LEVEL SECURITY;
ALTER TABLE blueprint_edges FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_blueprint_edges ON blueprint_edges;
CREATE POLICY tenant_isolation_blueprint_edges ON blueprint_edges
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE workspace_roadmap ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_roadmap FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_workspace_roadmap ON workspace_roadmap;
CREATE POLICY tenant_isolation_workspace_roadmap ON workspace_roadmap
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE workspace_collaborators ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_collaborators FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_workspace_collaborators ON workspace_collaborators;
CREATE POLICY tenant_isolation_workspace_collaborators ON workspace_collaborators
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE node_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE node_claims FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_node_claims ON node_claims;
CREATE POLICY tenant_isolation_node_claims ON node_claims
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE workspace_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_ledger FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_workspace_ledger ON workspace_ledger;
CREATE POLICY tenant_isolation_workspace_ledger ON workspace_ledger
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE collab_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE collab_snapshots FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_collab_snapshots ON collab_snapshots;
CREATE POLICY tenant_isolation_collab_snapshots ON collab_snapshots
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
