import { pathToFileURL } from "node:url";
import { defineCollection } from "astro:content";
import type { Loader } from "astro/loaders";
import { docsSchema } from "@astrojs/starlight/schema";
import {
  HELP_NODE_ID_META_NAME,
  helpIndexMarkdown,
  loadHelpCorpus,
  toPublicMarkdown,
} from "./helpCorpus";

const helpArticles: Loader = {
  name: "hey-hey-help-articles",
  load: async ({ store, parseData, renderMarkdown }) => {
    const corpus = await loadHelpCorpus();
    store.clear();

    const entries = [
      {
        id: "index",
        data: { title: "Hey Hey Help" },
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
      store.set({
        id: entry.id,
        data: await parseData({ id: entry.id, data: entry.data }),
        body: entry.body,
        rendered: await renderMarkdown(entry.body, { fileURL: entry.fileURL }),
      });
    }
  },
};

export const collections = {
  docs: defineCollection({ loader: helpArticles, schema: docsSchema() }),
};
