# Task 22b2-improvements: re-apply the lost improvements over the restored backup

`web/traffic.js` is currently byte-identical to
`/tmp/opencode/traffic-22b2-final.js` (verified: `diff -q` silent, no
`TEMP`/`22b`, `node --check` clean). That backup FAILS the final 120 s
check: `person-enter 0`, car drift 20.6% (HEAD control 11.3%). A later
version passed (5 enter / 4 exit in 120 s, car drift 9.5%), but that file
was discarded by a restore. Re-apply exactly the four improvements below
and nothing else. Edit only `web/traffic.js`. Do not commit.

## 1. Proximity at assignment (the key fix)

In `assignErrand` (grep `function assignErrand`), before accepting a door,
require the door to be within `ENTER_ASSIGN_R` of the walker's CURRENT
footway position (path centreline + lateral offset), not just of some
point on the path. Compute it as:

    const s0 = posAt(pth, p.s, p.seg, _P);
    const w0x = _P.x + pth.segDY[s0] * p.off, w0y = _P.y - pth.segDX[s0] * p.off;
    if (Math.hypot(e[0] - w0x, e[1] - w0y) > ENTER_ASSIGN_R) continue;

Use the same `pth`/`p` variable names as the surrounding code (check the
function first). This keeps trips short so errands complete within
minutes instead of crossing the whole path. Keep the existing
frontage-projection caching and the `dist > ENTER_ASSIGN_R + 3` give-up
in `updatePeople`.

## 2. `takeErrand(q)` helper

Extract the assign + turn-toward-door logic into a helper:

    function takeErrand(q) {
      if (!assignErrand(q)) return false;
      const de = ENTRANCES[q.errand];
      if (de) {
        q.errPath = q.path;
        q.errS = projectOnPath(q.path, de[0], de[1]);
        if ((q.errS - q.s) * q.dir < 0) q.dir = -q.dir;
      }
      return true;
    }

Place it next to `assignErrand`. The dir-flip is a natural U-turn at
assignment time; it replaces any give-up on negative `gap` (do not
reintroduce a `gap < -1.5` give-up).

## 3. Periodic pass: eligible pool, not random people

In `updatePeople` (grep `Light periodic errand pass`), replace the
random-`people[(rng() * nPeople) | 0]` loop with:

    const pool = [];
    for (const q of people) {
      if (!q.wait && !q.enter && q.errand == null && pathHasDoor.has(q.path))
        pool.push(q);
    }
    for (let tries = 0; tries < 10 && pool.length > 0; tries++) {
      if (takeErrand(pool[(rng() * pool.length) | 0])) break;
    }

Only a few paths are door-adjacent, so random picking over all people
misses ~90% of attempts. And lower `ENTER_CHANCE` from 0.5 to 0.3
(comment: ~3-4 errands assigned per minute).

## 4. Portal respawn repicks an errand

Where a walker respawns at a person portal (grep `applyPersonPortal`),
after `p.errand = null;` call `takeErrand(p);` instead of relying only
on the periodic pass.

## 5. Save and verify

- After editing: `cp web/traffic.js /tmp/opencode/traffic-22b2-final2.js`
  (leave the original backup untouched), `grep -n 'TEMP\|22b' web/traffic.js`
  must print nothing, `node --check web/traffic.js`.
- Re-run the final 120 s puppeteer check unchanged (same probe, same
  thresholds as before: per-kind inside/outside ledger, inside=0 except
  person-enter/person-exit at doors; people drift <= 8%; car drift <= 12%
  with drain guard; audit total=0; no pageerror; screenshot
  `.shots/22b-start.png`). Server:
  `timeout 900 python3 -m http.server -d web 8792 >/dev/null 2>&1 &` —
  never wait on it, never read its output, kill it when done, delete the
  probe script after, leave no Chrome or server running.
- Report in English: the diff summary, the full check table, whether
  person-enter/exit fired (counts), and any assumption. Do not commit.

Read files in chunks of <= 200 lines, never re-read a chunk.
