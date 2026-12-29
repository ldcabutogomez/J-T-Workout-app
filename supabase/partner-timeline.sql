-- Apply once after schema.sql. Only the partner-timeline Edge Function accesses
-- this table. No Activity, account, public bucket, or profile backup references.
begin;
create table if not exists public.partner_memories (
  id uuid primary key,
  code_hash text not null,
  device_id text not null,
  partner_id text not null,
  owner_hash text not null,
  caption text not null default '' check (length(caption) <= 240),
  photo text check (length(photo) <= 220000 and photo like 'data:image/jpeg;base64,%'),
  recap jsonb check (jsonb_typeof(recap) = 'object' and pg_column_size(recap) <= 1024),
  created_at timestamptz not null default clock_timestamp(),
  check (photo is not null or recap is not null),
  check (device_id <> partner_id),
  foreign key (code_hash,device_id) references public.partner_snapshots(code_hash,device_id) on delete cascade,
  foreign key (code_hash,partner_id) references public.partner_snapshots(code_hash,device_id) on delete cascade
);
alter table public.partner_memories enable row level security;
revoke all on public.partner_memories from public, anon, authenticated;
grant select, insert, delete on public.partner_memories to service_role;
create index if not exists partner_memories_recent on public.partner_memories (code_hash, created_at desc);
commit;
