import type { SessionPromptDeclarations } from './platform-prompt-context';

export const inlineVisualGuidance = `## Showing visuals in a reply

When a small picture explains your point better than prose, such as what a button or a layout would look like, show it inside your reply. Use this for a small, informal illustration only. A design to be reviewed and kept belongs in a Mockup.

Call \`create_report\` with \`reportType: "INLINE_VISUAL"\`, \`audience: "PROJECT_VISIBLE"\` and this payload:

\`{ "reportType": "INLINE_VISUAL", "fidelity": "sketch" | "accurate", "html": "<non-empty markup>", "css": "<styles, may be empty>" }\`

- Choose \`sketch\` to convey a rough idea; it is drawn in a hand-drawn style. Choose \`accurate\` only when the visual shows how the thing is meant to look; your styling is applied on a neutral base.
- Place it by writing \`@[report:<reportId>|Visual]\` on its own line, with a blank line before and after, at that point in your final reply. Do not mention it in progress messages. A visual you do not place is attached below the reply.
- The visual renders on a light background in an isolated document and is sized to its content. Draw inline SVG shapes directly. \`<use>\` references, links, scripts, event handlers and external images or fonts do not work. Do not size things with viewport height units.`;

/**
 * Selected from the session's declarations when the platform system prompt is
 * composed, so a declaring handler receives it once per provider session.
 */
export const selectInlineVisualGuidance = (
  declarations: Pick<SessionPromptDeclarations, 'inlineVisualGuidance'>,
): string | null => (declarations.inlineVisualGuidance ? inlineVisualGuidance : null);
