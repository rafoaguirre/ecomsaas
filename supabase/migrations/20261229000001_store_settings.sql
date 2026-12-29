-- Compare edited fields and their dependencies under the write lock. An older
-- settings tab can still save its phone number after a deactivation.
-- PT409 returns a conflict directly. PostgREST retries serialization failures
-- (40001), but retrying a stale field comparison cannot resolve the conflict.
create function public.edit_store_settings(
  p_id uuid, p_vendor_profile_id uuid, p_expected jsonb, p_changes jsonb
) returns public.stores language plpgsql security invoker set search_path = pg_catalog as $$
declare
  current_store public.stores%rowtype;
  edited public.stores%rowtype;
  field text;
  setting text;
  actual jsonb;
begin
  select * into current_store from public.stores
    where id = p_id and vendor_profile_id = p_vendor_profile_id for update;
  if not found then
    raise exception 'Store changed' using errcode = 'PT409';
  end if;

  -- Never publish an address from a different tab without reviewing it.
  if jsonb_typeof(p_expected) is distinct from 'object'
    or (p_changes ? 'address' and p_expected #> '{metadata,showFullAddress}' is null)
    or (p_changes #> '{metadata,showFullAddress}' = 'true'::jsonb and not p_expected ? 'address')
  then
    raise exception 'Missing store edit baseline' using errcode = '22023';
  end if;

  for field in select jsonb_object_keys(p_expected || p_changes) loop
    if field not in ('name','description','email','phone_number','phone_country_code',
        'address','store_type','is_active','operating_hours','metadata')
       or (p_expected ? field) is not true then
      raise exception 'Invalid store edit' using errcode = '22023';
    end if;
    if field = 'metadata' then
      for setting in select jsonb_object_keys(
        (p_expected->field) || coalesce(p_changes->field, '{}'::jsonb)
      ) loop
        actual := coalesce(current_store.metadata->setting, 'null'::jsonb);
        -- Only an explicit boolean true makes the address public.
        if setting = 'showFullAddress' then
          actual := to_jsonb(actual = 'true'::jsonb);
        end if;
        if actual is distinct from p_expected->field->setting then
          raise exception 'Store changed' using errcode = 'PT409';
        end if;
      end loop;
    elsif to_jsonb(current_store)->field is distinct from p_expected->field then
      raise exception 'Store changed' using errcode = 'PT409';
    end if;
  end loop;

  edited := jsonb_populate_record(current_store, p_changes);
  update public.stores set
    name = edited.name, description = edited.description, email = edited.email,
    phone_number = edited.phone_number, phone_country_code = edited.phone_country_code,
    address = edited.address, store_type = edited.store_type, is_active = edited.is_active,
    operating_hours = edited.operating_hours,
    metadata = current_store.metadata || coalesce(p_changes->'metadata', '{}'::jsonb)
  where id = p_id returning * into edited;
  return edited;
end;
$$;
revoke all on function public.edit_store_settings(uuid,uuid,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.edit_store_settings(uuid,uuid,jsonb,jsonb) to service_role;
