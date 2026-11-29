-- Serialize amendments with opening a round and deleting an album.
create or replace function public.amend_current_review_round(
  p_album_id text, p_round_id text, p_revision text, p_round jsonb
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  perform 1 from public.app_records
  where scope = 'studio' and collection = '_photo_review_albums' and record_id = p_album_id
  for update;
  if not found then
    return false;
  end if;

  update public.app_records set payload = p_round
  where scope = 'studio' and collection = '_photo_review_rounds' and workspace_id = p_album_id
    and record_id = p_round_id
    and record_id = (
      select latest.record_id from public.app_records as latest
      where latest.scope = 'studio' and latest.collection = '_photo_review_rounds' and latest.workspace_id = p_album_id
      order by latest.record_id desc limit 1
    )
    and payload->>'submittedAt' is not null
    and payload->>'revision' = p_revision;
  return found;
end;
$$;

revoke execute on function public.amend_current_review_round(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.amend_current_review_round(text, text, text, jsonb) to service_role;
