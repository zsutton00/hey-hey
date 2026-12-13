import { getCollection, type CollectionEntry } from "astro:content";

export type Post = CollectionEntry<"posts">;

/** The only place that decides what is published: drafts never leave here. */
export async function getPublishedPosts(): Promise<Post[]> {
  const posts = await getCollection("posts", ({ data }) => !data.draft);

  return posts.sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
}

export function tagsOf(posts: Post[]): string[] {
  return [...new Set(posts.flatMap((post) => post.data.tags))].sort();
}

const base = import.meta.env.BASE_URL.replace(/\/$/, "");

export const postPath = (post: Post) => `${base}/${post.id}/`;
export const tagPath = (tag: string) =>
  `${base}/tags/${encodeURIComponent(tag)}/`;

export const formatDate = (date: Date) =>
  date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
