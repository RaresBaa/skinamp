export interface SkinInstance {
  destroy(): void;
  /** Ctrl+B: shows (or hides) YouTube Music browsing inside the skin. Absent: the skin has none. */
  toggleLibrary?(): void;
  /**
   * Right-click → Video window: shows or hides the skin's video window. Absent: the player's
   * own window stands in. false: the skin has nothing to show (no picture).
   */
  toggleVideo?(): boolean | void;
  /** Right-click → MilkDrop: the skin's MilkDrop window. Absent: the player's own stands in. */
  toggleMilkdrop?(): void;
}
