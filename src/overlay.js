const $ = (id) => document.getElementById(id);

// The window ignores the mouse except over these controls, so the DAW stays usable through the frame.
function report() {
  daw.send('overlay-hot', [...document.querySelectorAll('.h')].filter((n) => n.offsetParent).map((n) => { const r = n.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }));
}
addEventListener('resize', report);

for (const [el, mode] of [[$('move'), 'move'], [$('size'), 'size']]) {
  let held = false;
  el.addEventListener('pointerdown', (e) => { held = true; el.setPointerCapture(e.pointerId); daw.send('overlay-drag', mode); });
  const end = () => { if (held) { held = false; daw.send('overlay-drag', null); } };
  el.addEventListener('pointerup', end);
  el.addEventListener('lostpointercapture', end);
}
for (const b of document.querySelectorAll('[data-press]')) b.addEventListener('click', () => daw.send('overlay-press', b.dataset.press));

daw.on('overlay-layout', ({ side, left, width }) => {
  document.body.classList.toggle('above', side === 'above');
  document.body.classList.toggle('inside', side === 'inside');
  $('frame').style.marginLeft = `${left + 2}px`;
  $('frame').style.width = `${width - 4}px`;
  report();
});
const ICONS = {
  record: '<path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm72-88a72,72,0,1,1-72-72A72.08,72.08,0,0,1,200,128Z"/>',
  stop: '<path d="M216,56V200a16,16,0,0,1-16,16H56a16,16,0,0,1-16-16V56A16,16,0,0,1,56,40H200A16,16,0,0,1,216,56Z"/>',
  pause: '<path d="M216,48V208a16,16,0,0,1-16,16H160a16,16,0,0,1-16-16V48a16,16,0,0,1,16-16h40A16,16,0,0,1,216,48ZM96,32H56A16,16,0,0,0,40,48V208a16,16,0,0,0,16,16H96a16,16,0,0,0,16-16V48A16,16,0,0,0,96,32Z"/>',
  play: '<path d="M240,128a15.74,15.74,0,0,1-7.6,13.51L88.32,229.65a16,16,0,0,1-16.2.3A15.86,15.86,0,0,1,64,216.13V39.87a15.86,15.86,0,0,1,8.12-13.82,16,16,0,0,1,16.2.3L232.4,114.49A15.74,15.74,0,0,1,240,128Z"/>',
  undo: '<path d="M224,128a96,96,0,0,1-94.71,96H128A95.38,95.38,0,0,1,62.1,197.8a8,8,0,0,1,11-11.63A80,80,0,1,0,71.43,71.39a3.07,3.07,0,0,1-.26.25L60.63,81.29l17,17A8,8,0,0,1,72,112H24a8,8,0,0,1-8-8V56A8,8,0,0,1,29.66,50.3L49.31,70,60.25,60A96,96,0,0,1,224,128Z"/>',
};
function setBtn(el, name, label) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'ico');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '12');
  svg.setAttribute('viewBox', '0 0 256 256');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name];
  el.replaceChildren(svg, label);
}

daw.on('recording', ({ on, paused, count, time, undo }) => {
  document.body.classList.toggle('rec', !!on);
  document.body.classList.toggle('paused', !!paused);
  setBtn($('rec'), on && !paused ? 'stop' : 'record', count ? `Starting in ${count}` : on ? `${paused ? 'Finish' : 'Stop'} ${time}` : 'Record');
  $('pause').hidden = !on;
  setBtn($('pause'), paused ? 'play' : 'pause', paused ? 'Record more' : 'Pause');
  $('undo').hidden = !(paused && undo);
  setBtn($('undo'), 'undo', 'Undo part');
  $('move').hidden = on && !paused;
  $('size').hidden = !!on;
  report();
});
report();
