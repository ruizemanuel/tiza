/**
 * ¿Falló la carga del código de una página (un `import()` dinámico) y no su dibujo? Cada navegador lo dice con su
 * texto: Chrome "Failed to fetch dynamically imported module", Firefox "error loading dynamically imported module",
 * Safari "Importing a module script failed"; Vite agrega "Unable to preload" cuando falla la precarga de un chunk. Una
 * pestaña con una versión vieja cae acá cuando otra pestaña activó la versión nueva: el service worker nuevo borró de la
 * precarga los chunks viejos, y la red responde con index.html (tipo MIME equivocado) al pedirlos.
 */
export function isChunkLoadError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /dynamically imported module|importing a module script failed|failed to load module script|unable to preload/i.test(error.message)
  );
}
