---
id: 965c3495-7f9a-4b7f-a278-d132a69a01fc
slug: links-between-items
title: Links between items
parentId: a2f26541-8c74-4b66-8afc-a4a0f6aa5933
ordering: 8
demos: []
---

## What it is

The tree records what sits beneath what. Links record everything else: how items in different parts of the tree relate, and how the project has changed. Each link has a type:

- **Related to**: the items are connected in some general way.
- **Depends on**: one can't go ahead without the other.
- **Derives from**: one was made using the other as its starting point.
- **Supersedes**: one replaces the other.
- **Contradicts**: the two conflict and need resolving.
- **Evolves**: one refines or extends the other, and both still stand.

## When to use it

Link items when the connection matters to someone working on either one. A page that uses a service's API depends on it. A feature redesigned from an older one derives from it. A task that conflicts with a requirement contradicts it.

**Supersedes** records your project's history. When a new feature replaces an old one, the proposal that creates or edits the new feature declares that it supersedes the old one. When you approve it, the old feature is marked superseded and the link stays, so anyone can trace what replaced what and why. This works even if the old feature's work was finished.

If the old item still stands and the new one builds on it, the link is **Evolves**, not Supersedes.

## When not to use it

- Don't link a child to its parent. The tree already records that.
- Don't link items just because they mention the same words. A link should say something true about how they relate.
- A link that no longer holds should be removed. Agents prune stale links when they find them.

## How it connects

- Agents propose links as they create and change items, and say why each one applies.
- When an item replaces another, agents also check what depended on the old one and say which of those connections move to the new one.
- In the Feature tree, a feature's links to other features appear alongside it.

## Where it is in the app

Open a feature and look at the **Feature Tree** panel: features linked to it appear below the hierarchy, joined by a dashed line labeled with the link type and an arrow for its direction. Click one to open it. Other items show their links in the **Related** panel beside them.
