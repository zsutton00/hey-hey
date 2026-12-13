import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  HELP_ASSET_DIRECTORY_NAME,
  parseHelpContentFile,
  validateHelpContentSource,
  type HelpSourceNode,
} from "../../api/src/services/help-content-source.ts";
import { SHOW_ME_HOW_ENABLED } from "../../../packages/ui-common/src/components/Help/helpFeatureFlags.ts";

/** Public Help is served under this path, beside the app on the same origin. */
export const HELP_BASE_PATH = "/help";

/** Where a reader goes to play a demo; workspace access is handled by the app. */
export const HEY_HEY_APP_PATH = "/";

export const HELP_NODE_ID_META_NAME = "heyhey:help-node-id";

export interface HelpSourceFile {
  node: HelpSourceNode;
  sourcePath: string;
}

export interface HelpArticle extends HelpSourceFile {
  /** Parent slugs joined with `/`, the same path the Help API resolves. */
  slugPath: string;
  children: HelpArticle[];
}

export interface HelpCorpus {
  roots: HelpArticle[];
  /** Depth-first in sibling order, which is the reading order. */
  articles: HelpArticle[];
  byId: ReadonlyMap<string, HelpArticle>;
}

/**
 * Help articles link to one another with the in-app reader's topic anchor,
 * `#help-topic-<slug path with "/" written as "--">` (getHelpTopicAnchorId in
 * packages/ui-common/src/components/Help/HelpTableOfContents.tsx).
 */
const HELP_TOPIC_ANCHOR_PREFIX = "help-topic-";
const HELP_TOPIC_LINK = /(\]\(\s*<?)#help-topic-([^\s)>]+)/g;

const HELP_IMAGE_ASSET = new RegExp(
  `(!\\[[^\\]]*\\]\\(\\s*<?)${HELP_ASSET_DIRECTORY_NAME}/`,
  "g",
);

export function resolveHelpContentDirectory(): string {
  return path.resolve(
    process.env.HELP_CONTENT_DIRECTORY ??
      path.join(process.cwd(), "../api/content/help"),
  );
}

/**
 * Read the same source-controlled Markdown the API reconciles into the
 * database, with the API's own parser and validation, so the public site can
 * only publish a tree the API would also accept.
 */
export async function loadHelpCorpus(
  directory = resolveHelpContentDirectory(),
): Promise<HelpCorpus> {
  const fileNames = (await readdir(directory))
    .filter((name) => name.endsWith(".md"))
    .sort();
  const files = await Promise.all(
    fileNames.map(async (fileName) => {
      const sourcePath = path.join(directory, fileName);
      const node = parseHelpContentFile(
        fileName,
        await readFile(sourcePath, "utf8"),
      );
      return { node, sourcePath };
    }),
  );
  validateHelpContentSource(files.map((file) => file.node));

  return buildHelpCorpus(files);
}

export function buildHelpCorpus(files: readonly HelpSourceFile[]): HelpCorpus {
  const childrenByParent = new Map<string | null, HelpSourceFile[]>();
  for (const file of files) {
    const siblings = childrenByParent.get(file.node.parentId) ?? [];
    siblings.push(file);
    childrenByParent.set(file.node.parentId, siblings);
  }

  const articles: HelpArticle[] = [];
  const byId = new Map<string, HelpArticle>();

  const buildLevel = (
    parentId: string | null,
    parentPath: string,
  ): HelpArticle[] => {
    const siblings = [...(childrenByParent.get(parentId) ?? [])].sort(
      (left, right) => left.node.ordering - right.node.ordering,
    );

    return siblings.map(({ node, sourcePath }) => {
      const slugPath = parentPath ? `${parentPath}/${node.slug}` : node.slug;
      const article: HelpArticle = {
        node,
        sourcePath,
        slugPath,
        children: [],
      };
      articles.push(article);
      byId.set(node.id, article);
      article.children = buildLevel(node.id, slugPath);
      return article;
    });
  };

  const roots = buildLevel(null, "");
  return { roots, articles, byId };
}

/** The anchor the in-app reader gives this article on the Help page. */
export function helpTopicAnchorId(article: HelpArticle): string {
  return `${HELP_TOPIC_ANCHOR_PREFIX}${article.slugPath.replace(/\//g, "--")}`;
}

export function publicHelpPath(article: HelpArticle): string {
  return `${HELP_BASE_PATH}/${article.slugPath}/`;
}

/**
 * Turn an article's canonical body into the Markdown the public page renders.
 * The canonical body is never changed: article links, images and demos are
 * resolved for the public site only. A link to an in-app topic anchor that
 * names no article fails the build, so a broken reference cannot ship.
 *
 * A demo keeps its caption beside the written procedure. The invitation to
 * play it in Hey Hey appears only while the app's "Show me how" control is
 * available, so readers are never sent looking for a hidden control.
 */
export function toPublicMarkdown(
  article: HelpArticle,
  corpus: HelpCorpus,
  showMeHowAvailable = SHOW_ME_HOW_ENABLED,
): string {
  const articlesByAnchor = new Map(
    corpus.articles.map((target) => [helpTopicAnchorId(target), target]),
  );

  const body = article.node.body
    .replace(HELP_TOPIC_LINK, (_link, opening: string, anchor: string) => {
      const target = articlesByAnchor.get(
        `${HELP_TOPIC_ANCHOR_PREFIX}${anchor}`,
      );
      if (!target) {
        throw new Error(
          `${path.basename(article.sourcePath)}: links to #${HELP_TOPIC_ANCHOR_PREFIX}${anchor}, which names no Help article`,
        );
      }
      return `${opening}${publicHelpPath(target)}`;
    })
    .replace(
      HELP_IMAGE_ASSET,
      `$1${HELP_BASE_PATH}/${HELP_ASSET_DIRECTORY_NAME}/`,
    );

  const demos = [...article.node.demos].sort(
    (left, right) => left.ordering - right.ordering,
  );
  const demoAsides = demos.map((demo) => {
    if (!showMeHowAvailable) {
      return `:::note[In Hey Hey]\n${demo.caption}\n:::`;
    }

    return (
      `:::tip[See it in Hey Hey]\n${demo.caption}\n\n` +
      `[Open Hey Hey](${HEY_HEY_APP_PATH}), then choose **Show me how** on this article in your project's Help to watch it step by step.\n:::`
    );
  });

  return [body, ...demoAsides].join("\n\n");
}

/** Landing page body: the top of the tree in sibling order. */
export function helpIndexMarkdown(corpus: HelpCorpus): string {
  return corpus.roots
    .map((root) => `- [${root.node.title}](${publicHelpPath(root)})`)
    .join("\n");
}
