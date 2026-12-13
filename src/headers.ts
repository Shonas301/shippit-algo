import { resolve } from "node:path";

// the _headers file workers static assets reads from the root of the assets dir. one block, every path
// 'unsafe-inline' styles: chrome.js puts a <style> in its shadow root and demo/how.ts writes style="". no 'unsafe-eval'
export function renderHeaders(shippitOrigin?: string): string {
  // throws on a malformed origin, like chromeTags
  const chrome = shippitOrigin ? ` ${new URL(shippitOrigin).origin}/chrome.js` : "";
  const csp = [
    "default-src 'none'",
    `script-src 'self'${chrome}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' data:",
    "connect-src 'self'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  const headers: [string, string][] = [
    ["Content-Security-Policy", csp],
    ["X-Frame-Options", "DENY"],
    ["X-Content-Type-Options", "nosniff"],
    ["Referrer-Policy", "strict-origin-when-cross-origin"],
    ["Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()"],
    ["Strict-Transport-Security", "max-age=31536000; includeSubDomains"],
  ];
  return ["/*", ...headers.map(([k, v]) => `  ${k}: ${v}`)].join("\n") + "\n";
}

// true when a build would leave a non-https chrome origin where `wrangler deploy` picks it up
export function insecureDeploy(shippitOrigin: string | undefined, outDir: string, deployDir: string): boolean {
  if (!shippitOrigin || new URL(shippitOrigin).protocol === "https:") return false;
  return resolve(outDir) === resolve(deployDir);
}
