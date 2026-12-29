-- 0157 settings keep their kind: a mistyped setting is refused, instead of stopping the app.
--
-- An operator changes a row of kernel.config by hand (docs/operations.md, "Settings"), and the
-- table took anything. With identity.day_time_zone misspelt, the age step, the daily visit and
-- the daily clean-up all failed with "time zone ... not recognized", so nobody new got in.
--
--   A time zone     A key that ends in time_zone (or timezone) takes only a name that Postgres
--                   lists. The rule goes by the ending, so the next such setting has it too.
--   Kind of value   A change keeps the JSON type: a number stays a number. Text may also become
--                   null, which means not set, and null text: sources.subscribe_url waits as
--                   null for its address, and every reader of a text setting takes null.
--
-- Both refuse with kv:invalid, and the detail says what is wrong, for the person at the SQL
-- editor. Not a CHECK constraint: that can't look at the old value or at the list of zones.
-- It looks only when the key or the value is written, so erasing an account, which clears
-- updated_by, never waits on a setting.
--
-- Security summary: no table, right or policy changes. The trigger runs as whoever writes the
-- row and reads only the list of zones, which everybody can read.

create function kernel.guard_config()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  was text;
  kind text := jsonb_typeof(new.value);
begin
  if tg_op = 'UPDATE' then
    was := jsonb_typeof(old.value);
    if was <> kind and not (was in ('string', 'null') and kind in ('string', 'null')) then
      raise exception 'kv:invalid' using detail = format(
        '%s holds a %s, and the new value is a %s', new.key, was, kind);
    end if;
  end if;
  if new.key ~ 'time_?zone$' and (kind is distinct from 'string' or not exists (
    select from pg_catalog.pg_timezone_names z where z.name = new.value #>> '{}')) then
    raise exception 'kv:invalid' using detail = format(
      '%s needs the name of a time zone, such as "America/Chicago", and not %s',
      new.key, new.value);
  end if;
  return new;
end
$$;
create trigger guard_config before insert or update of key, value on kernel.config
for each row execute function kernel.guard_config();
revoke execute on function kernel.guard_config() from public, anon, authenticated;

-- The rows already here go through it once, unchanged: a bad one stops this migration.
update kernel.config c set value = c.value;
