import path from "node:path";
import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

// Post URLs come from the post's file name: renaming a file changes its URL.
// BLOG_CONTENT_DIR lets the blog's tests build against fixture posts.
const postsDirectory = process.env.BLOG_CONTENT_DIR
  ? path.resolve(process.env.BLOG_CONTENT_DIR)
  : "./src/content/posts";

const posts = defineCollection({
  loader: glob({ pattern: "*.md", base: postsDirectory }),
  schema: z.object({
    title: z.string(),
    date: z.coerce.date(),
    author: z.string(),
    summary: z.string(),
    tags: z.array(z.string()),
    draft: z.boolean().default(false),
  }),
});

export const collections = { posts };
