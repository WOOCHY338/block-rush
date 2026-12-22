// Usage: node scripts/mapdebug.ts <mapIndex> [x0 x1]
import { OFFICIAL_MAPS } from '../src/shared/officialMaps.ts';
import { Level } from '../src/shared/map.ts';
import { spawnState, step, cloneState, EV_DIE, EV_FINISH, IN_LEFT, IN_RIGHT, IN_JUMP } from '../src/shared/physics.ts';
const m = OFFICIAL_MAPS[Number(process.argv[2])];
const L = new Level(m.data);
const CH: Record<number,string> = {0:'.',1:'#',2:'=',3:'^',4:'v',5:'<',6:'>',7:'J',8:'C',9:'S',10:'F',11:'B'};
// beam search tracking furthest
const ACT=[IN_RIGHT,IN_RIGHT|IN_JUMP,0,IN_JUMP,IN_LEFT,IN_LEFT|IN_JUMP];
let fr=[spawnState(L)]; let best=0, bestY=0; let tick=0;
while(tick<60*200 && fr.length){const nx=new Map();for(const s0 of fr)for(const a of ACT){const s=cloneState(s0);let d=false,f=false;for(let k=0;k<4;k++){const e=step(L,s,a,tick+k,m.settings.airJumps);if(e&EV_DIE){d=true;break}if(e&EV_FINISH){f=true;break}}if(d)continue;if(f){console.log('FINISHED at tick',tick);process.exit(0)}if(s.x>best){best=s.x;bestY=s.y}const key=`${Math.round(s.x/5)},${Math.round(s.y/5)},${s.grounded?1:0},${s.vy<-1?1:s.vy>1?2:0},${s.airJumps}`;if(!nx.has(key))nx.set(key,s)}tick+=4;fr=[...nx.values()].sort((p,q)=>q.x-p.x).slice(0,500)}
console.log('furthest x tile', (best/16).toFixed(1),'y tile',(bestY/16).toFixed(1));
const x0=Math.max(0,Math.floor(best/16)-12), x1=Math.min(L.w,x0+40);
for(let y=0;y<L.h;y++){let r='';for(let x=x0;x<x1;x++){const t=L.get(x,y);r+=t>=20?',':(CH[t]??'?')}console.log(String(y).padStart(2),r)}
console.log('   '+Array.from({length:x1-x0},(_,i)=>((x0+i)%10)).join(''), 'x0=',x0);
console.log('movers', JSON.stringify(L.movers));
