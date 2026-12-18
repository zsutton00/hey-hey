import { pathToFileURL } from "node:url";
import { defineCollection } from "astro:content";
import type { Loader } from "astro/loaders";
import type { MarkdownHeading } from "astro";
import { docsSchema } from "@astrojs/starlight/schema";
import {
  HELP_NODE_ID_META_NAME,
  HELP_WELCOME_TITLE,
  helpIndexMarkdown,
  loadHelpCorpus,
  toPublicMarkdown,
} from "./helpCorpus";

/** Starlight's default "On this page" range: h2 and h3. */
const TABLE_OF_CONTENTS_DEPTHS = new Set([2, 3]);

/**
 * "On this page" always opens with the page title as "Overview". A page with
 * no headings of its own would list only that, so it shows no list at all.
 */
function hasTableOfContents(headings: readonly MarkdownHeading[]): boolean {
  return headings.some((heading) =>
    TABLE_OF_CONTENTS_DEPTHS.has(heading.depth),
  );
}

const helpArticles: Loader = {
  name: "hey-hey-help-articles",
  load: async ({ store, parseData, renderMarkdown }) => {
    const corpus = await loadHelpCorpus();
    store.clear();

    const entries = [
      {
        id: "index",
        data: { title: HELP_WELCOME_TITLE },
        body: helpIndexMarkdown(corpus),
        fileURL: undefined,
      },
      ...corpus.articles.map((article) => ({
        id: article.slugPath,
        data: {
          title: article.node.title,
          head: [
            {
              tag: "meta",
              attrs: { name: HELP_NODE_ID_META_NAME, content: article.node.id },
            },
          ],
        },
        body: toPublicMarkdown(article, corpus),
        // Starlight applies asides and heading links only to files it knows.
        fileURL: pathToFileURL(article.sourcePath),
      })),
    ];

    for (const entry of entries) {
      const rendered = await renderMarkdown(entry.body, {
        fileURL: entry.fileURL,
      });
      const headings = rendered.metadata?.headings ?? [];
      const data = hasTableOfContents(headings)
        ? entry.data
        : { ...entry.data, tableOfContents: false };

      store.set({
        id: entry.id,
        data: await parseData({ id: entry.id, data }),
        body: entry.body,
        rendered,
      });
    }
  },
};

export const collections = {
  docs: defineCollection({ loader: helpArticles, schema: docsSchema() }),
};
