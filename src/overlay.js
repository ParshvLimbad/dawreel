const move = document.getElementById('move');
const size = document.getElementById('size');
let dragging = false, hot = false;

// The window ignores the mouse except over the two handles, so the DAW stays usable through the frame.
function setHot(v) { if (v !== hot) { hot = v; daw.send('overlay-hot', v); } }
addEventListener('mousemove', (e) => { if (!dragging) setHot(!!e.target.closest?.('.h')); });
document.addEventListener('mouseleave', () => { if (!dragging) setHot(false); });

for (const [el, mode] of [[move, 'move'], [size, 'size']]) {
  el.addEventListener('pointerdown', (e) => { dragging = true; el.setPointerCapture(e.pointerId); daw.send('overlay-drag', mode); });
  const end = () => { if (dragging) { dragging = false; daw.send('overlay-drag', null); } };
  el.addEventListener('pointerup', end);
  el.addEventListener('lostpointercapture', end);
}
daw.on('overlay-layout', ({ below }) => document.body.classList.toggle('above', !below));
daw.on('recording', (state) => {
  document.body.classList.toggle('rec', !!state);
  move.textContent = state === true ? '● Recording' : state ? `Starting in ${state}` : 'Drag to move';
});
