-- additive
-- 011_basis.sql — the basis of a journal event: an optional short reference to the confirmation the entry stands on (a link to a chat
-- message, a post or question/answer id; 1–500 characters). The service stores the string and does not open it. Only adds a nullable
-- column of events: no table, no trigger; the status fold, scheduling and rights do not read it.
-- Positional reads of events checked before writing (grep of src/ and test/): every insert into events names its columns (core.mjs
-- insertEvent), the readers select by name, so an old writer leaves basis null and an old reader ignores it.

alter table events add column basis text check (basis is null or length(basis) between 1 and 500);
