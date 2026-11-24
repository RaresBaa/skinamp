// Loads the MilkDrop engine (dist/renderer/milkdrop.js, built on its own: Butterchurn and its
// presets are about 1 MB) the first time something shows MilkDrop. Shared by native skins
// (htmlSkin.ts) and WMP skins' EFFECTS.
export type MilkdropModule = typeof import('./milkdrop');
let mod: Promise<MilkdropModule> | null = null;
// A variable, so esbuild leaves the import to run time (relative to main.js, next to milkdrop.js).
const url = './milkdrop.js';
export const loadMilkdrop = (): Promise<MilkdropModule> => (mod ??= import(/* @vite-ignore */ url) as Promise<MilkdropModule>);
