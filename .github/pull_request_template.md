<!--
The title becomes the commit on main and the line in the release notes: a plain sentence saying what changes.

Add exactly one label:
- release: breaking  People running the platform must act: a setting is removed or newly required, a
                     route or agent message stops working, or an upgrade needs manual steps. Also raise the version, as
                     the README describes.
- release: feature   Something new that breaks nothing.
- release: fix       A fix.
- release: none      Nothing changes for them: docs, CI, tests or refactoring.
-->

## What changes

## Checked

<!-- What you ran and saw, and what you didn't check. -->

## Upgrading

<!-- Required for "release: breaking": what people running the platform must do, step by step. Otherwise leave it empty. -->

## Rollback

<!-- Required when you add a migration: can the previous version run on the changed database? Otherwise leave it empty. -->
