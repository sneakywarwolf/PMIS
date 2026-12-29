/** Testing Types that are asked about AI features; Network and SCR reports never have an AI section. */
export const asksAboutAiFeatures = (subType?: string | null) => !['NETWORK', 'SCR'].includes((subType || '').toUpperCase());
