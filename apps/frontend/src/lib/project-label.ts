/** How a project is named wherever only one line is available: "Application · Client". */
export type Named = { name: string; clientName: string; scope?: string | null };

// A Network project's name is made from its client's, which would otherwise be said twice.
export const projectLabel = (p: Named) => (p.name.toLowerCase().includes(p.clientName.toLowerCase()) ? p.name : `${p.name} · ${p.clientName}`);

/** Everything a search should find a project by. */
export const projectSearchText = (p: Named) => `${p.name} ${p.clientName} ${p.scope ?? ''}`.toLowerCase();
