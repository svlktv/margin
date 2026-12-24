const { invoke } = window.__TAURI__.core;
const form = document.forms[0];
const address = form.elements.address;
const button = form.elements[1];
const status = form.lastElementChild;

form.addEventListener('submit', async event => {
	event.preventDefault();
	if (button.disabled) return;
	button.disabled = true;
	status.textContent = 'Подключение…';
	try {
		await invoke('connect', { address: address.value });
	} catch (error) {
		status.textContent = String(error);
		button.disabled = false;
		address.select();
	}
});

invoke('previous').then(value => {
	if (!value || address.value) return;
	address.value = value;
	if (window.autoConnect) form.requestSubmit();
});
