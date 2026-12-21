---
id: dc34aa12-7b23-41e5-9de2-56dd87108675
slug: hints
title: Hints
parentId: a09c7433-608c-4b24-92f4-505e3d12abf5
ordering: 4
demos: []
---

## What it is

A hint is a short note an agent keeps from its own work for the agents that come after it. It holds something the code and the task don't make obvious: a gotcha found while building, or a correction you gave about how agents should work in this project. Agents write hints themselves, and read the ones connected to their work when a session starts.

## When to use it

You don't need to write hints. When you correct an agent about how it works, it records the correction so the next agent doesn't repeat the mistake. Look at hints when you want to know what agents have learned about part of your project, or to fix one that's wrong.

## When not to use it

- A decision about how your product should behave belongs in the feature or task it governs, where everyone reviews it. Agents put those there, not in hints.
- A way of working you want to reuse belongs in an agent mode.

## How it connects

- A hint is connected to the items it concerns, such as a task, a feature or a service, so agents working on those items find it.
- Agents treat hints as background. Where a hint disagrees with a requirement or the code, the requirement and the code win.
- Hints belong to your project and aren't shared with other projects.

## Where it is in the app

Open an agent session and choose **Implementation Hints** to see the hints it recorded. A service's page has the same tab for hints connected to that service. Select a hint to read it, or click **Edit** to change it.
