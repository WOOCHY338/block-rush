import { OFFICIAL_MAPS } from '../src/shared/officialMaps.ts';
import { Level } from '../src/shared/map.ts';
import { spawnState, step, IN_RIGHT } from '../src/shared/physics.ts';
const m = OFFICIAL_MAPS[5]; const L = new Level(m.data); const s = spawnState(L);
for (let t=0;t<200;t++){ const e=step(L,s,IN_RIGHT,t,0); if(t%4==0||e) console.log(t,(s.x/16).toFixed(2),(s.y/16).toFixed(2),s.vy.toFixed(2),e, s.grounded); if(s.dead) break;}
