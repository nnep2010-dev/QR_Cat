-- Run once in Supabase → SQL Editor (only this, the other tables already exist).
create table if not exists expo_scans (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  device     text
);
alter table expo_scans enable row level security;
