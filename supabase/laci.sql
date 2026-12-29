-- Satu baris per akun. Semua isinya sudah terenkripsi di perangkat, server hanya menyimpannya.
create table public.laci (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  version bigint not null default 1,
  open text not null check (length(open) < 8000000),   -- tugas, catatan, komik: dikunci dengan kunci sinkron
  vault text not null check (length(vault) < 8000000), -- password: dikunci dengan master password
  keys text not null check (length(keys) < 10000)      -- kunci sinkron: dikunci dengan master password
);
alter table public.laci enable row level security;
revoke all on public.laci from anon, authenticated;
grant select, insert, update on public.laci to authenticated;
create policy "baca milik sendiri" on public.laci for select to authenticated using ((select auth.uid()) = user_id);
create policy "buat milik sendiri" on public.laci for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "ubah milik sendiri" on public.laci for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
