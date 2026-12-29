-- Foto di catatan, satu baris per foto. Isinya sudah dikunci dengan kunci sinkron di perangkat, server hanya menyimpannya.
create table public.laci_foto (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id uuid not null,
  box text not null check (length(box) < 3000000),
  primary key (user_id, id)
);
alter table public.laci_foto enable row level security;
revoke all on public.laci_foto from anon, authenticated;
grant select, insert, delete on public.laci_foto to authenticated;
create policy "baca foto sendiri" on public.laci_foto for select to authenticated using ((select auth.uid()) = user_id);
create policy "tambah foto sendiri" on public.laci_foto for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "hapus foto sendiri" on public.laci_foto for delete to authenticated using ((select auth.uid()) = user_id);
