const copy = document.getElementById('copy');
copy?.addEventListener('click', async () => {
	const link = document.getElementById('link');
	try {
		await navigator.clipboard.writeText(link.value);
		copy.textContent = 'Скопировано';
	} catch {
		link.select();
	}
});

const members = document.querySelectorAll('.member');
document.getElementById('search').addEventListener('input', event => {
	const query = event.target.value.trim().toLowerCase();
	for (const row of members) {
		row.style.display = row.dataset.login.includes(query) ? '' : 'none';
	}
});

for (const row of members) {
	row.addEventListener('submit', event => {
		if (event.submitter.value === 'block' && !confirm('Закрыть вход для ' + row.dataset.login + ' на всех устройствах?')) {
			event.preventDefault();
		}
	});
}
