/**
The base URL is set by the provider preset; only "Custom" lets the user type one.
*/
export function syncBaseUrlField(input: HTMLInputElement, provider: string): void {
    input.readOnly = provider !== 'custom';
    input.title = input.readOnly ? 'Set by the provider. Choose "Custom" to enter another URL.' : '';
}
