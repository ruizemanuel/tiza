/**
 * Did the loading of a page's code (a dynamic `import()`) fail, and not its drawing? Each browser says it with its own
 * text: Chrome "Failed to fetch dynamically imported module", Firefox "error loading dynamically imported module",
 * Safari "Importing a module script failed"; Vite adds "Unable to preload" when the preload of a chunk fails. A tab
 * with an old version lands here when another tab activated the new version: the new service worker deleted the old
 * chunks from the precache, and the network answers with index.html (wrong MIME type) when they are requested.
 */
export function isChunkLoadError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /dynamically imported module|importing a module script failed|failed to load module script|unable to preload/i.test(error.message)
  );
}
