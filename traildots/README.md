# Trail Dots MN

A GPS fitness game for mountain biking: ride real Minnesota trails and collect virtual dots laid along them.

- **Live app:** https://bmx316.github.io/traildots/. On Android, open it in Chrome, then choose ⋮ → *Add to Home screen* (or *Install app*).
- **Trail data:** OpenStreetMap through the Overpass API (ways tagged `mtb:scale`, `mtb:scale:imba`, `mtb=yes`, members of `route=mtb` relations, and unpaved bike-signed paths). It is downloaded per trail system and cached on the phone for riding with no signal.
- **Trail list:** `trails-mn.js`. Each entry is an approximate centre plus a search radius. Add a line to add a system.
- **Game:** orange dots are trail you've never ridden (2× points, tracked as season coverage). Combos go up to ×5. Mosquitoes chase you along the trail network, and only while you're moving. Bug-spray dots make them flee.
- **Fitness:** distance, moving time, average/max speed, estimated calories, ride history and GPX export.
- **Practice mode:** tap the map to move the rider, for trying it without riding.
