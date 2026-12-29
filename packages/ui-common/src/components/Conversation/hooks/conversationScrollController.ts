interface ConversationTargetPosition {
  /** How much of the owner's top is hidden under pinned bars. */
  coveredTop?: number;
  /** How far into the target the reading line falls. */
  offset?: number;
  behavior?: ScrollBehavior;
}

/** The first line a reader can see: the owner's top, below any pinned bars. */
export function readingLine(owner: HTMLElement, coveredTop: number): number {
  return owner.getBoundingClientRect().top + owner.clientTop + coveredTop;
}

/** Explicit moves only; content resizing is left to native scroll anchoring. */
export function navigateToConversationTarget(
  owner: HTMLElement,
  target: HTMLElement,
  {
    coveredTop = 0,
    offset = 0,
    behavior = "smooth",
  }: ConversationTargetPosition = {},
): void {
  if (!owner.contains(target)) {
    return;
  }

  const top =
    owner.scrollTop +
    target.getBoundingClientRect().top +
    offset -
    readingLine(owner, coveredTop);
  owner.scrollTo({ top: Math.max(0, top), behavior });
}
