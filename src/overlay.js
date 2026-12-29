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
daw.on('recording', ({ on, paused, count, time, undo }) => {
  document.body.classList.toggle('rec', !!on);
  document.body.classList.toggle('paused', !!paused);
  $('rec').textContent = count ? `Starting in ${count}` : on ? `${paused ? 'Finish' : 'Stop'} ${time}` : 'Record';
  $('pause').hidden = !on;
  $('pause').textContent = paused ? 'Record more' : 'Pause';
  $('undo').hidden = !(paused && undo);
  $('move').hidden = on && !paused;
  $('size').hidden = !!on;
  report();
});
report();
