-- pgTAP tests for multi-select Open Play skill levels and 'novice' player profile level.
begin;
select plan(12);

select ok(
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'open_plays' and column_name = 'skill_levels'
  ),
  'open_plays.skill_levels column exists'
);

select ok(
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'open_plays' and column_name = 'skill_level_other'
  ),
  'open_plays.skill_level_other column exists'
);

select ok(
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'open_play_series' and column_name = 'skill_levels'
  ),
  'open_play_series.skill_levels column exists'
);

select ok(
  (select skill_levels = array['beginner', 'novice', 'intermediate', 'other']::text[]
     and skill_level_other = 'DUPR 3.25+'
     and legacy_skill_level = 'all'::public.skill_level
   from private.normalize_open_play_skill_levels(
     array['intermediate', 'Novice', 'beginner', 'other', 'novice'],
     'all'::public.skill_level,
     '  DUPR   3.25+  '
   )),
  'normalize_open_play_skill_levels deduplicates, orders canonically, and trims other text'
);

select throws_ok(
  $$select * from private.normalize_open_play_skill_levels(array['beginner', 'other'], 'all'::public.skill_level, '   ')$$,
  '22023',
  'Please specify the other skill level',
  'other requires non-empty text'
);

select throws_ok(
  $$select * from private.normalize_open_play_skill_levels(array['pro'], 'all'::public.skill_level, null)$$,
  '22023',
  'Invalid skill level selected',
  'unknown skill level token is rejected'
);

select ok(
  (select skill_levels = array['beginner']::text[]
     and skill_level_other is null
     and legacy_skill_level = 'beginner'::public.skill_level
   from private.normalize_open_play_skill_levels(
     array['beginner'],
     'all'::public.skill_level,
     'ignored text'
   )),
  'single legacy level syncs legacy_skill_level and clears unused other text'
);

select ok(
  (select skill_levels = array[]::text[]
     and skill_level_other is null
     and legacy_skill_level = 'all'::public.skill_level
   from private.normalize_open_play_skill_levels(null, 'all'::public.skill_level, null)),
  'empty/all normalizes to empty array with legacy all'
);

select ok(
  (select pg_get_constraintdef(oid) like '%novice%'
   from pg_constraint
   where conname = 'profiles_self_skill_level_check'),
  'profiles_self_skill_level_check permits novice'
);

select ok(
  not has_function_privilege('anon', 'public.club_manage_save_open_play(uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text)', 'execute'),
  'anon cannot execute 18-arg club_manage_save_open_play'
);

select ok(
  has_function_privilege('authenticated', 'public.club_manage_save_open_play(uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text)', 'execute'),
  'authenticated can execute 18-arg club_manage_save_open_play (RBAC checked inside)'
);

select ok(
  has_function_privilege('anon', 'public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer)', 'execute'),
  'anon can execute list_public_open_plays directory RPC'
);

select * from finish();
rollback;
