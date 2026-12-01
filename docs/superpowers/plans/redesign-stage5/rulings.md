# Stage 5: the rulings made on Connor's behalf

Each says what it costs if wrong.

- Ruling (Task 4): Treasury's Resume, past a stale reading, weighs spend, not grant. It carries the city past a stale reading until a set time, inside the caps it already has. It spends, but it grants no new authority. Cost if wrong: one weight.
- Ruling (Task 4, preflight F5): one shared mark model for a scale. `marksModel` (os/readout-model.ts) holds the marks (`cap`, `stop`, `limit`), and `rangefinder` takes them as an optional fourth argument, each drawn as a struck line with its label under the scale. The cap keeps its bracket from the third argument, so it is never drawn twice. `windowModel(w, hardStopPct, now, cap = w.capPct)` reads the window's own cap; the seven-day window passes null. Cost if wrong: one model reshaped before Task 11 uses it.
- Ruling (Task 4, preflight F11): `spendBeam` leaves out `SpendPeriod.firms`' null row (the city's own calls) and puts `city[]`'s kinds in its place, so the payers sum to `total` once. The words test asserts it. Cost if wrong: none.
- Ruling (Task 4): `windowModel` returns `pct: number | null`, not `number`. A window nothing has read, or one that reset since the reading, has no figure, and the rangefinder already takes null for that. Cost if wrong: a type.
- Ruling (Task 4): the city's rows on the old Treasury table read the cut words ("Reviews", "Design checks", "Audits", "School calls", "Training") from this task on, because the screen reads its words from treasury-words and the brief cuts them. No check reads the old long names. Cost if wrong: five labels for one task's lifetime.
