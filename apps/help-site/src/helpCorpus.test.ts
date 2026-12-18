import assert from "node:assert/strict";
import { test } from "node:test";
import { SHOW_ME_HOW_ENABLED } from "../../../packages/ui-common/src/components/Help/helpFeatureFlags.ts";
import {
  HEY_HEY_APP_PATH,
  helpIndexMarkdown,
  loadHelpCorpus,
  publicHelpPath,
  toPublicMarkdown,
} from "./helpCorpus.ts";

// Runs against the shipped Help source, the same files the API publishes.
const corpus = await loadHelpCorpus();

test("the public site lists the eight Help sections in order", () => {
  assert.deepEqual(
    corpus.roots.map((article) => article.node.title),
    [
      "Getting started",
      "Features and the feature tree",
      "Work items",
      "Agent sessions",
      "Proposals and review",
      "Shaping how agents work",
      "Machines and Agent Bridge",
      "Fix a problem",
    ],
  );
});

test("the welcome page introduces every section in order, linked to its landing with that landing's own summary", () => {
  const markdown = helpIndexMarkdown(corpus);
  const sectionLinks = [
    ...markdown.matchAll(/^- \[([^\]]+)\]\(([^)]+)\)\n {2}(\S.*)$/gm),
  ];

  assert.deepEqual(
    sectionLinks.map(([, title, href]) => [title, href]),
    corpus.roots.map((root) => [root.node.title, publicHelpPath(root)]),
  );
  for (const [index, root] of corpus.roots.entries()) {
    const summary = sectionLinks[index][3];
    assert.ok(
      root.node.body
        .replace(/\s+/g, " ")
        .includes(summary.replace(/\s+/g, " ")),
      `${root.node.title} summary is not taken from its landing`,
    );
  }
});

test("each public page keeps its canonical article and follows the Help slug path", () => {
  const child = corpus.articles.find(
    (article) => article.node.slug === "pair-agent-bridge",
  );
  assert.ok(child);

  const parent = corpus.byId.get(child.node.parentId ?? "");
  assert.ok(parent);
  assert.equal(
    publicHelpPath(child),
    "/help/machines-and-agent-bridge/install-agent-bridge/pair-agent-bridge/",
  );
  assert.equal(corpus.byId.get(child.node.id), child);

  const siblingOrder = parent.children.map((article) => article.node.ordering);
  assert.deepEqual(
    siblingOrder,
    siblingOrder.map((_ordering, index) => index + 1),
  );
});

const articleAt = (slugPath: string) => {
  const article = corpus.articles.find((entry) => entry.slugPath === slugPath);
  assert.ok(article, `no Help article at ${slugPath}`);
  return article;
};

test("an article's link to another article's in-app topic opens that article's public page", () => {
  const source = articleAt("fix-a-problem/protected-credential-store-failures");
  const target = articleAt("fix-a-problem/local-startup-troubleshooting");

  assert.ok(
    source.node.body.includes(
      `See also [${target.node.title}](#help-topic-fix-a-problem--local-startup-troubleshooting).`,
    ),
  );
  assert.ok(
    toPublicMarkdown(source, corpus).includes(
      `See also [${target.node.title}](/help/fix-a-problem/local-startup-troubleshooting/).`,
    ),
  );
});

test("a link to a topic anchor that names no article fails the build", () => {
  const source = articleAt("fix-a-problem/protected-credential-store-failures");
  const broken = {
    ...source,
    node: {
      ...source.node,
      body: "See also [Gone](#help-topic-fix-a-problem--gone).",
    },
  };

  assert.throws(
    () => toPublicMarkdown(broken, corpus),
    /protected-credential-store-failures\.md: links to #help-topic-fix-a-problem--gone, which names no Help article/,
  );
});

test("public pages resolve packaged images", () => {
  const withImage = corpus.articles.find((article) =>
    article.node.body.includes("](assets/"),
  );
  assert.ok(withImage);
  assert.match(toPublicMarkdown(withImage, corpus), /\]\(\/help\/assets\//);
  assert.match(withImage.node.body, /\]\(assets\//);
});

const withDemo = corpus.articles.find(
  (article) => article.node.slug === "create-a-task",
);

test("a demo-backed article keeps its procedure and captions, and only sends readers into Hey Hey when Show me how is available", () => {
  assert.ok(withDemo && withDemo.node.demos.length > 0);
  const appLink = `](${HEY_HEY_APP_PATH})`;

  const withoutDemos = {
    ...withDemo,
    node: { ...withDemo.node, demos: [] },
  };

  for (const available of [false, true]) {
    const markdown = toPublicMarkdown(withDemo, corpus, available);
    assert.ok(
      markdown.startsWith(toPublicMarkdown(withoutDemos, corpus, available)),
    );
    for (const demo of withDemo.node.demos) {
      assert.ok(markdown.includes(demo.caption));
    }
    assert.equal(markdown.includes(appLink), available);
    assert.equal(markdown.includes("Show me how"), available);
  }

  // The published site follows the app's real playback state.
  assert.equal(
    toPublicMarkdown(withDemo, corpus),
    toPublicMarkdown(withDemo, corpus, SHOW_ME_HOW_ENABLED),
  );
});
