---
id: 11bdf6b3-1441-428a-955d-e9362b18e4bc
slug: shape-feature-tree
title: Shape your feature tree
parentId: a2f26541-8c74-4b66-8afc-a4a0f6aa5933
ordering: 2
demos: []
---

[Features](#help-topic-features-and-the-feature-tree--what-a-feature-is) describe **what your product delivers**. Tasks describe **how** it gets built. A well-shaped tree keeps the two apart.

Compare:

- Reporting
  - Activity Reporting
    - Searchable Activity

with:

- Reporting
  - Build Activity API
  - Add database indexes

The first describes the product at increasing levels of detail. The second mixes product structure with implementation work, which belongs in tasks beneath the capability it serves. [Top-level features and sub-features](#help-topic-features-and-the-feature-tree--top-level-and-sub-features) explains how to lay out the levels, and [Feature tags](#help-topic-features-and-the-feature-tree--feature-tags) explains how to mark which part of the system each one lives in.

Supporting material belongs near the feature it governs: a design doc on the feature whose decisions it records, a diagram at the level whose structure it shows. Broad artifacts sit higher; focused ones sit near the leaf feature or task. If you're unsure, start a conversation from the feature, describe the artifact, and Hey Hey will suggest where it belongs.

Add detail when it helps people make decisions, organize work, or preserve an important distinction.

**Try it:** Open the **Tree** view on the Features page. Find one feature and check whether each child is a narrower capability or an implementation action. [Drag](#help-topic-features-and-the-feature-tree--features-page-and-feature-tree) misplaced features to the right parent, and move implementation work into tasks.

**You're done when:** The branch reads as a hierarchy of delivered capabilities, with implementation captured separately.
