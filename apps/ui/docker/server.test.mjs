import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const serverPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "server.mjs",
);

const APP_SHELL = '<!doctype html><div id="root"></div>';
const HELP_NOT_FOUND =
  "<!doctype html><title>Page not found | Hey Hey Help</title>";

const BLOG_NOT_FOUND =
  "<!doctype html><title>Page not found | Hey Hey Blog</title>";

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function writeFiles(root, files) {
  for (const [relativePath, content] of Object.entries(files)) {
    const filePath = path.join(root, relativePath);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, content);
  }
}

/** Starts the real server over an app build and, optionally, a Help build laid out as Starlight emits it. */
async function serve(t, { withHelp, withBlog = false }) {
  const root = await mkdtemp(path.join(tmpdir(), "hey-hey-ui-server-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dist = path.join(root, "dist");
  await writeFiles(dist, { "index.html": APP_SHELL });
  if (withHelp) {
    await writeFiles(path.join(dist, "help"), {
      "index.html": "<!doctype html><title>Hey Hey Help</title>",
      "404.html": HELP_NOT_FOUND,
      "create-a-task/index.html":
        '<!doctype html><meta name="heyhey:help-node-id" content="10000000-0000-4000-8000-000000000017">',
      "assets/agent-bridge-overview.svg": "<svg/>",
      "_astro/index.Bx1c2d3e.css": "body{}",
      "pagefind/pagefind.js": "export {}",
      "pagefind/pagefind-entry.json": "{}",
      "pagefind/fragment/en_1a2b3c.pf_fragment": "x",
    });
  }

  if (withBlog) {
    await writeFiles(path.join(dist, "blog"), {
      "index.html": "<!doctype html><title>Hey Hey Blog</title>",
      "404.html": BLOG_NOT_FOUND,
      "first-post/index.html": "<!doctype html><h1>First post</h1>",
      "rss.xml":
        '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Hey Hey Blog</title><item><title>First post</title><link>https://heyhey.dev/blog/first-post/</link></item></channel></rss>',
    });
  }

  const port = await freePort();
  const child = spawn(process.execPath, [serverPath], {
    env: {
      PATH: process.env.PATH ?? "",
      HOST: "127.0.0.1",
      PORT: String(port),
      DIST_DIR: dist,
      LOG_LEVEL: "error",
    },
    stdio: "ignore",
  });
  t.after(() => child.kill("SIGKILL"));

  const origin = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const healthy = await fetch(`${origin}/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (healthy) {
      return (requestPath) =>
        fetch(`${origin}${requestPath}`, { redirect: "manual" });
    }
    await delay(100);
  }
  throw new Error("The UI server did not start.");
}

test("a shared Help article URL opens the article, and the app keeps its routes", async (t) => {
  const get = await serve(t, { withHelp: true });

  const article = await get("/help/create-a-task/");
  assert.equal(article.status, 200);
  assert.match(await article.text(), /10000000-0000-4000-8000-000000000017/);

  const asset = await get("/help/assets/agent-bridge-overview.svg");
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get("content-type"), "image/svg+xml");

  const appRoute = await get("/projects/some-project");
  assert.equal(appRoute.status, 200);
  assert.equal(await appRoute.text(), APP_SHELL);
});

test("Help addresses without a trailing slash go to the canonical page", async (t) => {
  const get = await serve(t, { withHelp: true });

  const article = await get("/help/create-a-task?from=share");
  assert.equal(article.status, 308);
  assert.equal(
    article.headers.get("location"),
    "/help/create-a-task/?from=share",
  );

  const home = await get("/help");
  assert.equal(home.status, 308);
  assert.equal(home.headers.get("location"), "/help/");
});

test("a missing Help page is a real 404 with the Help not-found page, never the app", async (t) => {
  const get = await serve(t, { withHelp: true });

  for (const missing of ["/help/no-such-article/", "/help/no-such.svg"]) {
    const response = await get(missing);
    assert.equal(response.status, 404, missing);
    assert.equal(await response.text(), HELP_NOT_FOUND, missing);
  }
});

test("a new Help build reaches readers: only content-hashed files are cached forever", async (t) => {
  const get = await serve(t, { withHelp: true });

  for (const stableName of [
    "/help/create-a-task/",
    "/help/assets/agent-bridge-overview.svg",
    "/help/pagefind/pagefind.js",
    "/help/pagefind/pagefind-entry.json",
  ]) {
    const response = await get(stableName);
    assert.equal(response.headers.get("cache-control"), "no-cache", stableName);
  }

  for (const hashed of [
    "/help/_astro/index.Bx1c2d3e.css",
    "/help/pagefind/fragment/en_1a2b3c.pf_fragment",
  ]) {
    const response = await get(hashed);
    assert.match(response.headers.get("cache-control"), /immutable/, hashed);
  }
});

test("without a packaged Help build, Help paths are 404 rather than the app", async (t) => {
  const get = await serve(t, { withHelp: false });

  const response = await get("/help/");
  assert.equal(response.status, 404);
  assert.notEqual(await response.text(), APP_SHELL);
});

test("the blog serves posts and its feed, and an unknown blog path is the blog's own 404", async (t) => {
  const get = await serve(t, { withHelp: false, withBlog: true });

  const post = await get("/blog/first-post/");
  assert.equal(post.status, 200);
  assert.match(await post.text(), /First post/);

  const feed = await get("/blog/rss.xml");
  assert.equal(feed.status, 200);
  assert.match(feed.headers.get("content-type"), /^application\/rss\+xml/);
  const feedItems = [
    ...(await feed.text()).matchAll(
      /<item>.*?<title>(.*?)<\/title>.*?<\/item>/gs,
    ),
  ];
  assert.deepEqual(
    feedItems.map((item) => item[1]),
    ["First post"],
  );
  assert.equal((await get("/blog/first-post")).status, 308);

  const missing = await get("/blog/no-such-post/");
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), BLOG_NOT_FOUND);
});

test("without a packaged blog build, blog paths are 404 rather than the app", async (t) => {
  const get = await serve(t, { withHelp: false });

  const response = await get("/blog/");
  assert.equal(response.status, 404);
  assert.notEqual(await response.text(), APP_SHELL);
});
