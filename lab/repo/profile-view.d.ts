/** The local viewer owns transport, navigation and markup sanitation. */
export function mountProfile(root: ShadowRoot, profile: object, options: {
  integrated: true;
  scrollToTop: () => void;
  sanitize: (markup: string) => string;
}): () => void;
