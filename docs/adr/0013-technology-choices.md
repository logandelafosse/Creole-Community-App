# 0013: Technology and pattern choices

Status: accepted

These choices were made at the start of the build. The owner confirmed the reasons on 2026-12-29, after they had been read from the code. [Technology and code patterns](../patterns.md) shows each one.

Why, for the technology: with Supabase, policies in Postgres can guard tables, files, and live channels alike. With Expo Router, a screen's address comes from its file, so there's no separate list of routes to keep in step. With NativeWind, phones and the web take their colors and sizes from the same tokens. Deno is what Supabase runs functions on. Jest, pgTAP, and Deno's test runner each test the part they're made for.

Why, for the patterns: a pure decision (`nextGateStep`) can be tested without a screen or a database. A photo is uploaded and then registered, because files and rows can't share a transaction, and this order never lists a photo that isn't there. Refreshes are folded, because a busy chat would otherwise cause a read for each message. Migrations only go forward, so every database is built by the same steps.

Consequence: a change to one of these amends this decision and the table on that page.
