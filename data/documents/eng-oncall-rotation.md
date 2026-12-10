---
doc_id: eng-oncall-policy
title: On-Call Policy
team: engineering
date: 2026-02-05
version: 1.4
---

# On-Call Policy

How production incidents are covered at Orbit Labs.

## Rotation

### Shifts

On-call shifts last one week and start on Monday at 10:00 UTC. The rotation has 8 engineers. Each shift has a primary and a secondary engineer.

### Handover

The outgoing engineer posts a handover note in the #oncall-handover channel by Monday 09:30 UTC. The note lists open incidents and risky changes.

## Incident Response

### Severity Levels

SEV1 means a customer-wide outage. SEV2 means a degraded service for many customers. SEV3 covers a minor problem with a workaround.

### Acknowledgement Times

The primary must acknowledge a SEV1 page within 5 minutes and a SEV2 page within 15 minutes. If there is no acknowledgement after 10 minutes, the page escalates to the secondary.

### Postmortems

A blameless postmortem is written within 5 working days of every SEV1 and SEV2 incident.

## Compensation

### On-Call Stipend

On-call engineers receive a stipend of 400 dollars for each week they hold the pager.

### Time Off After Night Calls

An engineer who is paged between 00:00 and 06:00 local time for a SEV1 incident gets one day of compensatory time off.
