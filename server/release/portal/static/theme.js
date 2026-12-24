const preference = window.matchMedia('(prefers-color-scheme: dark)');
let theme;
try {
	theme = JSON.parse(localStorage.getItem('anytype_config') || '{}').theme;
} catch {
	// Use the system setting when storage is unavailable.
}
function applyTheme() {
	const dark = theme ? theme === 'dark' : preference.matches;
	document.documentElement.classList.toggle('themeDark', dark);
	document.documentElement.classList.toggle('themeLight', !dark);
}
applyTheme();
preference.addEventListener('change', applyTheme);
