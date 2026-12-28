'use strict';
const confirm = location.hash === '#new';
const $ = (id) => document.getElementById(id);
$('message').textContent = confirm
  ? 'The backup is encrypted with this passphrase (at least 12 characters). Without it the backup cannot be opened.'
  : 'Enter the passphrase the backup was made with.';
$('again').hidden = !confirm;
$('cancel').addEventListener('click', () => window.close());
document.querySelector('form').addEventListener('submit', (event) => {
  event.preventDefault();
  const value = $('one').value;
  if (confirm && value.length < 12) $('error').textContent = 'Use at least 12 characters.';
  else if (confirm && value !== $('two').value) $('error').textContent = 'The two entries differ.';
  else window.pmisPrompt.submit(value);
});
