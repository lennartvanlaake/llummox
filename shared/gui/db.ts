/**
 * Shared mutable state for the currently selected trace database.
 *
 * The landing page / DB selector sets this; any plugin can read it.
 */
let _activeDbPath: string | undefined;

export function setActiveDbPath(path: string | undefined) {
  _activeDbPath = path;
}

export function getActiveDbPath(): string | undefined {
  return _activeDbPath;
}

/** Short label derived from the active DB path (just the filename). */
export function getActiveDbLabel(): string | undefined {
  if (!_activeDbPath) return undefined;
  const parts = _activeDbPath.split("/");
  return parts.at(-1) ?? _activeDbPath;
}