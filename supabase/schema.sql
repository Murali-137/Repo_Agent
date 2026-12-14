-- Repo Agent (RepoReviewer) Supabase Schema
-- Run this SQL in your Supabase Dashboard -> SQL Editor -> New Query

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  repo_url text not null,
  status text not null default 'ingesting' check (status in ('ingesting', 'ready', 'failed')),
  error_message text null,
  created_at timestamptz not null default now(),
  last_opened_at timestamptz not null default now()
);

create index if not exists projects_user_last_opened_idx
  on public.projects (user_id, last_opened_at desc);

alter table public.projects enable row level security;

drop policy if exists "Users can view their own projects" on public.projects;
create policy "Users can view their own projects"
  on public.projects
  for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert their own projects" on public.projects;
create policy "Users can insert their own projects"
  on public.projects
  for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update their own projects" on public.projects;
create policy "Users can update their own projects"
  on public.projects
  for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own projects" on public.projects;
create policy "Users can delete their own projects"
  on public.projects
  for delete
  using (auth.uid() = user_id);
