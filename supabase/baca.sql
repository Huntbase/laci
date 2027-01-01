-- Batas harian membaca judul dari foto sampul. Hanya dipakai oleh fungsi baca-judul.
create table public.laci_baca (
  user_id uuid primary key references auth.users (id) on delete cascade,
  day date not null default current_date,
  used int not null default 1
);
alter table public.laci_baca enable row level security;
revoke all on public.laci_baca from anon, authenticated; -- tidak bisa dibaca atau diatur ulang dari luar

-- Menghitung satu pemakaian untuk akun yang memanggil. False jika jatah hari ini habis.
create function public.laci_pakai_baca() returns boolean
language sql security definer set search_path = '' as $$
  insert into public.laci_baca as b (user_id) values ((select auth.uid()))
  on conflict (user_id) do update set day = current_date, used = case when b.day = current_date then b.used + 1 else 1 end
  returning used <= 40;
$$;
revoke all on function public.laci_pakai_baca() from public, anon;
grant execute on function public.laci_pakai_baca() to authenticated;
