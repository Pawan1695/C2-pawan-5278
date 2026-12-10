---
doc_id: eng-release-process
title: Release Process
team: engineering
date: 2026-03-02
version: 2.2
---

# Release Process

How code reaches production at Orbit Labs.

## Schedule

### Release Train

Production releases run on Tuesday and Thursday at 14:00 UTC. A change that is not merged by 12:00 UTC waits for the next train.

### Freeze Windows

No deploys are made on Fridays after 12:00 UTC. A company-wide freeze runs from 20 December to 3 January.

## Quality Gates

### Code Review

Services that run in production need 2 approving reviews before merge. Documentation-only changes need 1 review.

### Feature Flags

A feature flag is deleted within 30 days after the feature reaches 100% of users.

## Problems After a Release

### Rollback Criteria

Roll back when the error rate stays above 2% for 10 minutes after a release. The release owner decides, and the rollback does not need extra approval.

### Hotfixes

A hotfix may skip the release train. It needs approval from the on-call lead and the engineering manager, and still needs 1 code review.
