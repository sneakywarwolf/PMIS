'use strict';
const canvas = document.querySelector('canvas');
const context = canvas.getContext('2d', { willReadFrequently: true });
const tag = document.getElementById('tag');
let ready = false;

window.pmisPicker.onImage((url) => {
  const image = new Image();
  image.onload = () => {
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    context.drawImage(image, 0, 0);
    ready = true;
  };
  image.src = url;
});

function colorAt(event) {
  const x = Math.min(canvas.width - 1, Math.floor((event.clientX / window.innerWidth) * canvas.width));
  const y = Math.min(canvas.height - 1, Math.floor((event.clientY / window.innerHeight) * canvas.height));
  return `#${Array.from(context.getImageData(x, y, 1, 1).data.slice(0, 3), (v) => v.toString(16).padStart(2, '0')).join('')}`;
}

window.addEventListener('mousemove', (event) => {
  if (!ready) return;
  const color = colorAt(event);
  document.getElementById('swatch').style.background = color;
  document.getElementById('hex').textContent = color.toUpperCase();
  tag.style.display = 'flex';
  // Keep the label beside the pointer and on the screen.
  tag.style.left = `${Math.min(event.clientX + 18, window.innerWidth - tag.offsetWidth - 8)}px`;
  tag.style.top = `${Math.min(event.clientY + 18, window.innerHeight - tag.offsetHeight - 8)}px`;
});
window.addEventListener('click', (event) => { if (ready) window.pmisPicker.done(colorAt(event)); });
window.addEventListener('keydown', (event) => { if (event.key === 'Escape') window.pmisPicker.done(null); });
window.addEventListener('contextmenu', () => window.pmisPicker.done(null));
