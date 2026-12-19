create table if not exists rooms (
  code text primary key,
  status text not null,
  active_color text not null,
  red_time_ms double precision not null default 0,
  green_time_ms double precision not null default 0,
  segment_started_at double precision,
  winner text,
  p1_token text not null,
  p2_token text,
  p1_seen_at double precision not null,
  p2_seen_at double precision,
  created_at double precision not null
);

create index if not exists rooms_created_at_idx on rooms (created_at);
