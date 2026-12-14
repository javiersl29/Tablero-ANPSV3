(() => {
  const dialog = document.getElementById('aviso');
  const key = 'atlas.jalisco.aviso.v1.0.20261214';
  const open = () => {
    dialog.showModal();
    dialog.querySelector('.copy').scrollTop = 0;
    document.getElementById('aviso-title').focus({preventScroll: true});
  };
  dialog.querySelectorAll('button').forEach(button => button.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('close', () => {
    try { sessionStorage.setItem(key, '1'); } catch {}
  });
  document.getElementById('read-notice').addEventListener('click', open);
  try { if (sessionStorage.getItem(key)) return; } catch {}
  open();
})();
