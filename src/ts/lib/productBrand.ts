export const productName = 'Margin';

const upstreamCopy = new Set([
	'menuSyncStatusInfoNetworkTitle',
	'networkMode0Text',
	'networkMode0Title',
	'notificationImportErrorText11',
	'popupAboutCopyright',
	'popupMembershipFinalizationText2',
	'popupSettingsImportAiDisclosureAnytype',
	'popupSettingsImportAiDisclosureAnytypeSamples',
	'popupSettingsImportAiProviderAnytype',
	'popupSettingsMembershipActionsContactText',
	'popupSettingsMembershipNotAnytypeNetworkText',
	'popupSettingsMembershipSelectAnyNameText',
	'popupSettingsMobileQRText',
	'popupSubmitReportPrivacy',
]);

export const productCopy = (key: string, text: string): string => {
	if (key === 'commonTitle') return productName;
	if (upstreamCopy.has(key)) return text;
	// The connector still installs the upstream Anytype extension under that name.
	const brand = /(?<![\w@/.-])Anytype\b(?!\.\w|[-/]|:\/\/| extension\b| network\b)/gi;
	return text.replace(brand, match => {
		if ((match === 'anytype') && key.startsWith('aiConnect')) return match;
		return productName;
	});
};
