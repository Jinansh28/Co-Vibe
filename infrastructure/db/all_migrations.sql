-- ==============================================================================
-- Co-Vibe Complete Database Schema Migration (001 - 012)
-- Target: Supabase PostgreSQL (SQL Editor)
-- Instructions: Copy and run this entire script in Supabase SQL Editor
-- Note: auth.users is already provided and managed by Supabase Auth
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 0. Schema Migrations Tracking Table
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.schema_migrations (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 1. Helper: updated_at Trigger Function
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ------------------------------------------------------------------------------
-- 2. Migration 001: Users, Projects, Project Members
-- ------------------------------------------------------------------------------

-- Users table (profiles mapped to Supabase auth.users)
CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT,
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Projects table
CREATE TABLE IF NOT EXISTS public.projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Project Members join table
CREATE TABLE IF NOT EXISTS public.project_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_project_members_project_user UNIQUE (project_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_users_auth_user_id ON public.users(auth_user_id);
CREATE INDEX IF NOT EXISTS idx_projects_owner_id ON public.projects(owner_id);
CREATE INDEX IF NOT EXISTS idx_project_members_project_id ON public.project_members(project_id);
CREATE INDEX IF NOT EXISTS idx_project_members_user_id ON public.project_members(user_id);

CREATE OR REPLACE TRIGGER set_users_updated_at
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE TRIGGER set_projects_updated_at
  BEFORE UPDATE ON public.projects
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE TRIGGER set_project_members_updated_at
  BEFORE UPDATE ON public.project_members
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------------------------
-- 3. Migration 002: Workspaces and Repositories
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  active_branch TEXT NOT NULL DEFAULT 'main',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.repositories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'github',
  owner_name TEXT NOT NULL,
  repo_name TEXT NOT NULL,
  clone_url TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_repositories_project_owner_repo UNIQUE (project_id, owner_name, repo_name)
);

CREATE INDEX IF NOT EXISTS idx_workspaces_project_id ON public.workspaces(project_id);
CREATE INDEX IF NOT EXISTS idx_repositories_project_id ON public.repositories(project_id);

CREATE OR REPLACE TRIGGER set_workspaces_updated_at
  BEFORE UPDATE ON public.workspaces
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE TRIGGER set_repositories_updated_at
  BEFORE UPDATE ON public.repositories
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------------------------
-- 4. Migration 003: Collaboration Sessions
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.collaboration_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  connected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  disconnected_at TIMESTAMPTZ,
  CONSTRAINT uq_collaboration_sessions_workspace_client UNIQUE (workspace_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_collaboration_sessions_workspace_id ON public.collaboration_sessions(workspace_id);
CREATE INDEX IF NOT EXISTS idx_collaboration_sessions_user_id ON public.collaboration_sessions(user_id);

-- ------------------------------------------------------------------------------
-- 5. Migration 004: Agent Execution Schema
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  model TEXT NOT NULL,
  system_prompt TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.agent_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  agent_id UUID REFERENCES public.agents(id) ON DELETE SET NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('created', 'planning', 'executing', 'validating', 'needs_fix', 'awaiting_review', 'accepted', 'rejected', 'failed', 'completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.agent_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES public.agent_tasks(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'running',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.tool_calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES public.agent_runs(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  arguments JSONB NOT NULL DEFAULT '{}'::jsonb,
  result TEXT,
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_tasks_workspace_id ON public.agent_tasks(workspace_id);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_agent_id ON public.agent_tasks(agent_id);
CREATE INDEX IF NOT EXISTS idx_agent_runs_task_id ON public.agent_runs(task_id);
CREATE INDEX IF NOT EXISTS idx_tool_calls_run_id ON public.tool_calls(run_id);

CREATE OR REPLACE TRIGGER set_agents_updated_at
  BEFORE UPDATE ON public.agents
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE TRIGGER set_agent_tasks_updated_at
  BEFORE UPDATE ON public.agent_tasks
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE TRIGGER set_agent_runs_updated_at
  BEFORE UPDATE ON public.agent_runs
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE TRIGGER set_tool_calls_updated_at
  BEFORE UPDATE ON public.tool_calls
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------------------------
-- 6. Migration 005: Change Sets & AI Conversations
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.change_sets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES public.agent_tasks(id) ON DELETE CASCADE,
  run_id UUID REFERENCES public.agent_runs(id) ON DELETE CASCADE,
  base_revision TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected', 'stale', 'conflicted')) DEFAULT 'pending',
  patch TEXT NOT NULL,
  changed_files JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.ai_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES public.agent_tasks(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
  content TEXT NOT NULL,
  tool_calls JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_change_sets_task_id ON public.change_sets(task_id);
CREATE INDEX IF NOT EXISTS idx_change_sets_run_id ON public.change_sets(run_id);
CREATE INDEX IF NOT EXISTS idx_ai_conversations_task_id ON public.ai_conversations(task_id);

CREATE OR REPLACE TRIGGER set_change_sets_updated_at
  BEFORE UPDATE ON public.change_sets
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE TRIGGER set_ai_conversations_updated_at
  BEFORE UPDATE ON public.ai_conversations
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------------------------
-- 7. Migration 006: Audit Logs
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID REFERENCES public.projects(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  event_type VARCHAR(255) NOT NULL,
  target_type VARCHAR(255) NOT NULL,
  target_id VARCHAR(255),
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_project_id ON public.audit_logs(project_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_workspace_id ON public.audit_logs(workspace_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_id ON public.audit_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_event_type ON public.audit_logs(event_type);

-- ------------------------------------------------------------------------------
-- 8. Migration 007: Join Code Column & Index
-- ------------------------------------------------------------------------------

ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS join_code TEXT UNIQUE;
CREATE INDEX IF NOT EXISTS idx_projects_join_code ON public.projects(join_code);

-- ------------------------------------------------------------------------------
-- 9. Migration 008: Encrypted GitHub OAuth Tokens (AUTH-03)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.github_oauth_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  github_username TEXT,
  encrypted_token TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  scope TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_github_oauth_tokens_user_id UNIQUE (user_id)
);

CREATE INDEX IF NOT EXISTS idx_github_oauth_tokens_user_id ON public.github_oauth_tokens(user_id);

CREATE OR REPLACE TRIGGER set_github_oauth_tokens_updated_at
  BEFORE UPDATE ON public.github_oauth_tokens
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------------------------
-- 10. Migration 009: Enable Row Level Security
-- ------------------------------------------------------------------------------

-- The Worker uses a server-only service role. Direct client access must be denied
-- by default, including on freshly provisioned Supabase databases.
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repositories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.collaboration_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tool_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.change_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.github_oauth_tokens ENABLE ROW LEVEL SECURITY;

-- ------------------------------------------------------------------------------
-- 11. Migration 010: Data API Grants
-- ------------------------------------------------------------------------------

-- New Supabase projects no longer grant table access automatically. A role that bypasses row-level
-- security still needs these grants. Plain PostgreSQL has no such roles, so nothing happens there.
-- A later migration that adds a table must add its own grant.

DO $$
DECLARE
  tables CONSTANT TEXT := 'public.users, public.projects, public.project_members, '
    'public.workspaces, public.repositories, public.collaboration_sessions, public.agents, '
    'public.agent_tasks, public.agent_runs, public.tool_calls, public.change_sets, '
    'public.ai_conversations, public.audit_logs, public.github_oauth_tokens';
  client_role TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT USAGE ON SCHEMA public TO service_role;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO service_role', tables);
  END IF;

  FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = client_role) THEN
      EXECUTE format('REVOKE ALL ON %s, public.schema_migrations FROM %I', tables, client_role);
    END IF;
  END LOOP;
END
$$;

-- ------------------------------------------------------------------------------
-- 12. Migration 011: Durable Runs and Decisions
-- ------------------------------------------------------------------------------

-- It only adds values and nullable columns, so a Worker from before it keeps working.
-- No table is new, so no grant is needed.

-- 1. A task can be cancelled, or its result can be unknown for now.
ALTER TABLE public.agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_status_check;
ALTER TABLE public.agent_tasks ADD CONSTRAINT agent_tasks_status_check CHECK (status IN (
  'created', 'planning', 'executing', 'validating', 'needs_fix', 'awaiting_review', 'accepted',
  'rejected', 'failed', 'completed', 'cancelled', 'interrupted'
));

-- 2. Who started a run, because only that person's computer can stop it, and when they asked for it.
ALTER TABLE public.agent_runs
  ADD COLUMN IF NOT EXISTS started_by UUID REFERENCES public.users(auth_user_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancel_requested_at TIMESTAMPTZ;

-- 3. An approved change is `applying` until the result is confirmed, and records who approved it.
ALTER TABLE public.change_sets DROP CONSTRAINT IF EXISTS change_sets_status_check;
ALTER TABLE public.change_sets ADD CONSTRAINT change_sets_status_check CHECK (status IN (
  'pending', 'applying', 'accepted', 'rejected', 'stale', 'conflicted'
));
ALTER TABLE public.change_sets
  ADD COLUMN IF NOT EXISTS decided_by UUID REFERENCES public.users(auth_user_id) ON DELETE SET NULL;

-- ------------------------------------------------------------------------------
-- 13. Migration 012: Agent Operations
-- ------------------------------------------------------------------------------

-- The Worker checks the same rules. The trigger makes them hold for every writer and at the same
-- moment: it locks the run, so a cancellation and a start cannot both succeed.
-- It adds one table and changes no existing row, so a Worker from before it keeps working.

CREATE TABLE IF NOT EXISTS public.agent_operations (
  id UUID PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  task_id UUID NOT NULL REFERENCES public.agent_tasks(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES public.agent_runs(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL REFERENCES public.users(auth_user_id) ON DELETE CASCADE,
  runtime_id TEXT NOT NULL,
  -- The exact operation, as the digest covers it.
  proposal JSONB NOT NULL,
  digest TEXT NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  category TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'denied', 'approved', 'rejected', 'expired', 'cancelled',
    'executing', 'succeeded', 'failed', 'stopped', 'unknown'
  )),
  expires_at TIMESTAMPTZ NOT NULL,
  decided_by UUID REFERENCES public.users(auth_user_id) ON DELETE CASCADE,
  decided_at TIMESTAMPTZ,
  claim_id UUID,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  exit_code INTEGER,
  output TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_operations_task ON public.agent_operations(task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_agent_operations_workspace ON public.agent_operations(workspace_id);
-- A person is asked one question at a time.
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_operations_open
  ON public.agent_operations(run_id) WHERE status IN ('pending', 'approved', 'executing');

CREATE OR REPLACE FUNCTION public.guard_agent_operation() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  run public.agent_runs%ROWTYPE;
  allowed CONSTANT JSONB := '{
    "pending": ["approved", "rejected", "expired", "cancelled"],
    "approved": ["executing", "expired", "cancelled"],
    "executing": ["succeeded", "failed", "stopped", "unknown"],
    "unknown": ["succeeded", "failed", "stopped"]
  }';
BEGIN
  NEW.updated_at := NOW();
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('pending', 'denied') OR NEW.decided_by IS NOT NULL
      OR NEW.decided_at IS NOT NULL OR NEW.claim_id IS NOT NULL OR NEW.started_at IS NOT NULL
      OR NEW.finished_at IS NOT NULL THEN
      RAISE EXCEPTION 'A new operation has no decision and no result' USING ERRCODE = 'CVOP1';
    END IF;
    NEW.created_at := NOW();
    NEW.expires_at := NOW() + INTERVAL '30 minutes';
  ELSE
    IF (NEW.id, NEW.workspace_id, NEW.task_id, NEW.run_id, NEW.requested_by, NEW.runtime_id,
        NEW.proposal, NEW.digest, NEW.category, NEW.reason, NEW.created_at)
      IS DISTINCT FROM
       (OLD.id, OLD.workspace_id, OLD.task_id, OLD.run_id, OLD.requested_by, OLD.runtime_id,
        OLD.proposal, OLD.digest, OLD.category, OLD.reason, OLD.created_at) THEN
      RAISE EXCEPTION 'A saved operation cannot be changed' USING ERRCODE = 'CVOP1';
    END IF;
    IF NEW.status = OLD.status OR NOT COALESCE(allowed -> OLD.status ? NEW.status, FALSE) THEN
      RAISE EXCEPTION 'An operation cannot go from % to %', OLD.status, NEW.status
        USING ERRCODE = 'CVOP1';
    END IF;

    -- Only the step that sets a value may change it.
    IF NEW.status IN ('approved', 'rejected') THEN
      IF NEW.decided_by IS DISTINCT FROM OLD.requested_by THEN
        RAISE EXCEPTION 'Only the person who started the run can decide' USING ERRCODE = 'CVOP1';
      END IF;
      NEW.decided_at := NOW();
    ELSIF (NEW.decided_by, NEW.decided_at) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at) THEN
      RAISE EXCEPTION 'A decision cannot be changed' USING ERRCODE = 'CVOP1';
    END IF;
    IF NEW.status = 'executing' THEN
      IF NEW.claim_id IS NULL THEN
        RAISE EXCEPTION 'A start needs a claim' USING ERRCODE = 'CVOP1';
      END IF;
      NEW.started_at := NOW();
    ELSIF (NEW.claim_id, NEW.started_at) IS DISTINCT FROM (OLD.claim_id, OLD.started_at) THEN
      RAISE EXCEPTION 'A claim cannot be changed' USING ERRCODE = 'CVOP1';
    END IF;
    IF NEW.status IN ('succeeded', 'failed', 'stopped') THEN
      NEW.finished_at := NOW();
    ELSIF NEW.finished_at IS DISTINCT FROM OLD.finished_at THEN
      RAISE EXCEPTION 'An operation without a result has no end' USING ERRCODE = 'CVOP1';
    END IF;

    IF NEW.status IN ('approved', 'executing') AND OLD.expires_at <= clock_timestamp() THEN
      RAISE EXCEPTION 'The time for this step is over' USING ERRCODE = 'CVOP1';
    END IF;
    IF NEW.status = 'expired' AND OLD.expires_at > clock_timestamp() THEN
      RAISE EXCEPTION 'The time for this step is not over' USING ERRCODE = 'CVOP1';
    END IF;
    NEW.expires_at := CASE
      WHEN NEW.status = 'approved' THEN clock_timestamp() + INTERVAL '2 minutes'
      ELSE OLD.expires_at
    END;
  END IF;

  -- A cancellation updates the same row, so one of the two waits and then sees the other.
  IF NEW.status IN ('pending', 'approved', 'executing') THEN
    SELECT * INTO run FROM public.agent_runs WHERE id = NEW.run_id FOR UPDATE;
    IF run.id IS NULL OR run.task_id <> NEW.task_id
      OR run.started_by IS DISTINCT FROM NEW.requested_by THEN
      RAISE EXCEPTION 'The run belongs to somebody else' USING ERRCODE = 'CVOP1';
    END IF;
    IF run.completed_at IS NOT NULL OR run.cancel_requested_at IS NOT NULL THEN
      RAISE EXCEPTION 'The run has ended or is being cancelled' USING ERRCODE = 'CVOP1';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

/* In the same transaction as the change, so neither exists without the other. */
CREATE OR REPLACE FUNCTION public.audit_agent_operation() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public.audit_logs
    (project_id, workspace_id, user_id, event_type, target_type, target_id, metadata)
  SELECT w.project_id, w.id,
    (SELECT u.id FROM public.users u WHERE u.auth_user_id = COALESCE(NEW.decided_by, NEW.requested_by)),
    'agent_operation.' || NEW.status, 'agent_operation', NEW.id::text,
    jsonb_build_object('digest', NEW.digest, 'category', NEW.category, 'run_id', NEW.run_id,
      'claim_id', NEW.claim_id, 'exit_code', NEW.exit_code)
  FROM public.workspaces w WHERE w.id = NEW.workspace_id;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS guard_agent_operation ON public.agent_operations;
CREATE TRIGGER guard_agent_operation BEFORE INSERT OR UPDATE ON public.agent_operations
  FOR EACH ROW EXECUTE FUNCTION public.guard_agent_operation();
DROP TRIGGER IF EXISTS audit_agent_operation ON public.agent_operations;
CREATE TRIGGER audit_agent_operation AFTER INSERT OR UPDATE ON public.agent_operations
  FOR EACH ROW EXECUTE FUNCTION public.audit_agent_operation();

ALTER TABLE public.agent_operations ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  client_role TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_operations TO service_role;
  END IF;
  FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = client_role) THEN
      EXECUTE format('REVOKE ALL ON public.agent_operations FROM %I', client_role);
    END IF;
  END LOOP;
END
$$;

-- ------------------------------------------------------------------------------
-- 14. Record All Migrations as Applied
-- ------------------------------------------------------------------------------

INSERT INTO public.schema_migrations (name) VALUES
  ('001_initial_schema.sql'),
  ('002_workspaces_repos.sql'),
  ('003_collaboration_sessions.sql'),
  ('004_agent_execution.sql'),
  ('005_changesets_conversations.sql'),
  ('006_runtimes_git_audit.sql'),
  ('007_project_join_code.sql'),
  ('008_github_oauth_tokens.sql'),
  ('009_enable_row_level_security.sql'),
  ('010_data_api_grants.sql'),
  ('011_durable_runs_and_decisions.sql'),
  ('012_agent_operations.sql')
ON CONFLICT (name) DO NOTHING;
