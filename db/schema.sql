-- ============================================================
--  SCHEMA  (v0)
--  Paste this whole file into Supabase → SQL Editor → Run.
--  Safe to run more than once.
--
--  The shape, in one breath: people sign in, join a group with
--  an invite code, and type things about themselves. What they
--  type (submissions) is private to them. A function turns it
--  into short shared concepts (facets) like "cats" or "olive",
--  each with a stance and an embedding. Group-mates can see
--  facets, never the raw text. Overlap is computed in SQL by
--  comparing embeddings.
-- ============================================================

-- pgvector. Supabase keeps extensions in their own schema.
create extension if not exists vector with schema extensions;

-- ------------------------------------------------------------
-- 1. PROFILES
-- ------------------------------------------------------------
create table if not exists profiles (
  id           uuid primary key references auth.users on delete cascade,
  display_name text not null default '',
  created_at   timestamptz not null default now()
);
alter table profiles enable row level security;

create or replace function handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, split_part(new.email, '@', 1))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- ------------------------------------------------------------
-- 2. GROUPS, MEMBERSHIP, INVITES
--    Nobody writes these tables directly. The three functions
--    in section 4 are the only way in, so the rules (who can
--    join, how big a group gets) live in one place.
-- ------------------------------------------------------------
create table if not exists groups (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 60),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table groups enable row level security;

create table if not exists group_members (
  group_id  uuid not null references groups(id)   on delete cascade,
  user_id   uuid not null references profiles(id) on delete cascade,
  role      text not null default 'member' check (role in ('owner','member')),
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
alter table group_members enable row level security;
create index if not exists group_members_user_idx on group_members (user_id);

create table if not exists group_invites (
  code       text primary key,
  group_id   uuid not null references groups(id) on delete cascade,
  created_by uuid references profiles(id) on delete set null,
  expires_at timestamptz not null default (now() + interval '14 days'),
  revoked    boolean not null default false
);
alter table group_invites enable row level security;

-- ------------------------------------------------------------
-- 3. ACCESS HELPERS
--    security definer so policies on one table can ask about
--    another without recursing through that table's own policy.
-- ------------------------------------------------------------
create or replace function is_member(g uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from group_members
    where group_id = g and user_id = auth.uid()
  );
$$;

-- True for yourself, and for anyone who shares at least one group with you.
create or replace function shares_group_with(u uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select u = auth.uid() or exists (
    select 1
    from group_members a
    join group_members b on b.group_id = a.group_id
    where a.user_id = auth.uid() and b.user_id = u
  );
$$;

-- ------------------------------------------------------------
-- 4. GROUP FUNCTIONS
-- ------------------------------------------------------------
create or replace function new_invite_code()
returns text
language sql
volatile
as $$
  -- 12 hex characters from a random uuid: 48 bits, unguessable at this scale.
  select upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
$$;

create or replace function create_group(p_name text)
returns table (out_group uuid, out_code text)
language plpgsql
security definer
set search_path = public
as $$
declare
  g uuid;
  c text;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if btrim(coalesce(p_name, '')) = '' then
    raise exception 'a group needs a name';
  end if;

  insert into groups (name, created_by) values (btrim(p_name), auth.uid())
    returning id into g;
  insert into group_members (group_id, user_id, role) values (g, auth.uid(), 'owner');

  c := new_invite_code();
  insert into group_invites (code, group_id, created_by) values (c, g, auth.uid());

  return query select g, c;
end;
$$;

create or replace function join_group(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  inv group_invites;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  select * into inv from group_invites
   where code = upper(btrim(coalesce(p_code, '')))
     and not revoked and expires_at > now();
  if not found then
    raise exception 'That code is invalid or has expired.';
  end if;

  if (select count(*) from group_members where group_id = inv.group_id) >= 40 then
    raise exception 'This group is full.';
  end if;

  insert into group_members (group_id, user_id) values (inv.group_id, auth.uid())
    on conflict do nothing;
  return inv.group_id;
end;
$$;

-- Any member can mint a fresh code to hand out.
create or replace function new_invite(p_group uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  c text;
begin
  if not is_member(p_group) then
    raise exception 'not a member of this group' using errcode = '42501';
  end if;
  c := new_invite_code();
  insert into group_invites (code, group_id, created_by) values (c, p_group, auth.uid());
  return c;
end;
$$;

grant execute on function create_group(text)  to authenticated;
grant execute on function join_group(text)    to authenticated;
grant execute on function new_invite(uuid)    to authenticated;

-- ------------------------------------------------------------
-- 5. PROMPTED CATEGORIES
--    The prompts are copy, not logic. Edit them in the table
--    editor whenever; nothing else depends on the wording.
-- ------------------------------------------------------------
create table if not exists categories (
  id         uuid primary key default gen_random_uuid(),
  slug       text not null unique,
  label      text not null,
  prompt     text not null,
  sort_order int  not null default 100
);
alter table categories enable row level security;

insert into categories (slug, label, prompt, sort_order) values
  ('food',     'Food & drink',        'What would you happily eat every week? What would you send back?', 10),
  ('music',    'Music',               'What is on repeat? What do you skip?', 20),
  ('screen',   'Movies & shows',      'What do you rewatch? What do you walk out of?', 30),
  ('weekends', 'Weekends',            'What does a good free Saturday look like?', 40),
  ('outdoors', 'Outdoors & travel',   'Where do you go, and how do you get there?', 50),
  ('hobbies',  'Hobbies & obsessions','What do you lose an afternoon to?', 60),
  ('animals',  'Animals',             'Who gets to come over?', 70),
  ('looks',    'Colors & style',      'What do you wear, buy, or paint the walls?', 80),
  ('social',   'How you hang out',    'Loud bar, quiet dinner, long walk, all of the above?', 90),
  ('life',     'Life & values',       'The things that decide whether a friendship works.', 100)
on conflict (slug) do nothing;

-- ------------------------------------------------------------
-- 6. SUBMISSIONS  (private: exactly what someone typed)
--    Nobody but the author can read this table. Not group-mates,
--    not the map, not the overlap functions.
-- ------------------------------------------------------------
create table if not exists submissions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references profiles(id) on delete cascade default auth.uid(),
  category_id  uuid not null references categories(id),
  stance       text not null default 'like' check (stance in ('like','dislike','dealbreaker')),
  raw_text     text not null check (char_length(raw_text) between 1 and 500),
  client_id    text not null unique,            -- idempotency key, same trick as Offcuts
  status       text not null default 'pending' check (status in ('pending','done','failed')),
  error        text,
  created_at   timestamptz not null default now(),
  processed_at timestamptz
);
alter table submissions enable row level security;
create index if not exists submissions_user_idx on submissions (user_id, created_at desc);

-- ------------------------------------------------------------
-- 7. FACETS  (shared: short concepts, never the raw text)
--    Written only by the ingest edge function, using the
--    service role. There is deliberately no client write policy,
--    so nobody can forge an embedding to look compatible.
-- ------------------------------------------------------------
create table if not exists facets (
  id            uuid primary key default gen_random_uuid(),
  submission_id uuid not null references submissions(id) on delete cascade,
  user_id       uuid not null references profiles(id)    on delete cascade,
  category_id   uuid not null references categories(id),
  concept       text not null check (char_length(concept) between 1 and 60),
  stance        text not null check (stance in ('like','dislike','dealbreaker')),
  embedding     extensions.vector(384) not null,
  created_at    timestamptz not null default now()
);
alter table facets enable row level security;
create index if not exists facets_user_idx     on facets (user_id);
create index if not exists facets_category_idx on facets (category_id);

-- ------------------------------------------------------------
-- 8. TUNABLES
--    What counts as a match is a judgement call, so it lives in
--    tables you can edit while watching real results, not in code.
-- ------------------------------------------------------------
create table if not exists app_settings (
  key   text primary key,
  value numeric not null
);
alter table app_settings enable row level security;

-- Cosine similarity above which two concepts count as "the same thing".
-- Set from measurements of gte-small on "concept, short description" text:
-- real synonyms scored 0.87 to 0.99, unrelated pairs 0.74 to 0.86. Neighbours
-- like cats and dogs score higher than that and will match; that is a limit of
-- a small model. Tune against real pairs once people have typed real things.
insert into app_settings (key, value) values ('match_threshold', 0.86)
  on conflict (key) do nothing;

create table if not exists stance_weights (
  stance_a text not null check (stance_a in ('like','dislike','dealbreaker')),
  stance_b text not null check (stance_b in ('like','dislike','dealbreaker')),
  weight   numeric not null,
  primary key (stance_a, stance_b)
);
alter table stance_weights enable row level security;

-- Positive = overlap, negative = friction. Symmetric.
--   shared like                      +1
--   shared dislike                   +1
--   shared dealbreaker               +2   (matters more than a shared like)
--   dislike vs dealbreaker           +1.5 (same direction, different volume)
--   like vs dislike                  -1
--   like vs dealbreaker              -2   (real friction)
insert into stance_weights (stance_a, stance_b, weight) values
  ('like',        'like',         1),
  ('dislike',     'dislike',      1),
  ('dealbreaker', 'dealbreaker',  2),
  ('dislike',     'dealbreaker',  1.5),
  ('dealbreaker', 'dislike',      1.5),
  ('like',        'dislike',     -1),
  ('dislike',     'like',        -1),
  ('like',        'dealbreaker', -2),
  ('dealbreaker', 'like',        -2)
on conflict (stance_a, stance_b) do nothing;

-- ------------------------------------------------------------
-- 9. OVERLAP
--    Every facet is paired with its single best counterpart in
--    each other person, and only if that counterpart picks it
--    back (mutual best match). That stops one "cats" from
--    scoring against five "felines". Matching is within a
--    category, so "green" the colour never meets "Green Day".
-- ------------------------------------------------------------
create or replace function pair_overlaps(p_group uuid)
returns table (
  user_a      uuid,
  user_b      uuid,
  category_id uuid,
  concept_a   text,
  concept_b   text,
  stance_a    text,
  stance_b    text,
  similarity  numeric,
  weight      numeric
)
language plpgsql
stable
security invoker
set search_path = public, extensions
as $$
#variable_conflict use_column
declare
  thr numeric := coalesce((select value from app_settings where key = 'match_threshold'), 0.86);
begin
  if not is_member(p_group) then
    raise exception 'not a member of this group' using errcode = '42501';
  end if;

  return query
  with m as (
    select gm.user_id from group_members gm where gm.group_id = p_group
  ),
  cand as (
    select fa.id  as fa_id,  fb.id  as fb_id,
           fa.user_id as ua, fb.user_id as ub,
           fa.category_id as cat,
           fa.concept as ca, fb.concept as cb,
           fa.stance  as sa, fb.stance  as sb,
           (1 - (fa.embedding <=> fb.embedding))::numeric as sim
    from facets fa
    join facets fb on fa.user_id < fb.user_id and fa.category_id = fb.category_id
    where fa.user_id in (select user_id from m)
      and fb.user_id in (select user_id from m)
  ),
  ranked as (
    select c.*,
           row_number() over (partition by c.fa_id, c.ub order by c.sim desc) as ra,
           row_number() over (partition by c.fb_id, c.ua order by c.sim desc) as rb
    from cand c
    where c.sim >= thr
  )
  select r.ua, r.ub, r.cat, r.ca, r.cb, r.sa, r.sb,
         round(r.sim, 4),
         w.weight
  from ranked r
  join stance_weights w on w.stance_a = r.sa and w.stance_b = r.sb
  where r.ra = 1 and r.rb = 1;
end;
$$;

-- Score for every pair in a group, plus the counts the UI needs to
-- size circles. Score is net overlap weight divided by the size of
-- the smaller profile, clamped to 0..100, so a short profile that
-- lines up closely is not punished for being short.
create or replace function group_compat(p_group uuid)
returns table (
  user_a              uuid,
  user_b              uuid,
  n_a                 int,
  n_b                 int,
  matches             int,
  shared_dealbreakers int,
  friction            int,
  net                 numeric,
  score               int
)
language plpgsql
stable
security invoker
set search_path = public, extensions
as $$
#variable_conflict use_column
begin
  if not is_member(p_group) then
    raise exception 'not a member of this group' using errcode = '42501';
  end if;

  return query
  with m as (
    select gm.user_id from group_members gm where gm.group_id = p_group
  ),
  cnt as (
    select f.user_id, count(*)::int as n
    from facets f
    where f.user_id in (select user_id from m)
    group by f.user_id
  ),
  pairs as (
    select a.user_id as ua, b.user_id as ub
    from m a join m b on a.user_id < b.user_id
  ),
  agg as (
    select o.user_a as ua, o.user_b as ub,
           (count(*) filter (where o.weight > 0))::int as matches,
           (count(*) filter (where o.stance_a = 'dealbreaker' and o.stance_b = 'dealbreaker'))::int as sdb,
           (count(*) filter (where o.weight < 0))::int as fr,
           sum(o.weight * o.similarity) as net
    from pair_overlaps(p_group) o
    group by o.user_a, o.user_b
  )
  select p.ua, p.ub,
         coalesce(ca.n, 0), coalesce(cb.n, 0),
         coalesce(g.matches, 0), coalesce(g.sdb, 0), coalesce(g.fr, 0),
         round(coalesce(g.net, 0), 3),
         round(100 * greatest(0, least(1,
           coalesce(g.net, 0) / greatest(1, least(coalesce(ca.n, 0), coalesce(cb.n, 0)))
         )))::int
  from pairs p
  left join cnt ca on ca.user_id = p.ua
  left join cnt cb on cb.user_id = p.ub
  left join agg g  on g.ua = p.ua and g.ub = p.ub;
end;
$$;

grant execute on function pair_overlaps(uuid) to authenticated;
grant execute on function group_compat(uuid)  to authenticated;

-- ------------------------------------------------------------
-- 10. POLICIES
-- ------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'profiles','groups','group_members','group_invites','categories',
    'submissions','facets','app_settings','stance_weights'
  ] loop
    execute format('drop policy if exists "read"   on %I', t);
    execute format('drop policy if exists "write"  on %I', t);
    execute format('drop policy if exists "insert" on %I', t);
    execute format('drop policy if exists "update" on %I', t);
    execute format('drop policy if exists "delete" on %I', t);
  end loop;
end $$;

-- profiles: see yourself and group-mates; edit only yourself
create policy "read"   on profiles for select to authenticated using (shares_group_with(id));
create policy "update" on profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- groups and membership: members only; leaving is the only direct write
create policy "read"   on groups        for select to authenticated using (is_member(id));
create policy "read"   on group_members for select to authenticated using (is_member(group_id));
create policy "delete" on group_members for delete to authenticated using (user_id = auth.uid());
create policy "read"   on group_invites for select to authenticated using (is_member(group_id));

-- reference tables: readable by anyone signed in, writable by nobody here
create policy "read" on categories     for select to authenticated using (true);
create policy "read" on app_settings   for select to authenticated using (true);
create policy "read" on stance_weights for select to authenticated using (true);

-- submissions: yours, and only yours. Status is the function's to set.
create policy "read"   on submissions for select to authenticated using (user_id = auth.uid());
create policy "insert" on submissions for insert to authenticated
  with check (user_id = auth.uid() and status = 'pending');
create policy "delete" on submissions for delete to authenticated using (user_id = auth.uid());

-- facets: visible to anyone who shares a group with the author. No client writes.
create policy "read" on facets for select to authenticated using (shares_group_with(user_id));

-- ------------------------------------------------------------
-- 11. WHO YOU CAN SEE IN A GROUP, in one round trip
-- ------------------------------------------------------------
create or replace view group_people
with (security_invoker = true) as
select gm.group_id, gm.user_id, gm.role, p.display_name
from group_members gm
join profiles p on p.id = gm.user_id;

grant select on group_people to authenticated;

-- ------------------------------------------------------------
-- 12. TABLE PRIVILEGES
--     Row-level security decides WHICH rows; these grants decide
--     whether a role may touch the table at all. Supabase used to
--     hand every API role access to every new table. Newer projects
--     don't, and the symptom is "permission denied for table X" even
--     though the policies are right. So everything is granted
--     explicitly here, and no further than the policies allow:
--     nothing in this app can be written by a signed-in user except
--     through the rows listed below.
-- ------------------------------------------------------------
grant usage on schema public to anon, authenticated, service_role;

-- reference data, readable by anyone signed in
grant select on categories, app_settings, stance_weights to authenticated;

-- categories are also readable signed-out: they are just prompt text,
-- and the daily keep-awake ping relies on getting a 200 back.
grant select on categories to anon;
drop policy if exists "read_anon" on categories;
create policy "read_anon" on categories for select to anon using (true);

-- people and groups
grant select on profiles to authenticated;
grant update (display_name) on profiles to authenticated;   -- nothing else about a profile is editable
grant select on groups, group_invites to authenticated;
grant select, delete on group_members to authenticated;     -- delete = leave

-- what people say
grant select, insert, delete on submissions to authenticated;
grant select on facets to authenticated;                    -- read only: the edge function writes these

-- the edge function runs as service_role
grant all on all tables in schema public to service_role;

notify pgrst, 'reload schema';

-- ============================================================
--  DONE. Next: deploy the "ingest" edge function (SETUP.md).
-- ============================================================
