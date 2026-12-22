export const productName = 'Margin';

const upstreamCopy = new Set([
	'commonAnytypeLibrary',
	'headerSettingsIdentityInfoText',
	'menuSyncStatusInfoNetworkTitle',
	'networkMode0Text',
	'networkMode0Title',
	'notificationImportErrorText11',
	'popupAboutCopyright',
	'popupMembershipFinalizationText2',
	'popupSettingsAccountAnytypeIdentityTitle',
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
	return text.replace(/\bAnytype\b(?! extension\b| network\b)/g, productName);
};
