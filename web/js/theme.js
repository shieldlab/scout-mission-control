// Light/dark theme (v5.5). Loaded in <head> so the saved theme applies before first paint.
// Light is the default; the choice is remembered in this browser.
(function () {
  const KEY = 'scout.theme';
  const read = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  const apply = t => {
    if (t === 'dark') document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    const b = document.getElementById('theme');
    if (b) { b.textContent = t === 'dark' ? 'Light mode' : 'Dark mode'; b.setAttribute('aria-pressed', String(t === 'dark')); }
  };
  apply(read());
  document.addEventListener('DOMContentLoaded', () => {
    apply(read());
    const b = document.getElementById('theme');
    if (!b) return;
    b.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(KEY, next); } catch { /* private mode: still switch for this page */ }
      apply(next);
    });
  });
})();