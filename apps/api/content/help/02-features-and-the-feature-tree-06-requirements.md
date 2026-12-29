---
id: 3f9f97e4-f401-4e60-a82f-626afb0ff350
slug: requirements
title: Requirements
parentId: a2f26541-8c74-4b66-8afc-a4a0f6aa5933
ordering: 6
demos: []
---

## What it is

A requirement is one thing a feature must always do, stated so a user could check it: "Users can press the stop button to stop an agent turn." Requirements are the feature's spec. They stay true whichever task or sub-feature builds them.

Each requirement is a separate entry with its statement and three kinds of citation:

- **Designed by**: the design docs that decide how it works.
- **Fulfilled by**: the sub-features, tasks, plans or other items that deliver it.
- **Contracts**: agreements with other features that it depends on or promises.

Requirements can be grouped under short headings to keep a long list readable.

## When to use it

Write a requirement for each behavior the feature must keep, especially the ones that would be easy to break later. Higher in the tree, a requirement is usually fulfilled by a sub-feature. At the leaves, it's usually fulfilled by a task or a design doc.

Agents read a feature's requirements before planning, building or checking work beneath it, and treat them as binding. When a task's result falls short of a requirement, or the two conflict, the agent says so rather than working around it.

## When not to use it

- A condition for finishing one change is that task's acceptance criteria, not a requirement. Acceptance criteria describe one change; requirements describe the feature for as long as it exists.
- Don't write implementation into a requirement. Say what must be true and cite the task or design doc that says how.
- Background and reasoning belong in the description or a design doc.

## How it connects

- Citations point from the requirement to the work, so you can see how each one is delivered and what is still unbuilt. A requirement with nothing under **Fulfilled by** hasn't been planned yet.
- Agents add citations as they create tasks and design docs for a requirement.
- Changes to requirements go through proposals, so you review them like any other change. See [Proposals and review](#help-topic-proposals-and-review).

## Where it is in the app

Open a feature. Its requirements are below the description on the first tab, each with its citations. Click **Edit** to change them yourself, or start a conversation on the feature and ask an agent to sharpen them.
