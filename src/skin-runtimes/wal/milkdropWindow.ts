// Winamp drew its visualization window from its own files when a skin had none (Winamp 3's
// default skin, MMD3…). Here that is the player's plain MilkDrop window (skinamp.milkdrop).
import { sk } from './ctx';

export const fallbackVisOpen = (): boolean => sk.milkdrop.windowOpen;

export function toggleFallbackVis(): void {
  sk.milkdrop.toggleWindow();
}
