export interface DirectoryQuery {
  searchTerm: string;
  specialtyId: string;
  sortBy: string;
  page: number;
}

export const sortOptions = [
  ['newest', 'Newest'],
  ['rating', 'Highest rated'],
  ['experience', 'Most experienced'],
];

export function parseDirectoryQuery(
  input: Record<string, string | string[] | undefined>,
): DirectoryQuery {
  const read = (key: string) =>
    typeof input[key] === 'string' ? input[key] : '';
  const sortBy = read('sortBy');
  const page = Number(read('page'));
  return {
    searchTerm: read('searchTerm').trim().slice(0, 100),
    specialtyId: read('specialtyId').slice(0, 64),
    sortBy: sortOptions.some(([value]) => value === sortBy) ? sortBy : 'newest',
    page: Number.isSafeInteger(page) && page > 0 ? Math.min(page, 1_000) : 1,
  };
}

export function directoryParams(query: DirectoryQuery) {
  const params = new URLSearchParams();
  if (query.searchTerm) params.set('searchTerm', query.searchTerm);
  if (query.specialtyId) params.set('specialtyId', query.specialtyId);
  if (query.sortBy !== 'newest') params.set('sortBy', query.sortBy);
  if (query.page > 1) params.set('page', String(query.page));
  return params.toString();
}

export function directoryHref(query: DirectoryQuery) {
  const params = directoryParams(query);
  return params ? `/doctors?${params}` : '/doctors';
}
