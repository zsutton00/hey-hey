import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const blogRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const out = mkdtempSync(path.join(tmpdir(), "hey-hey-blog-"));

const read = (relativePath: string) =>
  readFileSync(path.join(out, relativePath), "utf8");

/** Titles in the order they appear on a page. */
const titlesIn = (html: string) =>
  [...html.matchAll(/<h2><a [^>]*>([^<]+)<\/a><\/h2>/g)].map((m) => m[1]);

before(() => {
  // Builds the real site over fixture posts: three published, one draft.
  execFileSync(
    path.join(blogRoot, "node_modules/.bin/astro"),
    ["build", "--outDir", out],
    {
      cwd: blogRoot,
      env: {
        ...process.env,
        ASTRO_TELEMETRY_DISABLED: "1",
        BLOG_CONTENT_DIR: path.join(blogRoot, "test-fixtures/posts"),
      },
      stdio: "pipe",
    },
  );
});

after(() => rmSync(out, { recursive: true, force: true }));

test("the list shows published posts newest first with date and summary", () => {
  const html = read("index.html");

  assert.deepEqual(titlesIn(html), [
    "Newest post",
    "Middle post",
    "Oldest post",
  ]);
  assert.match(html, /March 15, 2026/);
  assert.match(html, /Summary of Newest post/);
});

test("each published post has its own page; the draft has none", () => {
  for (const slug of ["newest", "middle", "oldest"]) {
    assert.match(read(`${slug}/index.html`), /Body of/);
  }
  assert.equal(existsSync(path.join(out, "secret-draft")), false);
});

test("a tag page lists exactly the published posts with that tag", () => {
  assert.deepEqual(titlesIn(read("tags/alpha/index.html")), [
    "Newest post",
    "Oldest post",
  ]);
  assert.deepEqual(titlesIn(read("tags/beta/index.html")), [
    "Middle post",
    "Oldest post",
  ]);
  assert.equal(existsSync(path.join(out, "tags/hidden")), false);
});

test("the RSS feed lists exactly the published posts with absolute /blog/ links", () => {
  const feed = read("rss.xml");
  const links = [...feed.matchAll(/<link>([^<]+)<\/link>/g)].map((m) => m[1]);

  assert.match(feed, /<rss version="2.0"/);
  assert.deepEqual(
    links.filter((link) => link !== "https://heyhey.dev/"),
    [
      "https://heyhey.dev/blog/newest/",
      "https://heyhey.dev/blog/middle/",
      "https://heyhey.dev/blog/oldest/",
    ],
  );
  assert.doesNotMatch(feed, /Secret draft/);
});

test("a draft appears nowhere in the built site", () => {
  for (const page of ["index.html", "tags/alpha/index.html", "rss.xml"]) {
    assert.doesNotMatch(read(page), /Secret draft|secret-draft/, page);
  }
});

test("the blog has its own 404 page and a light marketing frame", () => {
  const notFound = read("404.html");

  assert.match(notFound, /Page not found/);
  assert.match(notFound, /Hey Hey beta/);
  assert.match(notFound, /href="\/help\/"/);
});
