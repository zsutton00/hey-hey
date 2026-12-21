---
id: 399adee7-16b4-474e-97a6-7d6fe22d09e1
slug: feature-tags
title: Feature tags
parentId: a2f26541-8c74-4b66-8afc-a4a0f6aa5933
ordering: 5
demos: []
---

## What it is

Every feature carries exactly one tag that says what kind of capability it is:

- **Product**: a product area or capability as users see it. The usual tag for a top-level feature.
- **Frontend**: a page, screen or other part of the interface.
- **Backend**: services, data and APIs.
- **Infra**: deployment, hosting and operations.
- **Design**: visual and interaction design.
- **AI**: prompts, agents and other AI-driven behavior.

## When to use it

Choose a tag when you create a feature; **Create Feature** won't submit without one. Change it when a feature turns out to be a different kind of capability than you first thought.

Tags matter most when two features share a name. A _Features_ product area, a _Features_ page tagged `frontend` and a _Features_ service tagged `backend` can sit side by side, and the tag tells you and the agents which is which.

## When not to use it

A tag isn't a place in the tree. A `frontend` feature still belongs beneath the product area it serves, not at the top level. If you find a non-`product` tag on a top-level feature, it usually means the feature should move. See [Top-level features and sub-features](#help-topic-features-and-the-feature-tree--top-level-and-sub-features).

## How it connects

- Agents use the tag to work out where a feature's implementation lives and to tell similarly named features apart.
- Agents set the tag on features they propose. You can change it in the proposal or later.

## Where it is in the app

The tag shows as a colored dot on each node in the Feature tree, and you pick it from the **Tag** list when creating a feature.
