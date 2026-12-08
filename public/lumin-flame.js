// Dark flame styling inside the Lumin widget's shadow root, and removal of its Random button.
(function () {
  var css = `
    @keyframes flame-border { 0% { background-position: 0% 0%; } 100% { background-position: 0% 200%; } }
    @keyframes flame-flicker {
      0%, 100% { box-shadow: 0 0 8px rgba(255, 90, 20, .45), 0 0 18px rgba(255, 150, 30, .18); }
      30% { box-shadow: 0 0 12px rgba(255, 120, 25, .65), 0 0 26px rgba(255, 190, 50, .28); }
      60% { box-shadow: 0 0 7px rgba(232, 38, 15, .5), 0 0 16px rgba(255, 130, 30, .2); }
      80% { box-shadow: 0 0 13px rgba(255, 140, 30, .6), 0 0 24px rgba(255, 200, 60, .26); }
    }
    .lumin-btn { display: none !important; }
    .lumin-search, .lumin-cat, .lumin-page-btn, .lumin-card {
      border: 2px solid transparent !important;
      background:
        linear-gradient(var(--lumin-input-bg), var(--lumin-input-bg)) padding-box,
        linear-gradient(0deg, #e8260f, #ff6a1a, #ffd23f, #ff6a1a, #e8260f) border-box !important;
      background-size: 100% 100%, 100% 300% !important;
      animation: flame-border 3s linear infinite;
    }
    .lumin-search { border-radius: 10px !important; color: var(--lumin-text) !important; }
    .lumin-search:focus { box-shadow: 0 0 14px rgba(255, 120, 25, .6); }
    .lumin-cat, .lumin-page-btn { color: var(--lumin-text-secondary) !important; }
    .lumin-cat:hover, .lumin-cat.active, .lumin-page-btn:hover, .lumin-page-btn.active {
      background:
        linear-gradient(#4a1c0e, #2a100a) padding-box,
        linear-gradient(0deg, #e8260f, #ff6a1a, #ffd23f, #ff6a1a, #e8260f) border-box !important;
      background-size: 100% 100%, 100% 300% !important;
      color: #fff !important;
    }
    .lumin-card {
      border-radius: 10px !important;
      background:
        linear-gradient(var(--lumin-surface), var(--lumin-surface)) padding-box,
        linear-gradient(0deg, #e8260f, #ff6a1a, #ffd23f, #ff6a1a, #e8260f) border-box !important;
      background-size: 100% 100%, 100% 300% !important;
      animation: flame-border 3s linear infinite, flame-flicker 2.2s ease-in-out infinite;
      transition: transform .18s ease;
    }
    .lumin-card:hover { transform: translateY(-3px) scale(1.03); }
    .lumin-card:active { transform: scale(.95); }
    @media (prefers-reduced-motion: reduce) { .lumin-search, .lumin-cat, .lumin-page-btn, .lumin-card { animation: none; } }
  `;
  function apply(root) {
    if (!root.querySelector('style[data-ember-flame]')) {
      var style = document.createElement('style');
      style.setAttribute('data-ember-flame', '');
      style.textContent = css;
      root.appendChild(style);
    }
    root.querySelectorAll('button.lumin-btn').forEach(function (button) {
      if (/random/i.test(button.textContent)) button.remove();
    });
  }
  function attach() {
    var host = document.querySelector('#games');
    if (!host || !host.shadowRoot) return false;
    var root = host.shadowRoot;
    apply(root);
    new MutationObserver(function () { apply(root); }).observe(root, { childList: true, subtree: true });
    return true;
  }
  var tries = 0;
  var timer = setInterval(function () {
    if (attach() || ++tries > 100) clearInterval(timer);
  }, 100);
})();
