// Dijalankan sebelum halaman digambar, supaya mode gelap tidak berkedip putih dulu.
const deviceDark = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const chosen = localStorage.getItem('laci-tema');
  const root = document.documentElement, dark = chosen ? chosen === 'gelap' : deviceDark.matches, panda = localStorage.getItem('laci-gambar') === 'panda';
  root.toggleAttribute('data-dark', dark);
  root.toggleAttribute('data-panda', panda);
  document.querySelector('meta[name=theme-color]').content = panda ? dark ? '#1f4633' : '#f8d4bd' : '#17206b';
}
applyTheme();
deviceDark.addEventListener('change', applyTheme);
addEventListener('storage', e => { if (e.key === 'laci-tema' || e.key === 'laci-gambar') applyTheme(); });
