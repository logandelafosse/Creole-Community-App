# 0004: domain_events outbox

Status: accepted

A module tells higher layers that something happened by calling `kernel.emit(event_type, payload)` in the same transaction as the change. The `dispatch-events` function delivers rows at least once; consumers are idempotent.

Why: news travels upward without upward imports, and a rollback removes the event.

Consequence: payloads carry IDs and recipient hints, never text content.
