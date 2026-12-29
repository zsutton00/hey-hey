---
id: 25ee53cc-e437-4e36-9f56-4ee1d71ae6d8
slug: feature-state
title: How a feature's state is read
parentId: a2f26541-8c74-4b66-8afc-a4a0f6aa5933
ordering: 7
demos: []
---

## What it is

A feature has no status you set by hand. Where it stands is read from the work around it:

- **Planned**: it has a plan, or tasks that haven't started. A feature with no tasks yet is also planned. That's the normal state of a roadmap, not a problem.
- **In development**: tasks beneath it are active or in progress.
- **Superseded**: another feature has replaced it. See [Links between items](#help-topic-features-and-the-feature-tree--links-between-items).

## When to use it

Read a feature's state when you want to know what's been built, what's underway and what's still an idea. Move work forward by changing the tasks and plans, and the feature's state follows.

## When not to use it

Don't try to mark a feature done. A feature describes a capability for as long as the product has it, so it stays in the tree after its tasks finish. To retire one, replace it with a new feature or archive it.

## How it connects

- Tasks and plans beneath the feature, and in its sub-features, drive its state.
- A feature becomes superseded when you approve a proposal for the feature that replaces it.
- Agents use the same reading to decide whether a requirement still needs work.

## Where it is in the app

Open a feature to see the work beneath it: a tab for each kind of item, such as tasks, plus **Plans** and **Design Docs**. On the Features page **Tree** view, each node shows how many tasks it has.
