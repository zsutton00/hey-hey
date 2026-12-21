---
id: 5fd3c138-c836-4ba5-b9f4-977091786499
slug: what-a-feature-is
title: What a feature is
parentId: a2f26541-8c74-4b66-8afc-a4a0f6aa5933
ordering: 3
demos: []
---

## What it is

A feature is a capability your product delivers, described as something a user of the product would recognize: Billing, Team Invitations, Activity Reporting. It says **what** is delivered and for whom. The tasks beneath it say **how** it gets built.

Every feature has two parts:

- A **description**: what the feature delivers and who it's for.
- **Requirements**: the things the feature must always do, whichever task builds them. See [Requirements](#help-topic-features-and-the-feature-tree--requirements).

Features nest into a [feature tree](#help-topic-features-and-the-feature-tree--top-level-and-sub-features), and each one carries a [tag](#help-topic-features-and-the-feature-tree--feature-tags).

## When to use it

Create a feature when you want to name a capability so people and agents can talk about it, decide what it must do, and organize the work that delivers it.

Name it for the capability, not for the work. A good test: if the name answers "how is this built?" or reads like a to-do, it's a task. _Live Updates_ is a feature; _Send updates over WebSockets_ is a task beneath it. _Feature Search_ is a feature; _Build a search index_ is a task.

## When not to use it

- A piece of code to write, infrastructure to set up or a fix to make is a task under the feature it serves.
- A bug in something already delivered is a bug.
- The reasoning behind a design choice belongs in a design doc on the feature.
- A staged rollout of work belongs in a plan.

The [Work items](#help-topic-work-items) section covers each of these.

## How it connects

- Its parent and children place it in the feature tree, from broad product areas down to narrow capabilities.
- Tasks, plans, design docs, mockups, diagrams and tests sit beneath the feature they serve.
- Each requirement cites the items that design and fulfill it.
- [Links](#help-topic-features-and-the-feature-tree--links-between-items) connect it to related features and items elsewhere in the tree.
- Agents read the feature, its ancestors and its requirements before working on anything beneath it, so a clear feature makes their work more precise.
- Features and tasks change each other. Building a task can show that a feature missed something, and the feature is then updated through a proposal.

## Where it is in the app

Open **Features** in your project to see every feature as a document or a tree. Select one to open its page, where the first tab shows its description and requirements. To create one, click **Create Feature** on the Features page. See [The Features page and the Feature tree](#help-topic-features-and-the-feature-tree--features-page-and-feature-tree).
