/** Testing Types that are asked about AI features (the server applies the same rule). */
export const asksAboutAiFeatures = (subType?: string | null) => !['NETWORK', 'SCR'].includes((subType || '').toUpperCase());
