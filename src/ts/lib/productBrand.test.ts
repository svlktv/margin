import { expect, test } from 'vitest';
import { productCopy } from './productBrand';

test('uses Margin in the app title and translated application actions', () => {
	expect(productCopy('commonTitle', 'anytype')).toBe('Margin');
	expect(productCopy('electronMenuQuit', 'Quit Anytype')).toBe('Quit Margin');
	expect(productCopy('electronMenuOpenApp', 'Открыть Anytype')).toBe('Открыть Margin');
});

test('preserves the source project attribution and the names of services the app connects to', () => {
	expect(productCopy('popupAboutCopyright', 'Based on Anytype by the Any Association')).toBe('Based on Anytype by the Any Association');
	expect(productCopy('networkMode0Title', 'Anytype')).toBe('Anytype');
	expect(productCopy('aiConnectBundlePaste', 'Install the Anytype extension in Claude.')).toBe('Install the Anytype extension in Claude.');
});

test('normalizes product casing without changing links, addresses or connector names', () => {
	expect(productCopy('welcome', 'AnyType · ANYTYPE · anytype')).toBe('Margin · Margin · Margin');
	expect(productCopy('help', 'AnyType: https://anytype.io support@anytype.io')).toBe('Margin: https://anytype.io support@anytype.io');
	expect(productCopy('aiConnectStepToggle', 'Switch the anytype server on.')).toBe('Switch the anytype server on.');
});
