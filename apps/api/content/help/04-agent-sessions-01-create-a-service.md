---
id: 10000000-0000-4000-8000-000000000016
slug: create-a-service
title: Services
parentId: 06f7d68e-c192-4b7f-83d2-e78b0a7418a5
ordering: 1
demos:
  - id: 20000000-0000-4000-8000-000000000002
    kind: preset
    ordering: 1
    caption: 'Add a service for a directory you want the agent to work in. You connect it to that directory on your machine when you start an agent session.'
    presetKey: create-a-service
---

## What it is

A service is a directory the agent works in. It's usually a repository, but it doesn't have to be.

## When to use it

If your project started from feature discovery, you add your first service when you start your first agent session. If you imported existing work from a repository, that import already added it. Add another whenever the agent needs to work in a different directory.

## When not to use it

A service is not a product area. Describe what your product does with features, and the work to do with tasks.

## How it connects

An agent session runs in a service's directory on your machine. A service can exist before a directory is connected to it.

## Where it is in the app

Services are listed in the Services section of your project's sidebar.
