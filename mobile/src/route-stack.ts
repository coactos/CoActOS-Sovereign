/** What is open behind the current page. Kept free of React so it can be tested on its own. */
export interface RouteState { routes: ReadonlyArray<{ name: string; state?: unknown }> }

/** Whether a page is somewhere in the open stack, at any depth. */
export function isOpen(state: RouteState | null | undefined, name: string): boolean {
  return !!state?.routes?.some((r) => r.name === name || isOpen(r.state as RouteState | undefined, name));
}
