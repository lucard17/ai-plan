## Decisions

1. **One concept.** No `unstart` event: a started stage is parked with the same command and the same journal (decision of the maintainer, 12.12).
2. **What counts as parkable.** `x.status` is `plan` or `progress`. `observe`, `reported`, `done`, dropped — refused with the status named.
3. **The fact of the start is kept.** `unscheduledOf` today skips everything but `plan`; it learns `progress` for a stage parked itself (`self`) and
   for the chain behind it. Dates are not computed while parked; the first event after unpark does not rewrite `start`.
4. **Return.** Explicit `unpark`, or an event of work on the parked stage: `start`, `mr`, `deployed` (as now); `done` closes the stage and the park record is moot, as for an unstarted one. `rebaseAfterUnpark`
   takes the baseline of that day, so slip is not charged for the time spent parked.
5. **Plan park.** `parkTx` for a plan counts as "busy" only stages in progress or observed that are not parked themselves.
6. **Hanging, Load, reports.** A parked started stage hangs only as a question (as any parked stage) and is absent from Load; the report lists it
   under parked, not in progress.
7. **Docs.** `docs/model.md` "Parked": the sentence "only work not yet started can be parked" is replaced by the rule above.

## Risks

- Every place that tests `status === "plan"` to mean "parkable / unscheduled" must be reviewed (`unscheduledOf`, `hangingRows`, `loadPeople`,
  report `parked`, `meView`); a missed one would show a parked started stage as live.
- Mirrored and exported journals already carry `park` records for stages by uid: an older reader of a newer base sees a parked in-progress stage
  as an ordinary progress stage (dates shown). Acceptable: it is only a display difference, no data is lost.
