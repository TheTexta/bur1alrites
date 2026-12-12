\set ON_ERROR_STOP on
create function pg_temp.assert(ok boolean, description text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'Assertion failed: %', description; end if;
end;
$$;

-- No secrets/data from the shared Supabase installation. Exercise explicit
-- direct default grants too, not only PostgreSQL's PUBLIC execute default.
select pg_temp.assert(
  (select count(*) = 6 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in (
     'enqueue_gallery_processing', 'claim_gallery_processing', 'renew_gallery_processing',
     'finish_gallery_processing', 'gallery_processing_scan_exclusions', 'gallery_processing_queue_stats'
   ) and p.prosecdef and p.proconfig @> array['search_path=""']),
  'all processing RPCs use SECURITY DEFINER and an empty search_path');
select pg_temp.assert(public.gallery_processing_queue_stats() =
  '{"depth":0,"runnable":0,"delayed":0,"leased":0,"expired_leases":0,"oldest_wait_ms":null}'::jsonb,
  'empty queue has known zero counts and no eligible wait');

insert into public.gallery_items (slug, extension, width, height, title, client, type, year, upload_session_id)
values
  ('clip-a', 'mov', 100, 100, 'A', 'test', 'test', '2026', '00000000-0000-0000-0000-000000000001'),
  ('clip-b', 'mp4', 100, 100, 'B', 'test', 'test', '2026', '00000000-0000-0000-0000-000000000002'),
  ('reservation-only', 'mov', 100, 100, 'C', 'test', 'test', '2026', '00000000-0000-0000-0000-000000000003');

set role anon;
do $$ begin
  begin perform public.enqueue_gallery_processing('00000000-0000-0000-0000-000000000001');
    raise exception 'anonymous enqueue unexpectedly permitted';
  exception when insufficient_privilege then null; end;
  begin perform public.claim_gallery_processing();
    raise exception 'anonymous claim unexpectedly permitted';
  exception when insufficient_privilege then null; end;
  begin perform public.gallery_processing_queue_stats();
    raise exception 'anonymous aggregate access unexpectedly permitted';
  exception when insufficient_privilege then null; end;
  begin perform 1 from bur1alrites_private.gallery_processing;
    raise exception 'anonymous table access unexpectedly permitted';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set role authenticated;
do $$ begin
  begin perform public.enqueue_gallery_processing('00000000-0000-0000-0000-000000000001');
    raise exception 'authenticated enqueue unexpectedly permitted';
  exception when insufficient_privilege then null; end;
  begin perform public.claim_gallery_processing();
    raise exception 'authenticated claim unexpectedly permitted';
  exception when insufficient_privilege then null; end;
  begin perform public.gallery_processing_queue_stats();
    raise exception 'authenticated aggregate access unexpectedly permitted';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

set role service_role;
select public.enqueue_gallery_processing('00000000-0000-0000-0000-000000000001');
select public.enqueue_gallery_processing('00000000-0000-0000-0000-000000000001');
select public.enqueue_gallery_processing('00000000-0000-0000-0000-000000000002');
select public.gallery_processing_queue_stats();
create temp table first_claim as select * from public.claim_gallery_processing();
do $$ begin
  begin perform 1 from bur1alrites_private.gallery_processing;
    raise exception 'service role direct table access unexpectedly permitted';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
select pg_temp.assert((select count(*) = 2 from bur1alrites_private.gallery_processing), 'enqueue is idempotent');
select pg_temp.assert((select count(*) = 1 from first_claim where slug = 'clip-a' and attempts = 1), 'oldest ready upload claimed once');
select pg_temp.assert((select count(*) = 0 from public.claim_gallery_processing()), 'a live lease blocks a second claim across all jobs');
select public.enqueue_gallery_processing('00000000-0000-0000-0000-000000000001');
select pg_temp.assert(
  (select j.lease_token = c.lease_token and j.attempts = 1
   from bur1alrites_private.gallery_processing j join first_claim c using (gallery_id)),
  'duplicate finalization preserves active token and attempt');
select pg_temp.assert(
  (select public.renew_gallery_processing(gallery_id, lease_token) from first_claim), 'current lease renews');
select pg_temp.assert(
  not (select public.finish_gallery_processing(gallery_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff', true) from first_claim),
  'wrong token cannot finish');
update bur1alrites_private.gallery_processing set lease_until = now() - interval '1 second'
  where gallery_id = (select gallery_id from first_claim);
select pg_temp.assert(
  not (select public.renew_gallery_processing(gallery_id, lease_token) from first_claim), 'expired lease cannot revive');
create temp table reclaimed as select * from public.claim_gallery_processing();
select pg_temp.assert(
  (select r.gallery_id = c.gallery_id and r.lease_token <> c.lease_token and r.attempts = 2
   from reclaimed r cross join first_claim c), 'expired work is reclaimable with a fresh token');
select pg_temp.assert(
  not (select public.finish_gallery_processing(gallery_id, lease_token, true) from first_claim), 'obsolete token cannot finish reclaimed work');
select pg_temp.assert(
  (select public.finish_gallery_processing(gallery_id, lease_token, false) from reclaimed), 'failure acknowledged');
select pg_temp.assert(
  (select extract(epoch from available_at - clock_timestamp()) between 25 and 31
   from bur1alrites_private.gallery_processing where gallery_id = (select gallery_id from reclaimed)),
  'second attempt backs off thirty seconds');
select public.enqueue_gallery_processing('00000000-0000-0000-0000-000000000001');
select pg_temp.assert(
  (select attempts = 2 and available_at > clock_timestamp() from bur1alrites_private.gallery_processing
   where gallery_id = (select gallery_id from reclaimed)), 'duplicate enqueue cannot bypass backoff');
create temp table next_claim as select * from public.claim_gallery_processing();
select pg_temp.assert((select slug = 'clip-b' from next_claim), 'backoff does not block another ready upload');
select pg_temp.assert(
  (select public.finish_gallery_processing(gallery_id, lease_token, true) from next_claim), 'completion acknowledged');
select public.enqueue_gallery_processing('00000000-0000-0000-0000-000000000002');
select pg_temp.assert(
  (select count(*) = 0 from public.claim_gallery_processing()), 'completed identity cannot re-enqueue; reservation alone is not ready');
select pg_temp.assert(
  (select status = 'processing' from public.gallery_items where slug = 'clip-b'), 'queue completion does not publish catalogue rows');
select pg_temp.assert(
  public.gallery_processing_scan_exclusions() = '[{"slug":"clip-a","extension":"mov"}]'::jsonb,
  'only pending jobs excluded from repair scans');
update bur1alrites_private.gallery_processing set available_at = now() - interval '1 second', attempts = 20
  where gallery_id = (select gallery_id from first_claim);
create temp table capped as select * from public.claim_gallery_processing();
select public.finish_gallery_processing(gallery_id, lease_token, false) from capped;
select pg_temp.assert(
  (select extract(epoch from available_at - clock_timestamp()) between 295 and 301
   from bur1alrites_private.gallery_processing where gallery_id = (select gallery_id from capped)),
  'retry delay remains bounded at five minutes');
update bur1alrites_private.gallery_processing set available_at = now() - interval '1 second'
  where gallery_id = (select gallery_id from first_claim);
create temp table final_claim as select * from public.claim_gallery_processing();
select public.finish_gallery_processing(gallery_id, lease_token, true) from final_claim;
select pg_temp.assert(public.gallery_processing_scan_exclusions() = '[]'::jsonb, 'completed jobs leave the legacy repair path open');

do $$ begin
  begin perform public.enqueue_gallery_processing('ffffffff-ffff-ffff-ffff-ffffffffffff');
    raise exception 'unknown reservation unexpectedly accepted';
  exception when raise_exception then
    if sqlerrm <> 'Gallery upload reservation not found' then raise; end if;
  end;
end $$;
select public.enqueue_gallery_processing('00000000-0000-0000-0000-000000000003');
update public.gallery_items set status = 'archived' where slug = 'reservation-only';
create temp table archived as select * from public.claim_gallery_processing();
select pg_temp.assert((select status = 'archived' from archived), 'consumer can finish archived jobs without encoding');
select public.finish_gallery_processing(gallery_id, lease_token, true) from archived;
delete from public.gallery_items where slug = 'reservation-only';
select pg_temp.assert(
  (select count(*) = 0 from bur1alrites_private.gallery_processing where upload_session_id = '00000000-0000-0000-0000-000000000003'),
  'deleting an owned catalogue row removes only its processing record');

-- Aggregate-only fixtures: overdue live leases and completed jobs must NOT
-- inflate oldest eligible wait. Expired leases can also be delayed.
insert into public.gallery_items (slug, width, height, title, client, type, year, upload_session_id)
values
  ('stats-ready', 1, 1, 'test', 'test', 'test', '2026', '00000000-0000-0000-0000-000000000011'),
  ('stats-delayed', 1, 1, 'test', 'test', 'test', '2026', '00000000-0000-0000-0000-000000000012'),
  ('stats-leased', 1, 1, 'test', 'test', 'test', '2026', '00000000-0000-0000-0000-000000000013'),
  ('stats-expired', 1, 1, 'test', 'test', 'test', '2026', '00000000-0000-0000-0000-000000000014');
select public.enqueue_gallery_processing(upload_session_id) from public.gallery_items where slug like 'stats-%';
update bur1alrites_private.gallery_processing j
  set available_at = clock_timestamp() + case g.slug
    when 'stats-ready' then interval '-30 seconds'
    when 'stats-delayed' then interval '1 hour'
    when 'stats-leased' then interval '-1 hour'
    else interval '-90 seconds' end,
    lease_token = case when g.slug in ('stats-leased', 'stats-expired') then gen_random_uuid() else null end,
    lease_until = case g.slug when 'stats-leased' then clock_timestamp() + interval '1 hour'
      when 'stats-expired' then clock_timestamp() - interval '1 second' else null end
  from public.gallery_items g where g.id = j.gallery_id and g.slug like 'stats-%';
update bur1alrites_private.gallery_processing set available_at = clock_timestamp() - interval '1 day'
  where completed_at is not null;
create temp table aggregate_snapshot as select public.gallery_processing_queue_stats() as value;
select pg_temp.assert(
  (select value - 'oldest_wait_ms' =
   '{"depth":4,"runnable":2,"delayed":1,"leased":1,"expired_leases":1}'::jsonb from aggregate_snapshot),
  'aggregate partitions pending rows by per-row eligibility, even while another lease is live');
select pg_temp.assert(
  (select (value->>'oldest_wait_ms')::bigint between 90000 and 120000 from aggregate_snapshot),
  'oldest wait starts at availability and excludes live leases/completed jobs');
select pg_temp.assert(
  (select count(*) = 6 from aggregate_snapshot, jsonb_object_keys(value)),
  'aggregate exposes exactly six numeric/nullable metrics, no identities');
update bur1alrites_private.gallery_processing j
  set lease_token = gen_random_uuid(), lease_until = clock_timestamp() - interval '1 second'
  from public.gallery_items g where g.id = j.gallery_id and g.slug = 'stats-delayed';
select pg_temp.assert(public.gallery_processing_queue_stats() - 'oldest_wait_ms' =
  '{"depth":4,"runnable":2,"delayed":1,"leased":1,"expired_leases":2}'::jsonb,
  'expired lease count also includes an expired-but-delayed row');
update bur1alrites_private.gallery_processing j
  set available_at = clock_timestamp() + interval '1 hour', lease_token = null, lease_until = null
  from public.gallery_items g where g.id = j.gallery_id and g.slug like 'stats-%';
select pg_temp.assert(public.gallery_processing_queue_stats() =
  '{"depth":4,"runnable":0,"delayed":4,"leased":0,"expired_leases":0,"oldest_wait_ms":null}'::jsonb,
  'no eligible rows means null oldest wait, not zero');
delete from public.gallery_items where slug like 'stats-%';
select pg_temp.assert(public.gallery_processing_queue_stats() =
  '{"depth":0,"runnable":0,"delayed":0,"leased":0,"expired_leases":0,"oldest_wait_ms":null}'::jsonb,
  'completed records do not contribute to backlog');
-- Model a row-limited REST reader; even a single result must include all jobs.
with clips as (
  insert into public.gallery_items (slug, width, height, title, client, type, year, upload_session_id)
  select 'bulk-' || n, 1, 1, 'test', 'test', 'test', '2026', gen_random_uuid()
  from generate_series(1, 1001) n returning id, upload_session_id
)
insert into bur1alrites_private.gallery_processing (gallery_id, upload_session_id)
select id, upload_session_id from clips;
set role service_role;
select pg_temp.assert(
  (select jsonb_array_length(snapshot) = 1001 and snapshot @> '[{"slug":"bulk-1001","extension":"mov"}]'::jsonb
   from public.gallery_processing_scan_exclusions() snapshot limit 1),
  'all pending jobs are returned as a single value beyond the REST row cap');
reset role;
delete from public.gallery_items where slug like 'bulk-%';
select 'gallery processing SQL assertions passed' as result;
