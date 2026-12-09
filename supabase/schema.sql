-- ACES Smartphone Blur Image Data Collection — Supabase PostgreSQL & Storage Schema
-- Run in Supabase SQL Editor (Dashboard -> SQL Editor -> New Query)

create table if not exists public.aces_workspaces (
  workspace_id text primary key,
  campaign jsonb not null default '{}'::jsonb,
  governance jsonb not null default '{}'::jsonb,
  used_set_ids jsonb not null default '[]'::jsonb,
  retired_set_ids jsonb not null default '[]'::jsonb,
  next_set_number integer not null default 1,
  updated_at timestamptz not null default now()
);

create table if not exists public.aces_devices (
  workspace_id text not null default 'default',
  device_id text not null,
  manufacturer text not null,
  model text not null,
  active boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, device_id)
);

create table if not exists public.aces_allocations (
  id text primary key,
  workspace_id text not null default 'default',
  collector_id text not null,
  device_id text not null,
  bucket text not null,
  start_number integer not null,
  end_number integer not null,
  next_number integer not null,
  batch_label text not null default '',
  status text not null default 'active',
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.aces_sets (
  workspace_id text not null default 'default',
  set_id text not null,
  collection_bucket text,
  subject_category text not null default '',
  lighting_category text not null default '',
  device_id text not null,
  is_draft boolean not null default false,
  revision integer not null default 1,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, set_id)
);

create table if not exists public.aces_images (
  id text primary key,
  workspace_id text not null default 'default',
  set_id text not null,
  sha256 text,
  qa_status text not null default 'Awaiting QA',
  client_status text not null default 'Not Delivered',
  revision integer not null default 1,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists idx_aces_images_ws_set on public.aces_images (workspace_id, set_id);
create index if not exists idx_aces_images_sha256 on public.aces_images (sha256);

create table if not exists public.aces_consents (
  id text primary key,
  workspace_id text not null default 'default',
  participant_id text not null,
  consent_category text not null default 'Person',
  set_id text not null default '',
  signed_at timestamptz not null default now(),
  payload jsonb not null default '{}'::jsonb
);

create table if not exists public.aces_delivery_revisions (
  revision_id text primary key,
  workspace_id text not null default 'default',
  mode text not null,
  client_ready boolean not null default false,
  archive_sha256 text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.aces_conflicts (
  id text primary key,
  workspace_id text not null default 'default',
  kind text not null,
  status text not null default 'Open',
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Storage buckets for optional cloud backup of raw originals & consent PNGs
insert into storage.buckets (id, name, public)
values
  ('aces-originals', 'aces-originals', false),
  ('aces-consents', 'aces-consents', false)
on conflict (id) do nothing;

-- Enable RLS
alter table public.aces_workspaces enable row level security;
alter table public.aces_devices enable row level security;
alter table public.aces_allocations enable row level security;
alter table public.aces_sets enable row level security;
alter table public.aces_images enable row level security;
alter table public.aces_consents enable row level security;
alter table public.aces_delivery_revisions enable row level security;
alter table public.aces_conflicts enable row level security;

-- Starter team policies for anon/authenticated PostgREST access.
-- For production multi-team isolation, scope policies to auth.uid() or a workspace JWT claim.
drop policy if exists "aces_ws_all" on public.aces_workspaces;
create policy "aces_ws_all" on public.aces_workspaces for all using (true) with check (true);

drop policy if exists "aces_dev_all" on public.aces_devices;
create policy "aces_dev_all" on public.aces_devices for all using (true) with check (true);

drop policy if exists "aces_alloc_all" on public.aces_allocations;
create policy "aces_alloc_all" on public.aces_allocations for all using (true) with check (true);

drop policy if exists "aces_sets_all" on public.aces_sets;
create policy "aces_sets_all" on public.aces_sets for all using (true) with check (true);

drop policy if exists "aces_images_all" on public.aces_images;
create policy "aces_images_all" on public.aces_images for all using (true) with check (true);

drop policy if exists "aces_consents_all" on public.aces_consents;
create policy "aces_consents_all" on public.aces_consents for all using (true) with check (true);

drop policy if exists "aces_revs_all" on public.aces_delivery_revisions;
create policy "aces_revs_all" on public.aces_delivery_revisions for all using (true) with check (true);

drop policy if exists "aces_conf_all" on public.aces_conflicts;
create policy "aces_conf_all" on public.aces_conflicts for all using (true) with check (true);

drop policy if exists "aces_storage_all" on storage.objects;
create policy "aces_storage_all" on storage.objects for all
  using (bucket_id in ('aces-originals', 'aces-consents'))
  with check (bucket_id in ('aces-originals', 'aces-consents'));

-- Optional fast RPC to check used storage bytes across ACES buckets
create or replace function public.aces_storage_usage()
returns table (
  total_bytes bigint,
  object_count bigint
)
language sql
security definer
set search_path = public, storage
as $$
  select
    coalesce(sum(coalesce((metadata->>'size')::bigint, 0)), 0)::bigint as total_bytes,
    count(*)::bigint as object_count
  from storage.objects
  where bucket_id in ('aces-originals', 'aces-consents');
$$;

grant execute on function public.aces_storage_usage() to anon, authenticated;
