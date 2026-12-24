import { createHelpers } from './common';

export default () => {
	const h = createHelpers();
	return [
		h.title(translate('marginDeskWhatsNew')),
		h.text(translate('marginDeskRequestHelp')),
		h.text(translate('marginDeskStaffHelp')),
		h.div(),
	];
};
