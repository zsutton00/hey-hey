/**
 * Math notation for the shared Markdown renderer.
 *
 * `remark-math` handles `$$`. Single-dollar math has its own parser construct so
 * that ordinary dollar amounts stay text. Both run inside the Markdown parser,
 * so code spans and code blocks are never read as math.
 */
import type { Paragraph, Root, RootContent } from "mdast";
import type { InlineMath } from "mdast-util-math";
// Type augmentations: the math token names and the parser's extension slot.
import type {} from "micromark-extension-math";
import type {
  Code,
  Construct,
  Previous,
  State,
  Tokenizer,
} from "micromark-util-types";
import type {} from "remark-parse";
import remarkMath from "remark-math";
import type { PluggableList, Processor } from "unified";
import { SKIP, visit } from "unist-util-visit";

const DOLLAR = 36;
const BACKSLASH = 92;
const BACKTICK = 96;

// micromark codes: negative values are line endings and tabs, 32 is a space.
const isLineEnding = (code: Code): boolean => code !== null && code < -2;
const isSpace = (code: Code): boolean =>
  code !== null && (code < 0 || code === 32);
const isDigit = (code: Code): boolean =>
  code !== null && code >= 48 && code <= 57;

/**
 * `$…$` is math only when the contents touch both delimiters and the closing
 * `$` is not followed by a digit or another `$`. A backtick ends the attempt, so
 * a dollar in prose can never pair with one inside a later code span.
 */
const tokenizeSingleDollarMath: Tokenizer = function (effects, ok, nok) {
  let followsSpace = false;
  let inData = false;

  const exitData = (): void => {
    if (inData) {
      effects.exit("mathTextData");
      inData = false;
    }
  };

  const consumeData = (code: Code): void => {
    if (!inData) {
      effects.enter("mathTextData");
      inData = true;
    }
    followsSpace = isSpace(code);
    effects.consume(code);
  };

  const open: State = (code) => {
    effects.enter("mathText");
    effects.enter("mathTextSequence");
    effects.consume(code);
    effects.exit("mathTextSequence");
    return first;
  };

  const first: State = (code) => {
    if (code === null || code === DOLLAR || isSpace(code)) {
      return nok(code);
    }
    return content(code);
  };

  const content: State = (code) => {
    if (code === null || code === BACKTICK) {
      return nok(code);
    }
    if (code === DOLLAR) {
      if (followsSpace) {
        return nok(code);
      }
      exitData();
      effects.enter("mathTextSequence");
      effects.consume(code);
      effects.exit("mathTextSequence");
      return afterClose;
    }
    if (isLineEnding(code)) {
      exitData();
      effects.enter("lineEnding");
      effects.consume(code);
      effects.exit("lineEnding");
      followsSpace = true;
      return content;
    }

    consumeData(code);
    return code === BACKSLASH ? escaped : content;
  };

  const escaped: State = (code) => {
    if (code === null || isLineEnding(code)) {
      return content(code);
    }
    consumeData(code);
    followsSpace = false;
    return content;
  };

  const afterClose: State = (code) => {
    if (code === DOLLAR || isDigit(code)) {
      return nok(code);
    }
    effects.exit("mathText");
    return ok(code);
  };

  return open;
};

// The second `$` of `$$` never opens single-dollar math; an escaped `\$` before
// the opening dollar is fine.
const previousIsNotDollar: Previous = function (code) {
  return (
    code !== DOLLAR ||
    this.events[this.events.length - 1][1].type === "characterEscape"
  );
};

const singleDollarMath: Construct = {
  name: "singleDollarMath",
  tokenize: tokenizeSingleDollarMath,
  previous: previousIsNotDollar,
};

// Uses remark-math's token names, so its mdast handlers build `inlineMath`.
function remarkSingleDollarMath(this: Processor) {
  const data = this.data();
  const extensions = data.micromarkExtensions ?? [];
  extensions.push({ text: { [DOLLAR]: singleDollarMath } });
  data.micromarkExtensions = extensions;
}

const isBlankText = (node: RootContent | undefined): boolean =>
  node?.type === "text" && node.value.trim() === "";

/** True when nothing but whitespace separates the node from its line's edges. */
const isLineEdge = (
  siblings: Paragraph["children"],
  index: number,
  step: -1 | 1,
): boolean => {
  let cursor = index + step;
  while (isBlankText(siblings[cursor])) {
    cursor += step;
  }
  return siblings[cursor] === undefined || siblings[cursor].type === "break";
};

const isDoubleDollar = (node: InlineMath, source: string): boolean =>
  source.startsWith("$$", node.position?.start.offset);

const asDisplayCode = (value: string) => ({
  hName: "code",
  hProperties: { className: ["language-math", "math-display"] },
  hChildren: [{ type: "text" as const, value }],
});

/**
 * Two display cases remark-math does not cover on its own:
 * - `$$…$$` alone on its line, even with text on the next line, is display math.
 * - A fenced `$$` block must not be wrapped in a code block's `pre` box.
 */
function remarkDisplayMath() {
  return (tree: Root, file: { value: unknown }) => {
    const source = String(file.value);

    visit(tree, "math", (node) => {
      node.data = asDisplayCode(node.value);
    });

    visit(tree, "paragraph", (paragraph) => {
      const siblings = paragraph.children;

      for (let index = 0; index < siblings.length; index += 1) {
        const node = siblings[index];
        const standsAlone =
          node.type === "inlineMath" &&
          isDoubleDollar(node, source) &&
          isLineEdge(siblings, index, -1) &&
          isLineEdge(siblings, index, 1);
        if (!standsAlone) {
          continue;
        }

        node.data = asDisplayCode(node.value);

        // A display formula is already its own line, so drop adjacent breaks.
        if (siblings[index + 1]?.type === "break") {
          siblings.splice(index + 1, 1);
        }
        if (siblings[index - 1]?.type === "break") {
          siblings.splice(index - 1, 1);
          index -= 1;
        }
      }

      return SKIP;
    });
  };
}

export const mathNotationRemarkPlugins: PluggableList = [
  [remarkMath, { singleDollarTextMath: false }],
  remarkSingleDollarMath,
  remarkDisplayMath,
];
