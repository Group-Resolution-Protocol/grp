// Top-level nav. Each entry is a folder under `content/` plus a label.
// `display: "hidden"` keeps the homepage out of the sidebar (it's the root).
//
// Navbar: two plain links (Docs, Specification) + two menus (Build,
// Community). Sidebar: every section is `type: "doc"`, so the FULL tree
// renders on every page — a type:"page" or type:"menu" section only shows
// its subtree while active, which made the sidebar appear truncated on
// /conformance and friends.
//
// A menu key must not be the name of a content folder: Nextra would then
// treat that folder as the menu's subtree instead of a doc section. That is
// why the menus are `build` and `communityMenu`, and `community` is declared
// as a doc section below like every other folder.

export default {
  index: { type: "page", display: "hidden", title: "Home" },
  docsLink: { type: "page", title: "Docs", href: "/docs" },
  specificationLink: { type: "page", title: "Specification", href: "/specification" },
  build: {
    type: "menu",
    title: "Build",
    items: {
      reference: { title: "Reference", href: "/reference" },
      examples: { title: "Examples", href: "/examples" },
      conformance: { title: "Conformance", href: "/conformance" },
      "open-source": { title: "Open source", href: "/open-source" },
      changelog: { title: "Release notes", href: "/changelog" },
    },
  },
  communityMenu: {
    type: "menu",
    title: "Community",
    items: {
      community: { title: "Community", href: "/community" },
      blog: { title: "Blog", href: "/blog" },
    },
  },
  github: {
    type: "page",
    title: "GitHub",
    href: "https://github.com/Group-Resolution-Protocol/grp",
  },
  docs: { type: "doc", title: "Docs" },
  specification: { type: "doc", title: "Specification" },
  reference: { type: "doc", title: "Reference" },
  conformance: { type: "doc", title: "Conformance" },
  examples: { type: "doc", title: "Examples" },
  "open-source": { type: "doc", title: "Open source" },
  changelog: { type: "doc", title: "Release notes" },
  community: { type: "doc", title: "Community" },
  blog: { type: "doc", title: "Blog" },
};
