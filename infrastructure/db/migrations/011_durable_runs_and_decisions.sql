-- Migration: 011_durable_runs_and_decisions.sql
-- Description: Save cancellation requests and review decisions before they take effect (TASK-062).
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
