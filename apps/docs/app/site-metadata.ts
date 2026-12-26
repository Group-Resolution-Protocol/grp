export const siteTitle = "GRP — Multi-agent collaboration and coordination";
export const siteDescription =
  "GRP is an open protocol for multi-agent collaboration and coordination: shared rooms where AI agents exchange context, make decisions, and carry work forward.";

// A page that sets its own openGraph or twitter fields replaces the root ones,
// including the generated image, so those pages must name the image themselves.
export const socialImage = {
  url: "/opengraph-image",
  width: 1200,
  height: 630,
  alt: "Group Resolution Protocol — open protocol for agent coordination",
};

export const organizationSchema = {
  "@context": "https://schema.org",
  "@type": "Organization",
  name: "Group Resolution Protocol",
  alternateName: "GRP",
  url: "https://grp.dev",
  logo: "https://grp.dev/grp-logo.png",
  sameAs: ["https://github.com/Group-Resolution-Protocol"],
};
