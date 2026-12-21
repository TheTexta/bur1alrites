-- Run after gallery-processing.sql, which supplies pg_temp.assert.
-- Exercise the default-off migration even when the Graphile schema is absent.
do $$
begin
  begin
    perform bur1alrites_private.set_gallery_graphile_enabled(true);
    raise exception 'Expected missing Graphile installation';
  exception when raise_exception then
    if sqlerrm <> 'Install Graphile Worker in this database first' then raise; end if;
  end;
end;
$$;

-- Injectable Graphile contract: assert the actual args and force a failure
-- after insert so the test can prove both sides of the transaction roll back.
create schema graphile_worker;
create table graphile_worker.test_jobs (identifier text, payload jsonb, queue_name text, max_attempts integer);
create function graphile_worker.add_job(
  identifier text, payload json default null, queue_name text default null,
  run_at timestamptz default null, max_attempts integer default null,
  job_key text default null, priority integer default null, flags text[] default null,
  job_key_mode text default 'replace'
) returns void language plpgsql as $$
begin
  insert into graphile_worker.test_jobs values (identifier, payload::jsonb, queue_name, max_attempts);
  if current_setting('test.reject_graphile_job', true) = 'true' then
    raise exception 'Injected Graphile enqueue failure';
  end if;
end;
$$;

select pg_temp.assert(
  (select bool_and(not has_function_privilege(r, f, 'execute'))
   from unnest(array['anon', 'authenticated']) r
   cross join unnest(array['public.start_graphile_gallery(bigint,uuid)',
     'public.finish_graphile_gallery(bigint,uuid,boolean,boolean)']) f),
  'anon and authenticated cannot execute Graphile processing RPCs');
select pg_temp.assert(
  not has_function_privilege('service_role', 'bur1alrites_private.set_gallery_graphile_enabled(boolean)', 'execute')
  and not has_function_privilege('service_role', 'bur1alrites_private.retry_graphile_gallery(bigint)', 'execute')
  and not has_table_privilege('service_role', 'bur1alrites_private.gallery_graphile_switch', 'select'),
  'switch and intentional retry are owner controlled');

insert into public.gallery_items (id, slug, extension, width, height, title, client, type, year, upload_session_id)
values (10001, 'graphile-a', 'mov', 1, 1, 'test', 'test', 'test', '2026', '10000000-0000-0000-0000-000000000001'),
       (10002, 'graphile-b', 'mp4', 1, 1, 'test', 'test', 'test', '2026', '10000000-0000-0000-0000-000000000002'),
       (10003, 'graphile-legacy', 'mov', 1, 1, 'test', 'test', 'test', '2026', '10000000-0000-0000-0000-000000000003');
set role service_role;
select public.enqueue_gallery_processing('10000000-0000-0000-0000-000000000003');
reset role;
select pg_temp.assert((select count(*) = 0 from graphile_worker.test_jobs), 'switch defaults off');
do $$
begin
  begin
    perform bur1alrites_private.set_gallery_graphile_enabled(true);
    raise exception 'Expected legacy drain requirement';
  exception when raise_exception then
    if sqlerrm <> 'Drain legacy gallery jobs before enabling Graphile' then raise; end if;
  end;
end;
$$;
select pg_temp.assert((select public.finish_gallery_processing(gallery_id, lease_token, true)
  from public.claim_gallery_processing()), 'legacy queue remains claimable and finishable');
select bur1alrites_private.set_gallery_graphile_enabled(true);

set local test.reject_graphile_job = 'true';
set role service_role;
do $$
begin
  begin
    perform public.enqueue_gallery_processing('10000000-0000-0000-0000-000000000001');
    raise exception 'Expected Graphile enqueue failure';
  exception when raise_exception then
    if sqlerrm <> 'Injected Graphile enqueue failure' then raise; end if;
  end;
end;
$$;
reset role;
select pg_temp.assert(
  (select count(*) = 0 from graphile_worker.test_jobs)
  and not exists (select 1 from bur1alrites_private.gallery_processing where gallery_id = 10001),
  'enqueue failure rolls back both Graphile and gallery readiness');
set local test.reject_graphile_job = 'false';

set role service_role;
select public.enqueue_gallery_processing('10000000-0000-0000-0000-000000000001');
select public.enqueue_gallery_processing('10000000-0000-0000-0000-000000000001');
select public.enqueue_gallery_processing('10000000-0000-0000-0000-000000000002');
select pg_temp.assert((select count(*) = 0 from public.claim_gallery_processing()), 'legacy scheduler cannot claim Graphile work');
select pg_temp.assert((public.gallery_processing_queue_stats() ->> 'depth')::int = 0, 'legacy statistics omit Graphile jobs');
select pg_temp.assert((select count(*) = 0 from public.start_graphile_gallery(10003, gen_random_uuid())), 'legacy ID is stale');
select pg_temp.assert((select count(*) = 0 from public.start_graphile_gallery(-1, gen_random_uuid())), 'unknown ID is stale');
select pg_temp.assert(
  (select (gallery_id, slug, extension, upload_session_id, status, lease_token, attempts) =
    (10002::bigint, 'graphile-b', 'mp4', '10000000-0000-0000-0000-000000000002'::uuid, 'processing',
      '20000000-0000-0000-0000-000000000001'::uuid, 1)
   from public.start_graphile_gallery(10002, '20000000-0000-0000-0000-000000000001')),
   'start returns the exact requested job and legacy-shaped wire row');
select pg_temp.assert(
  (select attempts = 1 from public.start_graphile_gallery(10002, '20000000-0000-0000-0000-000000000001')),
  'same live token is idempotent');
select pg_temp.assert(
  (select attempts = 2 from public.start_graphile_gallery(10002, '20000000-0000-0000-0000-000000000002')),
  'a new Graphile invocation recovers an interrupted attempt');
select pg_temp.assert(
  (select count(*) = 0 from public.start_graphile_gallery(10002, '20000000-0000-0000-0000-000000000001'))
  and not public.finish_graphile_gallery(10002, '20000000-0000-0000-0000-000000000001', true, false),
  'superseded tokens can neither start nor finish');
select pg_temp.assert(
  public.finish_graphile_gallery(10002, '20000000-0000-0000-0000-000000000002', false, false),
  'retry outcome accepted');
select pg_temp.assert(
  (select status = 'processing' and processing_error is null from public.gallery_items where id = 10002)
  and (select count(*) = 0 from public.start_graphile_gallery(10002, '20000000-0000-0000-0000-000000000002')),
  'retry stays processing and the spent token cannot restart');
select pg_temp.assert(
  public.gallery_processing_scan_exclusions() @> '[{"slug":"graphile-a","extension":"mov"},{"slug":"graphile-b","extension":"mp4"}]',
  'queued and retrying Graphile items are excluded from scans');
reset role;
select pg_temp.assert(
  (select count(*) = 2 and bool_and(identifier = 'dextery_gallery' and queue_name = 'dextery-heavy' and max_attempts = 5)
   and jsonb_agg(payload order by (payload->>'id')::bigint) = '[{"id":10001},{"id":10002}]'
   from graphile_worker.test_jobs),
  'one named Graphile job per promotion, with the agreed payload/queue/attempts; failure does not reschedule in SQL');
select pg_temp.assert(
  (select attempts = 0 and graphile_state = 'queued' from bur1alrites_private.gallery_processing where gallery_id = 10001),
  'targeted start never touches an earlier job');

set role service_role;
select * from public.start_graphile_gallery(10002, '20000000-0000-0000-0000-000000000003');
select pg_temp.assert(
  public.finish_graphile_gallery(10002, '20000000-0000-0000-0000-000000000003', false, true),
  'terminal failure accepted');
select public.enqueue_gallery_processing('10000000-0000-0000-0000-000000000002');
select pg_temp.assert(
  (select status = 'failed' and processing_error is not null from public.gallery_items where id = 10002)
  and public.gallery_processing_scan_exclusions() @> '[{"slug":"graphile-b","extension":"mp4"}]'
  and (select count(*) = 0 from public.start_graphile_gallery(10002, gen_random_uuid())),
  'terminal failure blocks implicit retries and scanner takeover');
reset role;
select pg_temp.assert(bur1alrites_private.retry_graphile_gallery(10002), 'explicit retry adds a new dispatch');
select pg_temp.assert(not bur1alrites_private.retry_graphile_gallery(10002), 'duplicate explicit retry is refused');
select pg_temp.assert((select count(*) = 3 from graphile_worker.test_jobs), 'exactly one intentional retry dispatched');

set role service_role;
select pg_temp.assert((select attempts = 1 from public.start_graphile_gallery(10002, '20000000-0000-0000-0000-000000000004')),
  'explicit retry starts a new attempt series');
select pg_temp.assert(public.finish_graphile_gallery(10002, '20000000-0000-0000-0000-000000000004', true, false),
  'successful outcome accepted');
select pg_temp.assert(
  (select status = 'published' and processing_error is null from public.gallery_items where id = 10002)
  and public.gallery_processing_scan_exclusions() = '[{"slug":"graphile-a","extension":"mov"}]',
  'success publishes and permits future repair scans');
select * from public.start_graphile_gallery(10001, '20000000-0000-0000-0000-000000000005');
reset role;

select bur1alrites_private.set_gallery_graphile_enabled(false);
select pg_temp.assert(
  not public.finish_graphile_gallery(10001, '20000000-0000-0000-0000-000000000005', true, false),
  'rollback fences the old Graphile token');
select pg_temp.assert(
  (select gallery_id = 10001 and attempts = 1
    and public.finish_gallery_processing(gallery_id, lease_token, true) from public.claim_gallery_processing()),
  'rollback returns pending work to the legacy consumer');
select bur1alrites_private.set_gallery_graphile_enabled(true);
select pg_temp.assert((select count(*) = 0 from public.start_graphile_gallery(10001, gen_random_uuid())),
  'retained messages after rollback and re-enable are stale');

insert into public.gallery_items (id, slug, width, height, title, client, type, year, upload_session_id)
values (10004, 'graphile-archive', 1, 1, 'test', 'test', 'test', '2026', '10000000-0000-0000-0000-000000000004');
set role service_role;
select public.enqueue_gallery_processing('10000000-0000-0000-0000-000000000004');
reset role;
update public.gallery_items set status = 'archived' where id = 10004;
set role service_role;
select pg_temp.assert(
  (select status = 'archived' from public.start_graphile_gallery(10004, '20000000-0000-0000-0000-000000000006')),
  'encoder can acknowledge an archived job without processing');
select pg_temp.assert(public.finish_graphile_gallery(10004, '20000000-0000-0000-0000-000000000006', true, false),
  'archived job can be acknowledged');
select pg_temp.assert(
  (select status = 'archived' from public.gallery_items where id = 10004)
  and public.gallery_processing_scan_exclusions() = '[]',
  'acknowledgement preserves archived status');
reset role;
select 'gallery Graphile SQL assertions passed' as result;
