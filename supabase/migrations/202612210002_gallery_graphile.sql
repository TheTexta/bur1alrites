-- Additive, default-off. Apply in one transaction as the gallery function owner.
-- Graphile Worker must be installed in this database before the owner opts in.
create table bur1alrites_private.gallery_graphile_switch (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false
);
insert into bur1alrites_private.gallery_graphile_switch default values;
alter table bur1alrites_private.gallery_graphile_switch enable row level security;
revoke all on bur1alrites_private.gallery_graphile_switch from public, anon, authenticated, service_role;

alter table bur1alrites_private.gallery_processing
  add column graphile_state text check (graphile_state in ('queued', 'running', 'failed', 'succeeded')),
  add column graphile_job_id bigint,
  add column graphile_attempt_tokens uuid[] not null default '{}',
  add constraint gallery_processing_graphile_ticket
    check ((graphile_state is null) = (graphile_job_id is null)),
  add constraint gallery_processing_graphile_no_lease
    check (graphile_state is null or lease_token is null);

create or replace function public.enqueue_gallery_processing(session_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  use_graphile boolean;
  item public.gallery_items;
  enqueued_id bigint;
begin
  select enabled into strict use_graphile
    from bur1alrites_private.gallery_graphile_switch for share;
  select * into item from public.gallery_items where upload_session_id = session_id
    for no key update;
  if not found then raise exception 'Gallery upload reservation not found'; end if;
  if item.status = 'archived' or (use_graphile and item.status = 'published') then return; end if;

  insert into bur1alrites_private.gallery_processing (gallery_id, upload_session_id)
    values (item.id, session_id)
    on conflict (gallery_id) do nothing
    returning gallery_id into enqueued_id;

  -- Retried finalization (including after a lost response) never refreshes a job.
  if use_graphile and enqueued_id is not null then
    update bur1alrites_private.gallery_processing set
      graphile_state = 'queued',
      graphile_job_id = (graphile_worker.add_job('dextery_gallery', json_build_object('id', enqueued_id::text),
        queue_name := 'dextery-heavy', max_attempts := 5)).id
      where gallery_id = enqueued_id;
    if item.status = 'failed' then
      update public.gallery_items set status = 'processing', processing_error = null
        where id = enqueued_id;
    end if;
  end if;
end;
$$;

create or replace function public.claim_gallery_processing()
returns table (
  gallery_id bigint, slug text, extension text, upload_session_id uuid,
  status text, lease_token uuid, attempts integer
)
language plpgsql security definer set search_path = ''
as $$
declare
  use_graphile boolean;
  job_id bigint;
  claim_time timestamptz;
begin
  select enabled into strict use_graphile
    from bur1alrites_private.gallery_graphile_switch for share;
  if use_graphile then return; end if;

  -- Preserve the existing single-lease consumer while the Graphile switch is off.
  perform pg_catalog.pg_advisory_xact_lock(2087104201, 1);
  claim_time := clock_timestamp();
  if exists (
    select 1 from bur1alrites_private.gallery_processing j
    where j.completed_at is null and j.lease_until > claim_time
  ) then return; end if;
  select j.gallery_id into job_id
    from bur1alrites_private.gallery_processing j
    where j.graphile_state is null and j.completed_at is null and j.available_at <= claim_time
      and (j.lease_until is null or j.lease_until <= claim_time)
    order by j.available_at, j.gallery_id
    limit 1 for update skip locked;
  if job_id is null then return; end if;
  return query
    with claimed as (
      update bur1alrites_private.gallery_processing j
      set lease_token = pg_catalog.gen_random_uuid(),
          lease_until = claim_time + interval '120 seconds', attempts = j.attempts + 1
      where j.gallery_id = job_id returning j.*
    )
    select j.gallery_id, g.slug, g.extension, j.upload_session_id,
      g.status, j.lease_token, j.attempts
    from claimed j join public.gallery_items g on g.id = j.gallery_id;
end;
$$;

create function public.start_graphile_gallery(job_id bigint, token uuid)
returns table (
  gallery_id bigint, slug text, extension text, upload_session_id uuid,
  status text, lease_token uuid, attempts integer
)
language plpgsql security definer set search_path = ''
as $$
declare
  use_graphile boolean;
  item public.gallery_items;
  job bur1alrites_private.gallery_processing;
begin
  select enabled into strict use_graphile
    from bur1alrites_private.gallery_graphile_switch for share;
  if not use_graphile or token is null then return; end if;

  select * into item from public.gallery_items where id = job_id for no key update;
  if not found then return; end if;
  select * into job from bur1alrites_private.gallery_processing j where j.gallery_id = job_id;
  if not found or job.graphile_state is null or job.graphile_state not in ('queued', 'running') then
    return;
  end if;

  -- Graphile owns execution and crash recovery. A new invocation may replace a
  -- crashed attempt; an old token cannot be replayed after that replacement.
  if token = any(job.graphile_attempt_tokens) then
    if job.graphile_state <> 'running' or token <> job.graphile_attempt_tokens[cardinality(job.graphile_attempt_tokens)] then
      return;
    end if;
  else
    update bur1alrites_private.gallery_processing j set
      graphile_state = 'running',
      graphile_attempt_tokens = array_append(j.graphile_attempt_tokens, token),
      attempts = j.attempts + 1
      where j.gallery_id = job_id returning j.* into job;
    if item.status <> 'archived' then
      update public.gallery_items set status = 'processing', processing_error = null
        where id = job_id returning * into item;
    end if;
  end if;
  -- lease_token is the existing wire field; it has no time limit in Graphile.
  return query select item.id, item.slug, item.extension, item.upload_session_id,
    item.status, token, job.attempts;
end;
$$;

create function public.finish_graphile_gallery(job_id bigint, token uuid, succeeded boolean, terminal boolean)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
  use_graphile boolean;
begin
  if succeeded is null or terminal is null then raise exception 'A processing result is required'; end if;
  select enabled into strict use_graphile
    from bur1alrites_private.gallery_graphile_switch for share;
  if not use_graphile or token is null then return false; end if;

  perform 1 from public.gallery_items where id = job_id for no key update;
  if not found then return false; end if;
  update bur1alrites_private.gallery_processing j set
    graphile_state = case when succeeded then 'succeeded' when terminal then 'failed' else 'queued' end,
    completed_at = case when succeeded or terminal then clock_timestamp() end
    where j.gallery_id = job_id and j.graphile_state = 'running'
      and j.graphile_attempt_tokens[cardinality(j.graphile_attempt_tokens)] = token;
  if not found then return false; end if;

  update public.gallery_items set
    status = case when succeeded then 'published' when terminal then 'failed' else 'processing' end,
    processing_error = case when not succeeded and terminal then 'Video processing could not be completed.' end
    where id = job_id and status <> 'archived';
  return true;
end;
$$;

create or replace function public.gallery_processing_scan_exclusions()
returns jsonb
language sql security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('slug', g.slug, 'extension', g.extension)), '[]'::jsonb)
  from bur1alrites_private.gallery_processing j
  join public.gallery_items g on g.id = j.gallery_id
  where (j.graphile_state is null and j.completed_at is null)
    or j.graphile_state in ('queued', 'running', 'failed');
$$;

-- Existing heartbeats continue to describe only the legacy queue.
create or replace function public.gallery_processing_queue_stats()
returns jsonb language sql security definer set search_path = ''
as $$
  with measured as materialized (select clock_timestamp() as sampled_at),
  pending as (
    select
      (j.lease_until > m.sampled_at) is true as leased,
      (j.lease_until <= m.sampled_at) is true as expired,
      j.available_at <= m.sampled_at as due,
      floor(extract(epoch from (m.sampled_at - j.available_at)) * 1000)::bigint as wait_ms
    from bur1alrites_private.gallery_processing j cross join measured m
    where j.graphile_state is null and j.completed_at is null
  )
  select jsonb_build_object(
    'depth', count(*),
    'runnable', count(*) filter (where not leased and due),
    'delayed', count(*) filter (where not leased and not due),
    'leased', count(*) filter (where leased),
    'expired_leases', count(*) filter (where expired),
    'oldest_wait_ms', max(wait_ms) filter (where not leased and due)
  ) from pending;
$$;

-- Operator-only: drain the legacy consumer before enabling. Stop and confirm
-- the active encoder and FFmpeg children are dead before switching either way.
create function bur1alrites_private.set_gallery_graphile_enabled(enable boolean)
returns void language plpgsql set search_path = ''
as $$
declare was_enabled boolean;
begin
  select enabled into strict was_enabled
    from bur1alrites_private.gallery_graphile_switch for update;
  if enable is not distinct from was_enabled then return; end if;
  if enable then
    if to_regprocedure('graphile_worker.add_job(text,json,text,timestamptz,integer,text,integer,text[],text)') is null
      or to_regclass('graphile_worker.jobs') is null then
      raise exception 'Install Graphile Worker in this database first';
    end if;
    if exists (select 1 from bur1alrites_private.gallery_processing
      where graphile_state is null and completed_at is null) then
      raise exception 'Drain legacy gallery jobs before enabling Graphile';
    end if;
  else
    -- Keep terminal outcomes. Interrupted jobs become legacy jobs; retained
    -- Graphile messages for them are stale even if Graphile is enabled again.
    update bur1alrites_private.gallery_processing
      set graphile_state = null, graphile_job_id = null, available_at = clock_timestamp(), attempts = 0
      where graphile_state in ('queued', 'running');
  end if;
  update bur1alrites_private.gallery_graphile_switch set enabled = enable;
end;
$$;

-- Recover a crash on the last attempt, even if its start RPC never committed.
-- Only the current, unlocked, exhausted dispatch counts as evidence. Graphile
-- cannot claim that ticket again unless an operator explicitly reschedules it.
create function bur1alrites_private.reconcile_graphile_gallery(item_id bigint, ticket_id bigint)
returns boolean language plpgsql set search_path = ''
as $$
declare use_graphile boolean;
begin
  select enabled into strict use_graphile
    from bur1alrites_private.gallery_graphile_switch for share;
  if not use_graphile then return false; end if;
  perform 1 from public.gallery_items where id = item_id for no key update;
  if not found then return false; end if;

  update bur1alrites_private.gallery_processing j
    set graphile_state = 'failed', completed_at = clock_timestamp()
    where j.gallery_id = item_id and j.graphile_job_id = ticket_id
      and j.graphile_state in ('queued', 'running')
      and exists (
        select 1 from graphile_worker.jobs ticket
        where ticket.id = ticket_id and ticket.task_identifier = 'dextery_gallery'
          and ticket.queue_name = 'dextery-heavy'
          and ticket.locked_at is null and ticket.locked_by is null
          and ticket.attempts >= ticket.max_attempts
      );
  if not found then return false; end if;

  update public.gallery_items set status = 'failed', processing_error = 'Video processing could not be completed.'
    where id = item_id and status <> 'archived';
  return true;
end;
$$;

-- Operator-only, after a terminal Graphile failure. The lock and state check
-- prevent duplicate retries, including retries after a lost SQL response.
create function bur1alrites_private.retry_graphile_gallery(job_id bigint)
returns boolean language plpgsql set search_path = ''
as $$
declare use_graphile boolean;
begin
  select enabled into strict use_graphile
    from bur1alrites_private.gallery_graphile_switch for share;
  if not use_graphile then return false; end if;
  perform 1 from public.gallery_items where id = job_id and status = 'failed' for no key update;
  if not found then return false; end if;
  update bur1alrites_private.gallery_processing j
    set graphile_state = 'queued', completed_at = null, attempts = 0,
        graphile_job_id = (graphile_worker.add_job('dextery_gallery', json_build_object('id', job_id::text),
          queue_name := 'dextery-heavy', max_attempts := 5)).id
    where j.gallery_id = job_id and j.graphile_state = 'failed'
      and not exists (
        select 1 from graphile_worker.jobs ticket
        where ticket.id = j.graphile_job_id
          and (ticket.locked_at is not null or ticket.locked_by is not null or ticket.attempts < ticket.max_attempts)
      );
  if not found then return false; end if;
  update public.gallery_items set status = 'processing', processing_error = null where id = job_id;
  return true;
end;
$$;

revoke all on function public.start_graphile_gallery(bigint, uuid) from public, anon, authenticated;
revoke all on function public.finish_graphile_gallery(bigint, uuid, boolean, boolean) from public, anon, authenticated;
grant execute on function public.start_graphile_gallery(bigint, uuid) to service_role;
grant execute on function public.finish_graphile_gallery(bigint, uuid, boolean, boolean) to service_role;
revoke all on function bur1alrites_private.set_gallery_graphile_enabled(boolean) from public, anon, authenticated, service_role;
revoke all on function bur1alrites_private.reconcile_graphile_gallery(bigint, bigint) from public, anon, authenticated, service_role;
revoke all on function bur1alrites_private.retry_graphile_gallery(bigint) from public, anon, authenticated, service_role;

do $$
declare signature text;
begin
  foreach signature in array array[
    'public.start_graphile_gallery(bigint,uuid)',
    'public.finish_graphile_gallery(bigint,uuid,boolean,boolean)'
  ] loop
    if has_function_privilege('anon', signature, 'EXECUTE')
      or has_function_privilege('authenticated', signature, 'EXECUTE')
      or not has_function_privilege('service_role', signature, 'EXECUTE') then
      raise exception 'Gallery Graphile RPC privileges are unsafe';
    end if;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
