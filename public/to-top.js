// Long lists get a button back to the top once the page has been scrolled.
(function () {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'to-top';
  button.hidden = true;
  button.title = '上まで戻る';
  button.setAttribute('aria-label', button.title);
  button.addEventListener('click', () => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  });
  document.body.append(button);

  const update = () => { button.hidden = window.scrollY < window.innerHeight / 2; };
  window.addEventListener('scroll', update, { passive: true });
  update();
})();
