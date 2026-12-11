const store = new Map();

export function getItem(key) {
  return store.has(key) ? store.get(key) : null;
}

export function setItem(key, value) {
  store.set(key, String(value));
}

export async function deleteItemAsync(key) {
  store.delete(key);
}

export function __clearStore() {
  store.clear();
}
