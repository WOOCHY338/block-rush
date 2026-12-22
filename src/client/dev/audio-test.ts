import { audio, __audioDebug, type Sfx, type MusicId } from '../game/audio/audio.ts';

const $ = (id: string): HTMLElement => document.getElementById(id)!;
const errors: string[] = [];
const logErr = (m: string): void => { errors.push(m); $('errors').textContent = errors.join('\n'); };
window.addEventListener('error', (e) => logErr(String(e.message)));
window.addEventListener('unhandledrejection', (e) => logErr('rejection: ' + String(e.reason)));
if (__audioDebug.compileWarnings.length) logErr(__audioDebug.compileWarnings.join('\n'));

// Must be a no-op before unlock.
audio.play('jump');
audio.music('menu');

$('unlock').onclick = () => audio.unlock();
const num = (id: string): number => Number(($(id) as HTMLInputElement).value);

for (const s of __audioDebug.sfxList) {
  const b = document.createElement('button');
  b.textContent = s;
  b.dataset.sfx = s;
  b.onclick = () => audio.play(s as Sfx, { pitch: num('pitch'), pan: num('pan'), vol: num('svol') });
  $('sfx').appendChild(b);
}
$('spam').onclick = () => {
  const before = __audioDebug.stats().totalSfx;
  for (let i = 0; i < 40; i++) audio.play('place');
  console.log('[audio-test] spam place x40 -> played', __audioDebug.stats().totalSfx - before);
};

for (const m of ['none', ...__audioDebug.musicList] as MusicId[]) {
  const b = document.createElement('button');
  b.textContent = m;
  b.dataset.music = m;
  b.onclick = () => audio.music(m);
  $('music').appendChild(b);
}

const v = audio.getVolumes();
for (const k of ['master', 'sfx', 'music'] as const) {
  const row = document.createElement('div');
  row.innerHTML = `<label>${k}</label><input type="range" min="0" max="1" step="0.01" value="${v[k]}" id="v-${k}"> <span id="vl-${k}">${v[k]}</span>`;
  $('vols').appendChild(row);
  const inp = row.querySelector('input')!;
  inp.oninput = () => { audio.setVolumes({ [k]: Number(inp.value) }); $('vl-' + k).textContent = inp.value; };
}

const info = __audioDebug.musicList.map((id) => {
  const t = __audioDebug.trackInfo(id);
  return `${id.padEnd(9)} ${t.bpm}bpm ${t.bars} bars loop=${t.loopSec.toFixed(1)}s events=${t.notes} [${t.perCh.map((n, i) => __audioDebug.channelNames[i] + ':' + n).join(' ')}]`;
}).join('\n');

let lastNotes = 0;
setInterval(() => {
  const s = __audioDebug.stats();
  $('state').textContent = `unlocked=${audio.unlocked} state=${s.state}`;
  const rate = s.current ? s.current.notes - lastNotes : 0;
  lastNotes = s.current?.notes ?? 0;
  $('stats').textContent = JSON.stringify(s, null, 1) + `\nevents/0.5s=${rate}\n\n` + info;
}, 500);

const fmt = (x: number): string => x.toFixed(4);
$('anSfx').onclick = async () => {
  let html = '<table><tr><th>sfx</th><th>peak</th><th>rms</th><th>onset(0.5ms)</th><th>tail</th></tr>';
  const rows: Record<string, unknown>[] = [];
  for (const s of __audioDebug.sfxList) {
    const r = await __audioDebug.renderSfx(s);
    rows.push({ s, ...r });
    const bad = r.peak > 0.99 || r.tailAbs > 0.002 || r.startAbs > 0.05 || r.peak < 0.01;
    html += `<tr class="${bad ? 'bad' : 'ok'}"><td>${s}</td><td>${fmt(r.peak)}</td><td>${fmt(r.rms)}</td><td>${fmt(r.startAbs)}</td><td>${fmt(r.tailAbs)}</td></tr>`;
  }
  $('analysis').innerHTML = html + '</table>';
  console.log('[audio-test] sfx analysis', JSON.stringify(rows));
};
$('anMus').onclick = async () => {
  let html = '<table><tr><th>track</th><th>peak</th><th>rms</th><th>events</th></tr>';
  const rows: Record<string, unknown>[] = [];
  for (const id of __audioDebug.musicList) {
    const r = await __audioDebug.renderMusic(id, 6);
    rows.push({ id, ...r });
    html += `<tr class="${r.peak > 0.99 ? 'bad' : 'ok'}"><td>${id}</td><td>${fmt(r.peak)}</td><td>${fmt(r.rms)}</td><td>${r.events}</td></tr>`;
  }
  $('analysis').innerHTML = html + '</table>';
  console.log('[audio-test] music analysis', JSON.stringify(rows));
};
