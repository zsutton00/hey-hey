import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import path from "node:path";
import {
  HELP_BASE_PATH,
  loadHelpCorpus,
  resolveHelpContentDirectory,
  type HelpArticle,
} from "./src/helpCorpus";

type SidebarItem =
  | { slug: string }
  | { label: string; collapsed: boolean; items: SidebarItem[] };

/** Articles with children become groups that open on their own overview. */
function sidebarItem(article: HelpArticle): SidebarItem {
  if (article.children.length === 0) {
    return { slug: article.slugPath };
  }

  return {
    label: article.node.title,
    collapsed: true,
    items: [{ slug: article.slugPath }, ...article.children.map(sidebarItem)],
  };
}

const corpus = await loadHelpCorpus();

export default defineConfig({
  base: HELP_BASE_PATH,
  integrations: [
    starlight({
      title: "Hey Hey Help",
      favicon: "/heyhey-favicon.svg",
      head: [
        {
          tag: "link",
          attrs: {
            rel: "stylesheet",
            href: "https://fonts.googleapis.com/css2?family=Monoton:wght@400&display=swap",
          },
        },
      ],
      customCss: ["./src/styles/heyhey.css"],
      components: { SiteTitle: "./src/components/SiteTitle.astro" },
      sidebar: corpus.roots.map(sidebarItem),
      markdown: {
        processedDirs: [
          path.relative(process.cwd(), resolveHelpContentDirectory()),
        ],
      },
    }),
  ],
});
