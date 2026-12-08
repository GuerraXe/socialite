// Applies the saved light/dark and text-size choice before the page is drawn,
// so a dark-mode choice never flashes white on load. The app keeps it in step
// afterwards (src/lib/preferences.tsx). A separate file, not inline, because
// the Content-Security-Policy allows scripts from this site only.
try {
  var p = JSON.parse(localStorage.getItem('socialite.preferences') || '{}');
  if (p.theme === 'light' || p.theme === 'dark') document.documentElement.dataset.theme = p.theme;
  if (p.textSize === 'large') document.documentElement.dataset.textSize = 'large';
} catch (e) {
  /* storage blocked: the device's own setting applies */
}
