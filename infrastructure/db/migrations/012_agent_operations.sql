-- Migration: 012_agent_operations.sql
-- Description: Save each command of the agent and the decision about it before it runs (TASK-062).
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
