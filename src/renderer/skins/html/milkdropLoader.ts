// Loaded on first use: Butterchurn and its presets are about 1 MB, so they're bundled separately.
export type MilkdropModule = typeof import('./milkdrop');
let mod: Promise<MilkdropModule> | null = null;
// A variable, so esbuild leaves the import to run time.
const url = './milkdrop.js';
export const loadMilkdrop = (): Promise<MilkdropModule> => (mod ??= import(/* @vite-ignore */ url) as Promise<MilkdropModule>);
