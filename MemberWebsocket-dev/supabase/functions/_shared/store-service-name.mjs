// undefined leaves the current merchant value unchanged (including cached
// clients). null is invalid input; an explicit blank restores the default.
export const DEFAULT_STORE_SERVICE_NAME = '店內服務';
export const MAX_STORE_SERVICE_NAME_LENGTH = 60;
const legacyNames = new Set(['到店準備','店內服務（肩頸／龜苓膏／熱茶）']);

export function normalizeStoreServiceName(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value)) return null;
  const name = value.trim();
  if (Array.from(name).length > MAX_STORE_SERVICE_NAME_LENGTH) return null;
  return !name || legacyNames.has(name) ? DEFAULT_STORE_SERVICE_NAME : name;
}

// Decode only the original system titles as its old generic display text.
// Never derive an existing booking's label from current merchant settings.
export function displayStoreServiceName(snapshotTitle) {
  return normalizeStoreServiceName(snapshotTitle) ?? DEFAULT_STORE_SERVICE_NAME;
}
