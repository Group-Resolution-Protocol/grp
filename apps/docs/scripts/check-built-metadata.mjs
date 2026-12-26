// Check the generated HTML, not just source strings: nested route metadata can
// silently override the site's search description or inherit the wrong social card.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const root = new URL("../.next/server/app/", import.meta.url);
const decode = (value) =>
  value.replaceAll("&amp;", "&").replaceAll("&#x27;", "'").replaceAll("&quot;", '"');
const readMeta = (html, key) => {
  const tags = [...html.matchAll(/<meta\s[^>]*>/g)].map(([tag]) => tag);
  const matching = tags.filter(
    (tag) => tag.includes(`name="${key}"`) || tag.includes(`property="${key}"`),
  );
  assert.equal(matching.length, 1, `Exactly one ${key} tag`);
  const content = matching[0].match(/content="([^"]*)"/);
  assert(content, `${key} has content`);
  return decode(content[1]);
};

for (const [path, title] of [
  ["index.html", "GRP — Multi-agent collaboration and coordination"],
  ["docs.html", "Introduction"],
  [
    "docs/agent-communication-protocols.html",
    "AI agent communication protocols: a practical guide",
  ],
  ["blog/agents-that-come-back.html", "Multi-agent collaboration without always-running agents"],
]) {
  const html = readFileSync(new URL(path, root), "utf8");
  const description = readMeta(html, "description");
  const route = path === "index.html" ? "" : path.replace(/\.html$/, "");
  // Next normalizes the root URL without a trailing slash.
  const canonical = `https://grp.dev${route ? `/${route}` : ""}`;
  assert(html.includes(`<link rel="canonical" href="${canonical}"`), path);
  assert.equal(readMeta(html, "og:url"), canonical, path);
  assert.match(description, /multi-agent collaboration/i, path);
  assert.equal(readMeta(html, "og:title"), title, path);
  assert.equal(readMeta(html, "twitter:title"), title, path);
  assert.equal(readMeta(html, "og:description"), description, path);
  assert.equal(readMeta(html, "twitter:description"), description, path);
  assert(html.includes(`<title>${title}`), path);
  if (path === "index.html") assert(!html.includes("GRP v0.2 is in beta"));
  console.log(`PASS generated search/social metadata: ${path}`);
}

// Every page must carry the social image; page-level metadata can drop it.
const pages = readdirSync(root, { recursive: true }).filter(
  (file) => file.endsWith(".html") && !file.startsWith("_"),
);
assert(pages.length > 50, "found the generated pages");
for (const page of pages) {
  const html = readFileSync(new URL(page, root), "utf8");
  for (const key of ["og:image", "twitter:image"]) {
    assert.equal(readMeta(html, key), "https://grp.dev/opengraph-image", `${page} ${key}`);
  }
}
const home = readFileSync(new URL("index.html", root), "utf8");
const schema = home.match(/<script type="application\/ld\+json">(.*?)<\/script>/)?.[1];
assert.equal(JSON.parse(schema ?? "{}").logo, "https://grp.dev/grp-logo.png");
console.log(`PASS social image on ${pages.length} pages; schema logo on the homepage`);
