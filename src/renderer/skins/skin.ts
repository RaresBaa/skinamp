export interface SkinInstance {
  destroy(): void;
  /** Ctrl+B: shows (or hides) YouTube Music browsing inside the skin. Absent: the skin has none. */
  toggleLibrary?(): void;
}
