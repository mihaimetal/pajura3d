# Task 14b: finish task 14 (Dridu 86 loop verification + on-carriageway audit)

Task 14 stopped mid-run at commit `a1117e7`. Most of the code is already in `web/traffic.js` (the `cSeg` extended carriageway block is already moved above the parked-car loop, spawn guards exist for parked cars / lot cars / row trees / park trees / pedestrians, curved car turns and pavement trimming exist, and `#dridu` exists in `web/app.js`).

Finish and verify it cleanly:

1. **Check runtime & audit counts.** Serve `web/` on port `8773` and run headless Chrome with `HWGL=1`. `.shots/h/shot.js` only prints `[paj]` and `error` console lines, so use a tiny one-off node/puppeteer check (using `puppeteer-core` from `.shots/h/node_modules`) to print **all** `[traffic]` console lines (especially `[traffic] on-carriageway: ...`) and any `pageerror` / console errors. Confirm there is no TDZ / `ReferenceError` on load.
2. **Drive audit counts to ~0.** If `parked`, `lots`, `trees`, or `walkers` in `[traffic] on-carriageway:` are non-zero, fix the remaining placement/guard mismatch in `web/traffic.js` so they drop to `0` (or explain any irreducible overlap, e.g. medians for `pavement`). Also check the `pavement` count and inspect junctions around Strada Dridu / Strada Pajurei.
3. **Verify the 86 terminus loop around retail complex `w45515151` visually and numerically.**
   - `.shots/dridu-15.png` and `.shots/dridu-30.png` currently show the camera sitting back on grass with trees/blocks partially hiding the loop. Check the `#dridu` camera in `web/app.js` and adjust it (or use a clearer street/low-elevated angle) only if needed so the retail complex `w45515151`, the Dridu/Pajurei junction, trimmed pavements, and the 86 trolleybus loop are clearly visible.
   - Take 3 screenshots at clearly different simulation moments (using `HWGL=1`, e.g. `#dridu`, `#dridu,sim=20`, `#dridu,sim=40` — or higher `sim=` values that catch a trolleybus moving round the loop, and one shot of a junction showing trimmed pavements). Save them as `.shots/dridu-finish-1.png`, `.shots/dridu-finish-2.png`, `.shots/dridu-finish-3.png`.
   - Open all 3 PNGs and confirm: (a) the 86 trolleybus drives around the loop without jumping/reversing, (b) vehicles turn smoothly along curves at junctions, (c) pavements/kerbs do not stick into the road, and (d) no parked car, tree, or pedestrian sits on a carriageway.
4. Keep changes minimal: edit only `web/traffic.js` and (only if adjusting `#dridu` framing) `web/app.js`. Do NOT edit `web/scene.json`, `scripts/`, `data/`, or `.shots/h/shot.js`. Delete any temporary script you create before finishing.
5. Check `node --check web/traffic.js` and `node --check web/app.js`. End with a short summary: audit counts before/after, exact `#dridu` screenshots saved, whether any visual defect remains, and what was fixed.

**CPU:** take screenshots with `HWGL=1 BASE=http://localhost:8773 node .shots/h/shot.js <hash> <out.png>` (real GPU). Use SwiftShader only if the GPU path fails. Leave no Chrome or `http.server` you started running at the end.

**Never block on a background process:** start the web server as `timeout 900 python3 -m http.server -d web 8773 >/dev/null 2>&1 &` (it dies by itself), never wait for or read the output of a background server, and kill it when you are done.
