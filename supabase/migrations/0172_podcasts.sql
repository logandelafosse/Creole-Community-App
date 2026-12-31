-- 0172 podcasts are a type of library resource of their own (Logan, 2026-12-30).
--
-- They were in the list as 'learning'. A row changes when the library file is loaded
-- again: this only makes the code known, in the place where the app shows it. A phone with
-- an older app doesn't know the code: it lists the podcast without a type. RESOURCE_TYPES
-- in packages/library/src/index.ts and TYPES in tools/db/library-lib.mjs repeat the list.

update library.resource_types set sort = sort + 1 where code in ('video', 'music');
insert into library.resource_types (code, sort) values ('podcast', 3);
