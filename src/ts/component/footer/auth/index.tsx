import React, { forwardRef } from 'react';
import * as I from 'Interface';

const FooterAuthIndex = forwardRef<{}, I.FooterComponent>(() => {

	return (
		<div className="copy">{U.Date.date('Y', U.Date.now())}, {translate('commonTitle')}</div>
	);

});

export default FooterAuthIndex;
