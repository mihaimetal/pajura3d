# Task 21a: review fixes in detail.js and app.js (items 1, 4, 5, 6, 9)

Bugs from `tasks/review-helium-1.md`. Read ONLY items 1, 4, 5, 6 and 9 there. Its line numbers are from an old
snapshot: find each spot by its code (`grep`). Items 7, 8, 11-13 are already done; 2, 3, 10 are task 21b.

**Edit only `web/detail.js`, `web/app.js`, `web/facades.js` (item 9 only).** Read in chunks of <= 200 lines, never
re-read a chunk you already have.

For each item: confirm it is still a problem in the current code (if not, say so and skip), fix it, check it.
- 1: `orientedBox()` normals in detail.js.
- 4: church bell tower `tz0` sign for corners 2/3 (check with the `#overview` or a camera near a church).
- 5: VSM only on software GL (PCFSoft on real GPUs); dispose `ssaoPass`/`composer` when adaptive SSAO turns off.
- 6: cap the `sim=N` loop (coarser step, bounded iterations, same result for sim<=60); `infoClose` via `$('infoClose')`;
  night toggle: if a full rebuild is still needed for facades/detail, keep it, but do not make it worse.
- 9: `bld-glass` castShadow false; `computeBldRanges()` skip meshes without vertex colours; shadowMap autoUpdate off
  with `needsUpdate` when the sun/frustum changes or every ~0.25 s while traffic moves (keep moving car shadows OK).
  Do NOT switch materials to FrontSide unless you verified winding on screenshots.

## Check
- `node --check` each edited file.
- Serve: `timeout 900 python3 -m http.server -d web 8782 >/dev/null 2>&1 &` (never wait on it or read its output).
- Screenshots `BASE=http://localhost:8782 node .shots/h/shot.js <hash> <out.png>` (hash without `#`): `.shots/fix21a-start.png`
  (empty hash), `.shots/fix21a-pajurei24.png` (`pajurei24,sim=12`), `.shots/fix21a-night.png` (`street,night,sim=12`),
  `.shots/fix21a-sim.png` (`street,sim=600`, must load in reasonable time). Open them; no `pageerror`.
- Kill the server and any Chrome you started. End with a table: item, status (fixed / already fixed / not a bug), how checked.
