-- Run once in Supabase → SQL Editor.
-- Tables are prefixed "expo_" so they never clash with the task manager's tables.

create table if not exists expo_sessions (
  phone           text primary key,
  step            int  not null default 0,
  answers         jsonb not null default '{}',
  name            text,
  done            boolean not null default false,
  started_at      timestamptz,
  finished_at     timestamptz,
  last_done_reply timestamptz,
  updated_at      timestamptz not null default now()
);

create table if not exists expo_leads (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default now(),
  phone         text not null,
  whatsapp_name text,
  answers       jsonb not null default '{}'
);

create table if not exists expo_seen_messages (
  id         text primary key,
  created_at timestamptz not null default now()
);

-- Lock the tables: only the server (service role key) can read/write them.
alter table expo_sessions      enable row level security;
alter table expo_leads         enable row level security;
alter table expo_seen_messages enable row level security;

-- Easy-to-read view of leads for the Supabase table editor
create or replace view expo_leads_view with (security_invoker = true) as
select created_at at time zone 'Asia/Kolkata' as time_ist,
       phone, whatsapp_name,
       answers->>'commodity' as commodity,
       answers->>'machine'   as machine,
       answers->>'capacity'  as capacity,
       answers->>'timeline'  as timeline,
       answers->>'details'   as details,
       answers->>'followup'  as followup
from expo_leads order by created_at desc;

-- ── Added later: QR scan counting ──
create table if not exists expo_scans (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  device     text
);
alter table expo_scans enable row level security;
