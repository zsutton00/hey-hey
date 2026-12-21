---
id: b068efe0-5cb0-4e98-92c7-bba30dd753b3
slug: top-level-and-sub-features
title: Top-level features and sub-features
parentId: a2f26541-8c74-4b66-8afc-a4a0f6aa5933
ordering: 4
demos: []
---

## What it is

Features nest. The features at the top of the tree are your product's main areas, the ones you'd name when describing the product to someone: Account Management, Reporting, Team Collaboration, Billing. Each can hold **sub-features**, narrower capabilities within that area, and those can hold their own.

```
Reporting
├── Activity Reporting
│   └── Searchable Activity
└── Reporting Page
```

There's no fixed number of levels and no required names. Go as deep as is useful.

## When to use it

Add a sub-feature when part of a feature is a capability in its own right: it has its own requirements, its own tasks, or something people need to discuss separately.

Split a feature into sub-features when it grows too long to read quickly or covers more than one capability. Agents suggest this when they see it. The parent keeps a short description that points to its children.

The parts of a product area that run in different places, such as its page, its service or its infrastructure, are sub-features of that area. A _Reporting Page_ tagged `frontend` and a _Reporting Service_ tagged `backend` both sit under _Reporting_. They don't sit at the top level next to it.

## When not to use it

- Don't make a sub-feature for a single piece of implementation work. That's a task.
- Don't create top-level features named after a layer of your system, such as _Frontend_, _Backend_ or _API_. Each is a view of the product areas it serves, so it belongs beneath them. Agents flag top-level features like this and suggest moving them.
- Don't add a level that says nothing its children don't already say.

## How it connects

- A sub-feature inherits its context from its ancestors. Agents working on a task read the whole chain above it.
- The [tag](#help-topic-features-and-the-feature-tree--feature-tags) on a sub-feature says which part of the system it lives in.
- Agents that review the tree surface duplicate features, features in the wrong place and top-level slices, for you to accept or reject as proposals.
- To move a feature, drag it in the tree. See [The Features page and the Feature tree](#help-topic-features-and-the-feature-tree--features-page-and-feature-tree).

## Where it is in the app

On the **Features** page, the **Document** view lists top-level features with their sub-features beneath them, and the **Tree** view draws the whole hierarchy. A feature's page shows its place in the hierarchy in the **Feature Tree** panel.
