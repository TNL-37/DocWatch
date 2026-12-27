-- Server-side per-user storage accounting for Edge Function 1 GB cap enforcement.
-- Restricted strictly to service_role; browser clients continue to use public.get_my_storage_usage().

create or replace function public.get_user_storage_bytes(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_storage_bytes bigint := 0;
  v_raw_latest_bytes bigint := 0;
  v_compressed_bytes bigint := 0;
begin
  if p_user_id is null then
    raise exception 'p_user_id is required' using errcode = '22023';
  end if;

  select
    coalesce(sum(latest_raw_size_bytes), 0)::bigint,
    coalesce(sum(total_compressed_bytes), 0)::bigint
  into v_raw_latest_bytes, v_compressed_bytes
  from public.tracked_files
  where user_id = p_user_id;

  select coalesce(sum(
    case
      when (o.metadata ->> 'size') ~ '^[0-9]+$' then (o.metadata ->> 'size')::bigint
      else 0
    end
  ), 0)::bigint
  into v_storage_bytes
  from storage.objects o
  where o.bucket_id = 'tracked-files'
    and (storage.foldername(o.name))[1] = p_user_id::text;

  return jsonb_build_object(
    'storage_bytes', greatest(v_storage_bytes, v_raw_latest_bytes + v_compressed_bytes),
    'storage_objects_bytes', v_storage_bytes,
    'raw_latest_bytes', v_raw_latest_bytes,
    'compressed_snapshots_bytes', v_compressed_bytes,
    'storage_limit_bytes', 1073741824::bigint
  );
end;
$$;

revoke all on function public.get_user_storage_bytes(uuid) from public, anon, authenticated;
grant execute on function public.get_user_storage_bytes(uuid) to service_role;
