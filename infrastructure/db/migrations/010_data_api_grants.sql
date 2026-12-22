-- Migration: 010_data_api_grants.sql
-- Description: Give the Worker's server role access to each application table, and public keys none.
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
