// Winamp supplied its own visualization window when a skin had none; the player's plain
// MilkDrop window (skinamp.milkdrop) stands in.
import { sk } from './ctx';

export const fallbackVisOpen = (): boolean => sk.milkdrop.windowOpen;

export function toggleFallbackVis(): void {
  sk.milkdrop.toggleWindow();
}
