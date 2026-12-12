-- Apply as the owning database role, before enabling HLS_JOBS_ENABLED.
-- Run the entire migration in one transaction (including grant verification).
-- One durable readiness/lease record per immutable gallery upload, not a general
-- queue. A reservation alone is NOT ready: only the server's verified promotion
-- path calls enqueue. No change to public catalogue statuses or public policies.
create schema if not exists bur1alrites_private;
revoke all on schema bur1alrites_private from public, anon, authenticated;

create table bur1alrites_private.gallery_processing (
  gallery_id bigint primary key references public.gallery_items(id) on delete cascade,
  upload_session_id uuid not null unique,
  created_at timestamptz not null default now(),
  available_at timestamptz not null default now(),
  attempts integer not null default 0 check (attempts >= 0),
  lease_token uuid,
  lease_until timestamptz,
  completed_at timestamptz,
  check ((lease_token is null) = (lease_until is null)),
  check (completed_at is null or lease_token is null)
);
alter table bur1alrites_private.gallery_processing enable row level security;
revoke all on bur1alrites_private.gallery_processing from public, anon, authenticated, service_role;
create index gallery_processing_ready
  on bur1alrites_private.gallery_processing (available_at, gallery_id)
  where completed_at is null;

create function public.enqueue_gallery_processing(session_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare item public.gallery_items;
begin
  select * into item from public.gallery_items where upload_session_id = session_id;
  if not found then raise exception 'Gallery upload reservation not found'; end if;
  if item.status = 'archived' then return; end if;
  insert into bur1alrites_private.gallery_processing (gallery_id, upload_session_id)
    values (item.id, session_id)
    on conflict (gallery_id) do nothing;
  -- Duplicate finalization does not reset attempts, backoff, a live lease, or a
  -- completed record. Publication/fingerprint reuse is owned by the processor.
end;
$$;

create function public.claim_gallery_processing()
returns table (
  gallery_id bigint, slug text, extension text, upload_session_id uuid,
  status text, lease_token uuid, attempts integer
)
language plpgsql security definer set search_path = ''
as $$
declare
  job_id bigint;
  claim_time timestamptz;
begin
  -- Serialize claims, and permit only one live job lease across this site.
  -- This is NOT R2 write fencing: still run exactly ONE encoder, including
  -- legacy scanners. Stop/confirm the old process dead before replacement.
  perform pg_catalog.pg_advisory_xact_lock(2087104201, 1);
  claim_time := clock_timestamp();
  if exists (
    select 1 from bur1alrites_private.gallery_processing j
    where j.completed_at is null and j.lease_until > claim_time
  ) then return; end if;
  select j.gallery_id into job_id
    from bur1alrites_private.gallery_processing j
    where j.completed_at is null and j.available_at <= claim_time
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

create function public.renew_gallery_processing(job_id bigint, token uuid)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare changed integer;
begin
  update bur1alrites_private.gallery_processing
    set lease_until = clock_timestamp() + interval '120 seconds'
    where gallery_id = job_id and lease_token = token
      and lease_until > clock_timestamp() and completed_at is null;
  get diagnostics changed = row_count;
  return changed = 1;
end;
$$;

create function public.finish_gallery_processing(job_id bigint, token uuid, succeeded boolean)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare changed integer;
begin
  if succeeded is null then raise exception 'A processing result is required'; end if;
  update bur1alrites_private.gallery_processing
    set completed_at = case when succeeded then clock_timestamp() else null end,
        -- Retry indefinitely as the legacy scanner did, but cap the delay:
        -- 15, 30, 60, 120, 240, then 300 seconds. Never reset via enqueue.
        available_at = clock_timestamp() + make_interval(secs =>
          least(300, 15 * power(2, least(greatest(attempts - 1, 0), 5)))::integer),
        lease_token = null, lease_until = null
    where gallery_id = job_id and lease_token = token
      and lease_until > clock_timestamp() and completed_at is null;
  get diagnostics changed = row_count;
  return changed = 1;
end;
$$;

-- A set-returning RPC can be silently truncated by PostgREST's row limit.
-- Return one snapshot so a repair scan cannot miss later pending jobs.
create function public.gallery_processing_scan_exclusions()
returns jsonb
language sql security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('slug', g.slug, 'extension', g.extension)), '[]'::jsonb)
  from bur1alrites_private.gallery_processing j
  join public.gallery_items g on g.id = j.gallery_id
  where j.completed_at is null;
$$;

-- Snapshot only: no claim/renew/write or identifiers, including for archived
-- jobs awaiting acknowledgement. Runnable is per-row eligibility, independent
-- of whether the single consumer is busy holding another job's live lease.
create function public.gallery_processing_queue_stats()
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
    where j.completed_at is null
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

revoke all on function public.enqueue_gallery_processing(uuid) from public, anon, authenticated;
revoke all on function public.claim_gallery_processing() from public, anon, authenticated;
revoke all on function public.renew_gallery_processing(bigint, uuid) from public, anon, authenticated;
revoke all on function public.finish_gallery_processing(bigint, uuid, boolean) from public, anon, authenticated;
revoke all on function public.gallery_processing_scan_exclusions() from public, anon, authenticated;
revoke all on function public.gallery_processing_queue_stats() from public, anon, authenticated;
grant execute on function public.enqueue_gallery_processing(uuid) to service_role;
grant execute on function public.claim_gallery_processing() to service_role;
grant execute on function public.renew_gallery_processing(bigint, uuid) to service_role;
grant execute on function public.finish_gallery_processing(bigint, uuid, boolean) to service_role;
grant execute on function public.gallery_processing_scan_exclusions() to service_role;
grant execute on function public.gallery_processing_queue_stats() to service_role;

do $$
declare signature text;
begin
  foreach signature in array array[
    'public.enqueue_gallery_processing(uuid)', 'public.claim_gallery_processing()',
    'public.renew_gallery_processing(bigint,uuid)',
    'public.finish_gallery_processing(bigint,uuid,boolean)',
    'public.gallery_processing_scan_exclusions()', 'public.gallery_processing_queue_stats()'
  ] loop
    if has_function_privilege('anon', signature, 'EXECUTE')
      or has_function_privilege('authenticated', signature, 'EXECUTE')
      or not has_function_privilege('service_role', signature, 'EXECUTE') then
      raise exception 'Gallery processing RPC privileges remain unsafe';
    end if;
  end loop;
  if has_table_privilege('anon', 'bur1alrites_private.gallery_processing', 'SELECT')
    or has_table_privilege('authenticated', 'bur1alrites_private.gallery_processing', 'SELECT')
    or has_table_privilege('service_role', 'bur1alrites_private.gallery_processing', 'SELECT') then
    raise exception 'Gallery processing table must be RPC-only';
  end if;
end;
$$;
notify pgrst, 'reload schema';
