-- additive
-- 010_acceptance.sql — acceptance: how a stage's result is confirmed and who accepts it. check_kind is the kind of the confirmation
-- ('mr', 'protocol', 'schema', 'research', 'decision'); checker is the person who accepts (like who: a key of the directory and its uid);
-- check_set_at is the moment the field was set — the fold compares a done event with it, so a done recorded before the check was set
-- stays a close and a stage of an old plan does not change. Only adds nullable columns of items: no table, no journal, no trigger of its
-- own (items_gen of 001 already bumps plan_gen on a write to items).
-- Positional reads of items checked before writing (grep of src/ and test/):
--   • no "select *" from items anywhere: the core reads items by name (planGroups, removedOf, refErrors, itemsOf, deriveItemAddr);
--   • the one "select *" over items is src/plan.mjs's temporary view "my_items as select * from items" — a view by name, the new columns
--     only appear in it, nothing reads it by position;
--   • every insert into items names its columns (core.mjs insertItem and insertRemovedItem, test/core.test.mjs writes one by name), so
--     an old writer leaves the new columns null and a stage without them keeps its former behaviour (done closes it).

alter table items add column check_kind text check (check_kind in ('mr', 'protocol', 'schema', 'research', 'decision'));
alter table items add column checker text;
alter table items add column checker_uid text;
alter table items add column check_set_at text;

create index items_checker_uid on items (checker_uid);
