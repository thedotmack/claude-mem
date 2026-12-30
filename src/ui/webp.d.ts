// The portable cloud renderer embeds these files as data URLs. Vite supplies its own client declarations.
declare module '*.webp' {
  const url: string;
  export default url;
}
