---
id: ef09c509-e3bb-4eb2-8fb2-86f1117998e2
slug: custom-work-item-types
title: Custom work item types
parentId: a09c7433-608c-4b24-92f4-505e3d12abf5
ordering: 3
demos: []
---

## What it is

A work item type defines one kind of item in your project: what it represents, what it contains, which statuses it moves through, where it can sit and how it links to other items. Hey Hey comes with built-in types such as Feature, Task, Bug and Mockup. You can define your own types, or change a built-in one for your project.

Agents read the type too. Its purpose, section guidance and writing standards tell them when to create an item of the type and how to write it.

## When to use it

Define a type when your project keeps track of something that none of the built-in types describes well, and you want every item of it to have the same shape. A research finding, a customer interview or a recipe each need their own sections and their own idea of "done".

Change a built-in type when it is close to what you need but your project works differently, for example when your tasks need an extra review status.

## When not to use it

- If an existing type fits with a different title or a label in the body, use it. Each new type is one more thing people and agents have to choose between.
- If you want to change how agents work rather than what they record, use an agent mode.
- Avoid changing a built-in type for a small preference. Once your project has its own copy, improvements to the built-in type no longer reach it.

## How it connects

- Every type change, whether creating, editing, archiving or deleting, goes through a proposal you review. Nothing changes until it is approved.
- A type you define belongs to your project. A built-in type you change becomes your project's own copy; other projects keep the built-in one.
- Items you already have keep their statuses when you edit a type's statuses. If you remove a section that items already use, Hey Hey shows how many items are affected and asks you to confirm.
- Archiving a type hides it from new work but keeps its items. Hard deleting removes the type, every item of that type and their links, and can't be undone.

## Where it is in the app

Open your project's **Settings**, then **Types**. Choose a type to see or edit it, or start a new one. The form has six tabs.

**Overview.** Give the type a display name people will recognise and a type key, which is permanent. Choose a role that says what kind of thing it is: work to be done, project information, or something that runs on a schedule, on a trigger or as a monitor. Role only classifies the type; it doesn't choose statuses or placement. Then write the purpose: what an item of this type represents and when someone should create one. Pick an icon and colour.

**Content.** Add the sections every item will have, in order. Each section has a heading, a key, a content type (text or a single image) and a writing standard that says what belongs in it. Below the sections, choose which standard fields, such as priority or due date, are optional, required or unavailable.

**Lifecycle.** List the statuses an item can have. New items start in the first one. Give every status a meaning, so Hey Hey knows how to count it:

- **Completed** counts as finished.
- **Cancelled** counts as finished, but not completed.
- **In progress** counts as active work.
- **Custom** lets you describe it in your own words.

Archived and Superseded belong to Hey Hey and can't be renamed or removed. Then choose which statuses agents may set themselves; leave out any that only a person should set.

**Relationships.** Choose which types an item of this type can sit beneath. If you choose none, it can only sit at the top level. Then choose which links it can start, such as Depends on or Related to, and to which types, and which types may track it.

**Capabilities.** Choose which kinds of reports can be attached to it and which behaviours it supports.

**Agent guidance.** Write what agents should know before creating or editing an item of this type. You can also add advice for particular kinds of sessions, such as planning or review, and maintenance guidance: what should prompt an agent to review an existing item when the work around it changes.

When you're done, click **Submit for review** and approve the proposal.

### Changing a built-in type

Open the built-in type and make your changes. Before they're submitted, Hey Hey asks you to confirm that you want your project's own copy. From then on the type shows **Compare with canonical**, which shows how your copy differs from the built-in one, and **Reset to canonical**, which goes back to the built-in version through a proposal.
