// the two tags a project owes shippit.live, as vite html tag descriptors. see shippit-site's chrome contract
export type Tag = {
  tag: string;
  attrs?: Record<string, string | boolean>;
  children?: string | Tag[];
  injectTo: "head" | "body-prepend";
};

// throws on a malformed origin so a bad SHIPPIT_ORIGIN is loud
export function chromeTags(shippitOrigin: string): Tag[] {
  const origin = new URL(shippitOrigin).origin;
  return [
    { tag: "script", attrs: { src: `${origin}/chrome.js`, defer: true }, injectTo: "head" },
    {
      tag: "shippit-chrome",
      // the link is the no-js fallback
      children: [{ tag: "a", attrs: { href: origin }, children: "← shippit.live", injectTo: "body-prepend" }],
      injectTo: "body-prepend",
    },
  ];
}
