// Dijalankan sebelum halaman digambar, supaya mode gelap tidak berkedip putih dulu.
const deviceDark = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const chosen = localStorage.getItem('laci-tema');
  document.documentElement.toggleAttribute('data-dark', chosen ? chosen === 'gelap' : deviceDark.matches);
}
applyTheme();
deviceDark.addEventListener('change', applyTheme);
addEventListener('storage', e => { if (e.key === 'laci-tema') applyTheme(); });
